import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prove, parseCheck, criteriaIds, isTestFile, prSummary } from '../core.mjs';
import { parseRepoConfig } from '../../lib/repo-config.mjs';

const CONFIG = parseRepoConfig(`
checks: [node --check add.js]
tests: { run: "node --test 'test/*.test.mjs'", one: "node --test {file}", dir: test/ }
protected: [secret.txt]
`).config;

/* a repo whose add() is wrong: it subtracts */
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prove-'));
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  w('add.js', 'export const add = (a, b) => a - b;\n');
  w('test/existing.test.mjs', "import { test } from 'node:test';\ntest('ok', () => {});\n");
  w('secret.txt', 'x\n');
  w('.git/info/exclude', '');
  execSync('git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init && printf ".implement/\\n" >> .git/info/exclude', { cwd: dir, shell: '/bin/sh' });
  return { dir, w, read: f => fs.readFileSync(path.join(dir, f), 'utf8') };
}
const REPRO = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../add.js';\ntest('adds', () => assert.equal(add(2, 3), 5));\n";

test('a real fix with a reproducing test is proven, and the fix is back in place afterwards', () => {
  const r = repo();
  r.w('test/add.test.mjs', REPRO);
  r.w('add.js', 'export const add = (a, b) => a + b;\n');
  const p = prove(r.dir, CONFIG);
  assert.equal(p.ok, true, p.reason + JSON.stringify(p.steps, null, 1));
  assert.deepEqual(p.testFiles, ['test/add.test.mjs']);
  assert.ok(p.steps.find(s => s.step.startsWith('without')).code !== 0, 'red');
  assert.equal(r.read('add.js'), 'export const add = (a, b) => a + b;\n', 'the fix is restored');
});

test('a test that passes without the fix does not prove anything', () => {
  const r = repo();
  r.w('test/add.test.mjs', "import { test } from 'node:test';\ntest('nothing', () => {});\n");
  r.w('add.js', 'export const add = (a, b) => a + b;\n');
  const p = prove(r.dir, CONFIG);
  assert.equal(p.ok, false);
  assert.match(p.reason, /passes WITHOUT the fix/);
  assert.equal(r.read('add.js'), 'export const add = (a, b) => a + b;\n', 'the fix is restored even then');
});

test('a fix that does not make the test pass, a protected change, no test or no fix are refused', () => {
  let r = repo();
  r.w('test/add.test.mjs', REPRO);
  r.w('add.js', 'export const add = (a, b) => a * b;\n');
  assert.match(prove(r.dir, CONFIG).reason, /with the fix/);
  r = repo(); r.w('test/add.test.mjs', REPRO); r.w('add.js', 'export const add = (a, b) => a + b;\n'); r.w('secret.txt', 'y\n');
  assert.match(prove(r.dir, CONFIG).reason, /protected paths: secret.txt/);
  r = repo(); r.w('add.js', 'export const add = (a, b) => a + b;\n');
  assert.match(prove(r.dir, CONFIG).reason, /no regression test/);
  r = repo(); r.w('test/add.test.mjs', REPRO);
  assert.match(prove(r.dir, CONFIG).reason, /only tests changed/);
  r = repo();
  assert.match(prove(r.dir, CONFIG).reason, /no change/);
});

