/* The parts of the implementation run that decide whether a fix is proven.
   They run in the app's checkout, as the WORKFLOW, never as the model: the
   model's own report of "tests pass" is not evidence.

   prove(): the change touches nothing protected, adds a regression test, that
   test FAILS on the code without the fix and PASSES with it, and the repo's
   checks and whole suite pass. The fix is taken out and put back with git
   (a patch of the non-test changes), so the test runs against exactly the
   code the change started from. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isProtected } from '../lib/repo-config.mjs';
import { jsonBlock } from '../lib/json-block.mjs';

const TAIL = 3000;
/* the environment commands run with: everything but the credentials, and
   not a test runner's own state (node --test inside node --test skips every
   file when NODE_TEST_CONTEXT is inherited) */
export function cleanEnv(env = process.env) {
  const out = { ...env };
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_TEST_CONTEXT', 'E2E_SECRETS']) delete out[k];
  return out;
}
export function sh(cmd, { cwd, timeoutMs = 15 * 60 * 1000, env = {} } = {}) {
  const r = spawnSync('sh', ['-c', cmd], { cwd, env: { ...cleanEnv(), ...env }, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const output = ((r.stdout || '') + (r.stderr || '')).slice(-TAIL);
  return { cmd, code: r.status === null ? (r.error ? 'timeout' : 'killed') : r.status, output };
}
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + (r.stderr || r.stdout).trim().slice(0, 300));
  return r.stdout;
}

/* what changed against HEAD, as [{ status: 'A'|'M'|'D', file }] (renames split) */
export function changes(cwd) {
  git(['add', '-A'], cwd);
  const out = git(['diff', '--cached', '--name-status', '--no-renames', 'HEAD'], cwd);
  git(['reset', '-q'], cwd);
  return out.split('\n').filter(Boolean).map(l => { const [status, ...rest] = l.split('\t'); return { status: status[0], file: rest.join('\t') }; });
}

/* a regression test: a file under tests.dir whose name says it is a test */
export const isTestFile = (file, dir) => file.startsWith(dir) && /(^|[._-])(test|spec)s?([._-]|$)|^test_/i.test(path.basename(file));
const SAFE_PATH = /^[\w./@+-]+$/;

export function prove(cwd, config) {
  const steps = [];
  const fail = (reason) => ({ ok: false, reason, steps });
  const all = changes(cwd);
  if (!all.length) return fail('no change was made');
  const touched = all.filter(c => isProtected(c.file, config.protected)).map(c => c.file);
  if (touched.length) return fail('the change touches protected paths: ' + touched.join(', '));
  const testFiles = all.filter(c => c.status !== 'D' && isTestFile(c.file, config.tests.dir)).map(c => c.file);
  if (!testFiles.length) return fail(`no regression test was added under ${config.tests.dir}`);
  const bad = testFiles.find(f => !SAFE_PATH.test(f));
  if (bad) return fail('a test file name has characters the workflow will not put on a command line: ' + bad);
  const source = all.filter(c => !c.file.startsWith(config.tests.dir));
  if (!source.length) return fail('only tests changed: there is no fix to prove');
  const runTests = () => testFiles.map(f => sh(config.tests.one.replaceAll('{file}', f), { cwd }));

  /* red: the same tests on the code without the fix */
  const patch = path.join(cwd, '.implement', 'fix.patch');
  fs.mkdirSync(path.dirname(patch), { recursive: true });
  const files = source.map(c => c.file);
  git(['add', '-A', '--', ...files], cwd);
  fs.writeFileSync(patch, git(['diff', '--cached', '--binary', 'HEAD', '--', ...files], cwd));
  git(['reset', '-q', '--', ...files], cwd);
  const inHead = source.filter(c => c.status !== 'A').map(c => c.file);
  if (inHead.length) git(['checkout', '-q', 'HEAD', '--', ...inHead], cwd);
  for (const c of source.filter(c => c.status === 'A')) fs.rmSync(path.join(cwd, c.file), { force: true });
  let red;
  try { red = runTests(); }
  finally {
    git(['apply', '--binary', patch], cwd);
  }
  for (const r of red) steps.push({ step: 'without the fix (must fail)', ...r, pass: r.code !== 0 });
  if (red.every(r => r.code === 0)) return fail('the regression test passes WITHOUT the fix, so it does not reproduce the problem');

  /* green: with the fix, then the repo's own checks and its whole suite */
  for (const r of runTests()) steps.push({ step: 'with the fix (must pass)', ...r, pass: r.code === 0 });
  for (const c of config.checks) { const r = sh(c, { cwd }); steps.push({ step: 'check', ...r, pass: r.code === 0 }); }
  const suite = sh(config.tests.run, { cwd });
  steps.push({ step: 'whole suite', ...suite, pass: suite.code === 0 });
  const failed = steps.filter(s => !s.pass);
  if (failed.length) return fail('failed: ' + failed.map(s => `${s.step}: ${s.cmd}`).join('; '));
  return { ok: true, steps, testFiles, sourceFiles: files };
}

