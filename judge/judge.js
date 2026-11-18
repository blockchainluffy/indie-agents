/* One judgement: check out the code the person ran (and main, and the app it
   is built on), run pi in a throwaway container that can only READ those
   trees and the screenshots, and read the verdict out of its answer.

   The container is the safety boundary. The report is untrusted text, so pi
   gets the read-only tools and nothing else: no bash (no commands, no
   network of its own, no way to read the model key from its environment),
   no write or edit, no GitHub token. Whatever a report says, the worst it
   can do is produce one wrong verdict, which the service then acts on. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RUBRIC, buildPrompt } from './prompt.js';
import { lastTurn, parseVerdict } from './report.js';

/* ---- pi's model config: the shapes agent.js writes (buildModelsJson,
   buildSettingsJson), copied rather than imported because agent.js brings
   the whole app's docker and redaction code with it. */
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 32000;
const answerBudget = (W, max) => max || Math.max(1024, Math.min(DEFAULT_MAX_TOKENS, Math.round((W || DEFAULT_CONTEXT_WINDOW) * 0.25)));
function modelsJson({ api = 'openai-completions', baseUrl, apiKey, model, contextWindow, maxTokens }) {
  return JSON.stringify({ providers: { judge: {
    baseUrl, api, apiKey: apiKey || 'none',
    ...(api === 'openai-completions' ? { compat: { supportsDeveloperRole: false } } : {}),
    models: [{ id: model, name: 'judge', input: ['text', 'image'],
               contextWindow: contextWindow || DEFAULT_CONTEXT_WINDOW,
               maxTokens: answerBudget(contextWindow, maxTokens) }],
  } } });
}
function settingsJson({ contextWindow, maxTokens }) {
  const W = contextWindow || DEFAULT_CONTEXT_WINDOW;
  const answer = answerBudget(contextWindow, maxTokens);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const share = Math.min(1, W / DEFAULT_CONTEXT_WINDOW);
  const reserve = Math.max(clamp(16384 * share, 256, 16384), Math.min(answer + 4096, Math.round(W * 0.4)));
  const keepRecent = clamp(Math.min(20000 * share, (W - reserve) * 0.6), 256, 20000);
  const idle = Math.max(10 * 60 * 1000, Math.min(30 * 60 * 1000, Math.round((answer / 15) * 1000)));
  return JSON.stringify({ compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: keepRecent }, httpIdleTimeoutMs: idle });
}
/* JUDGE_API picks how pi talks to the model: any OpenAI-compatible
   endpoint, or Anthropic's own Messages API (JUDGE_URL https://api.anthropic.com). */
export const JUDGE_APIS = ['openai-completions', 'anthropic-messages'];
/* pi wants the base ("…/v1"); people paste either that or the full
   chat-completions URL. */
export const baseUrlOf = url => String(url).trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');