test('a new source file is taken out for the red run and put back', () => {
  const r = repo();
  r.w('test/add.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../sum.js';\ntest('sum', () => assert.equal(sum([1, 2]), 3));\n");
  r.w('sum.js', 'export const sum = xs => xs.reduce((a, b) => a + b, 0);\n');
  const p = prove(r.dir, CONFIG);
  assert.equal(p.ok, true, p.reason);
  assert.ok(fs.existsSync(path.join(r.dir, 'sum.js')));
});

test('the independent check counts only a full yes', () => {
  const j = o => 'text\n```json\n' + JSON.stringify(o) + '\n```\n';
  assert.equal(parseCheck(j({ verified: true, testReproducesProblem: true, criteria: [{ id: 'AC1', met: true }] })).verified, true);
  assert.equal(parseCheck(j({ verified: true, testReproducesProblem: false, criteria: [{ id: 'AC1', met: true }] })).verified, false);
  assert.equal(parseCheck(j({ verified: true, testReproducesProblem: true, criteria: [{ id: 'AC1', met: false }] })).verified, false);
  assert.equal(parseCheck(j({ verified: true, testReproducesProblem: true, criteria: [] })).verified, false);
  assert.equal(parseCheck('no json').verified, false);
  /* a scratch file left in the working tree would be committed with the fix */
  const stray = parseCheck(j({ verified: true, testReproducesProblem: true, criteria: [{ id: 'AC1', met: true }], unrelatedFiles: ['.probe-tmp/probe.mjs'] }));
  assert.equal(stray.verified, false);
  assert.deepEqual(stray.unrelatedFiles, ['.probe-tmp/probe.mjs']);
  assert.deepEqual(parseCheck(j({ verified: true, testReproducesProblem: true, criteria: [{ id: 'AC1', met: true }], unrelatedFiles: [] })).unrelatedFiles, []);
  /* a note before the first heading is the agent talking to itself, not the description */
  assert.equal(prSummary('Those are placeholders the sandbox mounts.\n\n## What changed\nA fix.\n## Open points\nNone'), '## What changed\nA fix.\n## Open points\nNone');
  assert.equal(prSummary('No headings at all.'), 'No headings at all.');
  assert.equal(prSummary(''), '');
  assert.deepEqual(criteriaIds('## Acceptance criteria\n- AC1 a\n- AC2 b, see AC1\n## Scope\nAC9'), ['AC1', 'AC2']);
  assert.ok(isTestFile('test/issue-1.test.mjs', 'test/') && isTestFile('tests/test_api.py', 'tests/') && !isTestFile('test/helpers/server.mjs', 'test/'));
});

test('the check before implementing proceeds only on an explicit yes to everything', async () => {
  const { parsePrecheck } = await import('../core.mjs');
  const j = o => 'text\n```json\n' + JSON.stringify(o) + '\n```\n';
  const yes = { proceed: true, stillPresent: true, actionable: true, safe: true, reasons: ['r'], notes: 'n' };
  assert.equal(parsePrecheck(j(yes)).proceed, true);
  assert.equal(parsePrecheck(j(yes)).notes, 'n');
  assert.equal(parsePrecheck(j({ ...yes, stillPresent: false })).proceed, false, 'already fixed');
  assert.equal(parsePrecheck(j({ ...yes, safe: 'yes' })).proceed, false, 'only a real true counts');
  assert.equal(parsePrecheck(j({ ...yes, proceed: false })).proceed, false);
  assert.equal(parsePrecheck('no json').proceed, false);
});

test('the end-to-end check gets only its secrets, blanks them from output, and fails on a missing one', async () => {
  const { runE2E } = await import('../core.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
  const config = parseRepoConfig(`
tests: { run: "true", one: "true {file}", dir: test/ }
e2e: { run: ["printf 'key=%s other=%s' \\"$E2E_KEY\\" \\"$OTHER_SECRET\\"; [ -n \\"$E2E_KEY\\" ]"], secrets: [E2E_KEY] }
`).config;
  const all = { E2E_KEY: 'sk-live-123456', OTHER_SECRET: 'must-not-appear', CLAUDE_CODE_OAUTH_TOKEN: 'x' };
  const r = runE2E(dir, config, all);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.steps[0].output, /key=\[secret:E2E_KEY\] other=$/, 'blanked, and an unlisted secret is not passed');
  assert.doesNotMatch(r.steps[0].output, /sk-live-123456/);
  const missing = runE2E(dir, config, {});
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /not set in the repository: E2E_KEY/);
  assert.deepEqual(runE2E(dir, parseRepoConfig('tests: { run: "true", one: "true {file}", dir: test/ }').config, all), { ran: false, ok: true, reason: 'no e2e in .indie-feedback-loop.yml' });
});