/* The end-to-end check: the repo's own scenario tests (e2e.run) against real
   services, with exactly the secrets e2e.secrets names, taken from all of the
   repo's secrets (the caller passes toJSON(secrets)). Output goes onto
   GitHub, so every secret value is blanked out of it. A missing secret is a
   failure, not a skipped check. Returns { ran, ok, required, steps, reason }. */
export function runE2E(cwd, config, allSecrets) {
  const e = config.e2e;
  if (!e) return { ran: false, ok: true, reason: 'no e2e in .indie-feedback-loop.yml' };
  const missing = e.secrets.filter(n => !allSecrets[n]);
  if (missing.length) return { ran: false, ok: false, required: e.required, steps: [], reason: 'these secrets are not set in the repository: ' + missing.join(', ') };
  const env = Object.fromEntries(e.secrets.map(n => [n, String(allSecrets[n])]));
  const blank = t => e.secrets.reduce((s, n) => (env[n].length >= 4 ? s.split(env[n]).join(`[secret:${n}]`) : s), t);
  const steps = [];
  for (const cmd of e.run) {
    const r = sh(cmd, { cwd, env, timeoutMs: 20 * 60 * 1000 });
    steps.push({ step: 'end to end', cmd, code: r.code, output: blank(r.output), pass: r.code === 0 });
    if (r.code !== 0) break;
  }
  const ok = steps.every(s => s.pass);
  return { ran: true, ok, required: e.required, steps, reason: ok ? '' : 'failed: ' + steps.filter(s => !s.pass).map(s => s.cmd).join('; ') };
}

/* The independent check's answer: the LAST ```json block, and it counts as
   verified only when it says so, says the test reproduces the problem, every
   criterion it lists is met, and it names no file that is not part of the
   fix (a scratch file the agent left in the working tree would otherwise be
   committed with it). */
export function parseCheck(text) {
  const block = jsonBlock(text);
  if (block.error) return { verified: false, reasons: [/no ```json/.test(block.error) ? 'the check gave no json verdict' : 'the check verdict does not parse'] };
  const v = block.value || {};
  const criteria = Array.isArray(v.criteria) ? v.criteria.filter(c => c && typeof c.id === 'string').map(c => ({ id: c.id, met: c.met === true, why: String(c.why || '').slice(0, 500) })) : [];
  const reasons = Array.isArray(v.reasons) ? v.reasons.filter(r => typeof r === 'string').map(r => r.slice(0, 500)) : [];
  const unrelatedFiles = Array.isArray(v.unrelatedFiles) ? v.unrelatedFiles.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim().slice(0, 300)).slice(0, 20) : [];
  const verified = v.verified === true && v.testReproducesProblem === true && criteria.length > 0 && criteria.every(c => c.met) && !unrelatedFiles.length;
  return { verified, testReproducesProblem: v.testReproducesProblem === true, criteria, unrelatedFiles, reasons };
}

/* The check before implementing: the LAST ```json block. It proceeds only on
   an explicit yes to all three questions; no answer is a no. */
export function parsePrecheck(text) {
  const block = jsonBlock(text);
  if (block.error) return { proceed: false, reasons: [/no ```json/.test(block.error) ? 'the check before implementing gave no json verdict' : 'the check before implementing does not parse'] };
  const v = block.value || {};
  const flags = { stillPresent: v.stillPresent === true, actionable: v.actionable === true, safe: v.safe === true };
  return {
    proceed: v.proceed === true && flags.stillPresent && flags.actionable && flags.safe, ...flags,
    reasons: Array.isArray(v.reasons) ? v.reasons.filter(r => typeof r === 'string').map(r => r.slice(0, 500)).slice(0, 12) : [],
    notes: typeof v.notes === 'string' ? v.notes.slice(0, 2000) : '',
  };
}

/* The agent's summary as the pull request's description: from its first
   "## " heading on. Anything before it is the agent talking to itself (a
   live run opened with a note about the sandbox's placeholder files). A
   summary without a heading is kept whole. */
export function prSummary(text) {
  const s = String(text || '');
  const m = /^## /m.exec(s);
  return (m ? s.slice(m.index) : s).trim();
}

/* the "## Acceptance criteria" ids of an issue body, for the check to answer */
export function criteriaIds(body) {
  const m = /^##\s+Acceptance criteria\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/mi.exec(String(body || ''));
  return [...new Set([...(m ? m[1] : '').matchAll(/\bAC(\d+)\b/g)].map(x => 'AC' + x[1]))];
}