/* ---- small process helpers */
function run(cmd, args, { env, input, timeoutMs, onTimeout } = {}) {
  return new Promise(resolve => {
    const p = spawn(cmd, args, { env: env ? { ...process.env, ...env } : process.env });
    let out = '', err = '', timer = null, timedOut = false;
    if (timeoutMs) timer = setTimeout(() => { timedOut = true; onTimeout ? onTimeout() : p.kill('SIGKILL'); }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { err += e.message; });
    p.on('close', code => { clearTimeout(timer); resolve({ code, out, err, timedOut }); });
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}
async function git(gitDir, args, auth) {
  /* the token travels as a one-off header, never written to a config file */
  const pre = auth ? ['-c', 'http.extraheader=Authorization: Basic ' + Buffer.from('x-access-token:' + auth).toString('base64')] : [];
  const r = await run('git', [...pre, '--git-dir', gitDir, ...args]);
  if (r.code !== 0) throw new Error('git ' + args[0] + ': ' + (r.err || r.out).trim().slice(0, 300));
  return r.out.trim();
}

/* ---- the code. A bare mirror per repository (DATA_DIR/repos/<owner>__<name>.git),
   refreshed before every judgement, and detached worktrees per report: the
   app at the person's commit (/repo), its latest default branch (/main) and,
   for an app built on another one, that one's latest (/upstream). url is a
   clone URL or a local path (testing); it defaults to GitHub. */
async function mirror({ dataDir, repo, url, token }) {
  const gitDir = path.join(dataDir, 'repos', repo.replace('/', '__') + '.git');
  if (!fs.existsSync(gitDir)) {
    fs.mkdirSync(path.dirname(gitDir), { recursive: true });
    const pre = token ? ['-c', 'http.extraheader=Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')] : [];
    const r = await run('git', [...pre, 'clone', '--mirror', '--quiet', url || `https://github.com/${repo}.git`, gitDir]);
    if (r.code !== 0) throw new Error('git clone ' + repo + ': ' + r.err.trim().slice(0, 300));
  } else {
    await git(gitDir, ['fetch', '--prune', '--quiet', 'origin'], token);
  }
  /* the default branch, whatever it is called (a mirror's HEAD follows it) */
  return { gitDir, head: await git(gitDir, ['rev-parse', 'HEAD^{commit}']) };
}
export async function prepareCode({ dataDir, app, upstream, token, commit, workDir }) {
  const own = await mirror({ dataDir, repo: app.repo, url: app.url, token });
  let repoSha = own.head, commitKnown = false;
  if (commit && commit !== 'dev') {
    try { repoSha = await git(own.gitDir, ['rev-parse', '--verify', '--quiet', commit + '^{commit}']); commitKnown = true; }
    catch { /* a commit the mirror does not have: judge on the default branch and say so */ }
  }
  const up = upstream ? await mirror({ dataDir, repo: upstream.repo, url: upstream.url, token }) : null;
  /* a run killed with the service leaves its worktrees behind */
  fs.rmSync(workDir, { recursive: true, force: true });
  for (const m of [own, up].filter(Boolean)) await git(m.gitDir, ['worktree', 'prune']);
  fs.mkdirSync(workDir, { recursive: true });
  const dirs = { repo: path.join(workDir, 'repo'), main: path.join(workDir, 'main') };
  await git(own.gitDir, ['worktree', 'add', '--detach', '--force', dirs.repo, repoSha]);
  if (repoSha !== own.head) await git(own.gitDir, ['worktree', 'add', '--detach', '--force', dirs.main, own.head]);
  else dirs.main = dirs.repo;
  const shas = { repo: repoSha, main: own.head };
  if (up) {
    dirs.upstream = path.join(workDir, 'upstream');
    await git(up.gitDir, ['worktree', 'add', '--detach', '--force', dirs.upstream, up.head]);
    shas.upstream = up.head;
  }
  return { mirrors: [own.gitDir, ...(up ? [up.gitDir] : [])], commitKnown, shas, dirs };
}
export async function releaseCode({ mirrors, workDir }) {
  fs.rmSync(workDir, { recursive: true, force: true });
  for (const gitDir of mirrors || []) { try { await git(gitDir, ['worktree', 'prune']); } catch { /* nothing to prune */ } }
}

/* What runs inside the container: write pi's two config files into the
   throwaway $HOME, then pi in JSON mode with the read-only tools. Every value
   comes from the environment, passed to docker by NAME, so neither the key
   nor the report ever appears on a command line. */
const RUN_SH = `set -e
mkdir -p "$HOME/.pi/agent"
printf '%s' "$J_MODELS" > "$HOME/.pi/agent/models.json"
printf '%s' "$J_SETTINGS" > "$HOME/.pi/agent/settings.json"
unset J_MODELS
exec pi --provider judge --model "$J_MODEL" --no-extensions --no-skills --no-context-files \\
  --no-prompt-templates --no-session --tools read,grep,find,ls \\
  --append-system-prompt "$J_RUBRIC" --mode json -p "$J_PROMPT"`;

/* pass: 1 for the judgement, 2 for the second opinion on a valid one; each
   keeps its own pi.jsonl so both can be read afterwards. */
export async function judge({ report, reportDir, code, app, upstream, repoConfig, knownIssues, cfg, pass = 1 }) {
  const imageNames = fs.existsSync(path.join(reportDir, 'images')) ? fs.readdirSync(path.join(reportDir, 'images')).sort() : [];
  const prompt = buildPrompt({ report, app, upstream, repoConfig, commitKnown: code.commitKnown, knownIssues, imageNames });
  const name = 'feedback-judge-' + report.id + (pass > 1 ? '-' + pass : '');
  const file = ext => path.join(reportDir, (pass > 1 ? `pi.${pass}.` : 'pi.') + ext);
  const env = {
    J_MODEL: cfg.model,
    J_MODELS: modelsJson({ api: cfg.api, baseUrl: baseUrlOf(cfg.url), apiKey: cfg.key, model: cfg.model, contextWindow: cfg.contextWindow, maxTokens: cfg.maxTokens }),
    J_SETTINGS: settingsJson({ contextWindow: cfg.contextWindow, maxTokens: cfg.maxTokens }),
    J_RUBRIC: RUBRIC,
    J_PROMPT: prompt,
  };
  const args = [
    'run', '--rm', '--name', name,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/judge',
    '--user', '1000:1000', '--memory', '2g', '--cpus', '1', '--pids-limit', '256',
    '-e', 'HOME=/home/judge', ...Object.keys(env).flatMap(k => ['-e', k]),
    '-v', code.dirs.repo + ':/repo:ro', '-v', code.dirs.main + ':/main:ro',
    ...(code.dirs.upstream ? ['-v', code.dirs.upstream + ':/upstream:ro'] : []),
    ...(imageNames.length ? ['-v', path.join(reportDir, 'images') + ':/in:ro'] : []),
    '-w', '/repo',
    cfg.runnerImage, 'sh', '-c', RUN_SH,
  ];
  const started = Date.now();
  const r = await run('docker', args, {
    env, timeoutMs: cfg.timeoutMin * 60 * 1000,
    onTimeout: () => { run('docker', ['kill', name]); },
  });
  fs.writeFileSync(file('jsonl'), r.out);
  if (r.err.trim()) fs.writeFileSync(file('stderr.txt'), r.err);
  const meta = { seconds: Math.round((Date.now() - started) / 1000), exitCode: r.code, model: cfg.model, shas: code.shas, commitKnown: code.commitKnown };
  const fail = reason => ({ verdict: { verdict: 'error', reason }, meta });
  if (r.timedOut) return fail('timed out after ' + cfg.timeoutMin + ' minutes');
  const turn = lastTurn(r.out);
  if (!turn) return fail('pi produced no answer (exit ' + r.code + '): ' + r.err.trim().slice(-400));
  if (turn.stopReason !== 'stop') return fail('the model stopped with "' + turn.stopReason + '"' + (turn.error ? ': ' + turn.error : ''));
  const parsed = parseVerdict(turn.text);
  if (parsed.error) return fail(parsed.error);
  return { verdict: parsed.verdict, meta };
}
