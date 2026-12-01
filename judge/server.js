/* The feedback judge: receives "Send feedback" reports from Indie Box apps
   (an app's FEEDBACK_WEBHOOK_URL points here), finds the app's repository in
   the Indie Box registry, judges each report against that app's source with a
   model of the operator's choosing, and files a GitHub issue for the ones
   that are real, written so the implementation workflow can reproduce and
   prove a fix. It never fixes anything.

   Everything it learns is kept per report under DATA_DIR/reports/<id>/:
   report.json (what came in), images/, video.<ext> and frames/ (a screen
   recording and the frames the model was shown, frames.json), pi.jsonl (the
   model's whole run), verdict.json, and for a valid report issue.md + filed.json. Without a
   GITHUB_TOKEN it runs DRY: nothing is sent to GitHub, issue.md is written
   all the same. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { validateReport, renderIssue, settle, checkIssue } from './report.js';
import { prepareCode, releaseCode, judge, extractFrames, JUDGE_APIS } from './judge.js';
import { createRegistry, findUpstream } from './registry.js';
import { CONFIG_FILE, parseRepoConfig } from '../lib/repo-config.mjs';

/* a .env beside the service, when run without docker (compose passes env_file) */
try { process.loadEnvFile(path.join(import.meta.dirname, '.env')); } catch { /* none */ }
const env = process.env;
const cfg = {
  port: Number(env.PORT) || 3060,
  secret: String(env.FEEDBACK_SECRET || '').trim(),
  api: String(env.JUDGE_API || 'openai-completions').trim(),
  url: String(env.JUDGE_URL || '').trim(),
  model: String(env.JUDGE_MODEL || '').trim(),
  key: String(env.JUDGE_KEY || '').trim(),
  contextWindow: Number(env.JUDGE_CONTEXT_WINDOW) || undefined,
  maxTokens: Number(env.JUDGE_MAX_TOKENS) || undefined,
  /* the app list: registry.json.in in the Indie Box repo (or a local copy),
     and an override file that wins over it */
  registryRepo: String(env.REGISTRY_REPO || 'brainbot-com/indie-box').trim(),
  registryPath: String(env.REGISTRY_PATH || 'registry/registry.json.in').trim(),
  registryFile: String(env.REGISTRY_FILE || '').trim(),
  overrideFile: String(env.APPS_OVERRIDE || '').trim(),
  token: String(env.GITHUB_TOKEN || '').trim(),
  label: String(env.GITHUB_LABEL || 'validated-feedback').trim(),
  dataDir: path.resolve(env.DATA_DIR || '/data'),
  runnerImage: String(env.RUNNER_IMAGE || 'feedback-judge-runner:latest').trim(),
  timeoutMin: Number(env.JUDGE_TIMEOUT_MIN) || 45,
  /* what it takes to file: the confidence, and a second run that agrees */
  minConfidence: env.JUDGE_MIN_CONFIDENCE ? Number(env.JUDGE_MIN_CONFIDENCE) : 0.7,
  confirmConfidence: env.JUDGE_CONFIRM_CONFIDENCE ? Number(env.JUDGE_CONFIRM_CONFIDENCE) : 0.5,
  confirm: env.JUDGE_CONFIRM !== '0',
};

const missing = ['secret', 'url', 'model'].filter(k => !cfg[k]);
if (missing.length) {
  console.error('feedback-judge: set ' + missing.map(k => ({ secret: 'FEEDBACK_SECRET', url: 'JUDGE_URL', model: 'JUDGE_MODEL' })[k]).join(', '));
  process.exit(1);
}
for (const k of ['minConfidence', 'confirmConfidence']) if (!(cfg[k] >= 0 && cfg[k] <= 1)) { console.error('feedback-judge: JUDGE_MIN_CONFIDENCE and JUDGE_CONFIRM_CONFIDENCE must be between 0 and 1'); process.exit(1); }
if (!JUDGE_APIS.includes(cfg.api)) { console.error('feedback-judge: JUDGE_API must be ' + JUDGE_APIS.join(' or ')); process.exit(1); }
if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.registryRepo)) { console.error('feedback-judge: REGISTRY_REPO must be owner/name'); process.exit(1); }
const reportsDir = path.join(cfg.dataDir, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
const DRY = !cfg.token;

/* ---- GitHub, called by the service only (pi never holds the token) */
async function gh(method, url, body) {
  const res = await fetch('https://api.github.com' + url, {
    method,
    headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
               ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('GitHub ' + method + ' ' + url + ': ' + res.status + ' ' + (await res.text()).slice(0, 300));
  return res.json();
}
/* the open issues the judge has filed in a repo, for spotting duplicates */
async function knownIssues(repo) {
  if (DRY) return [];
  const list = await gh('GET', `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(cfg.label)}&per_page=40`);
  return list.filter(i => !i.pull_request).map(i => ({ number: i.number, title: i.title, excerpt: String(i.body || '').slice(0, 600) }));
}

/* ---- which app is which repo */
const registry = createRegistry({
  overrideFile: cfg.overrideFile,
  load: async () => {
    if (cfg.registryFile) return JSON.parse(fs.readFileSync(cfg.registryFile, 'utf8'));
    if (!cfg.token) throw new Error('without GITHUB_TOKEN set REGISTRY_FILE (a local registry.json.in) or APPS_OVERRIDE');
    const res = await fetch(`https://api.github.com/repos/${cfg.registryRepo}/contents/${cfg.registryPath}`, {
      headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`GitHub ${cfg.registryRepo}/${cfg.registryPath}: ${res.status}`);
    return res.json();
  },
});
/* the app's .indie-agents.yml from a checkout: { config } or { error } */
function repoConfigIn(dir) {
  const file = path.join(dir, CONFIG_FILE);
  if (!fs.existsSync(file)) return { error: 'no ' + CONFIG_FILE };
  return parseRepoConfig(fs.readFileSync(file, 'utf8'));
}

/* ---- the queue: one judgement at a time, rebuilt from disk at boot */
const queue = [];
let busy = false;
const write = (dir, name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');

async function process1(id) {
  const dir = path.join(reportsDir, id);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  const workDir = path.join(cfg.dataDir, 'work', id);
  let code = null;
  try {
    const app = await registry.resolve(report.app);
    if (!app) throw new Error(`the app "${report.app}" is not in the registry (any more)`);
    const issues = await knownIssues(app.repo);
    code = await prepareCode({ dataDir: cfg.dataDir, app, token: cfg.token, commit: report.commit, workDir });
    /* built on another registry app? Then that one is checked out too */
    const upstream = findUpstream(code.dirs.main, await registry.apps(), app.id);
    if (upstream) {
      await releaseCode({ mirrors: code.mirrors, workDir });
      code = await prepareCode({ dataDir: cfg.dataDir, app, upstream, token: cfg.token, commit: report.commit, workDir });
    }
    const rc = repoConfigIn(code.dirs.repo);
    const repoConfig = rc.config || null;
    /* a screen recording becomes frames once, for both runs */
    let video = null;
    if (report.video) {
      video = await extractFrames({ report, reportDir: dir, cfg });
      write(dir, 'frames.json', { frames: video.frames, duration: video.duration, error: video.error });
      if (video.error) console.warn(`${id}: screen recording: ${video.error}`);
    }
    const ctx = { report, reportDir: dir, code, app, upstream, repoConfig, knownIssues: issues, cfg, video };
    const first = await judge(ctx);
    let verdict = checkIssue(first.verdict);
    let { meta } = first;
    /* a valid verdict files an issue, so it gets a second, independent run */
    let second = null;
    if (verdict.verdict === 'valid' && verdict.confidence >= cfg.minConfidence && cfg.confirm) {
      second = await judge({ ...ctx, pass: 2 });
      write(dir, 'verdict.2.json', { ...second.verdict, ...second.meta });
      meta = { ...meta, seconds: meta.seconds + second.meta.seconds, confirmedBy: second.verdict.verdict };
    }
    verdict = settle(verdict, second && checkIssue(second.verdict), cfg.minConfidence, cfg.confirmConfidence);
    const judgedAt = new Date().toISOString();
    write(dir, 'verdict.json', { ...verdict, ...meta, app: app.id, repo: app.repo, upstream: upstream ? upstream.repo : null,
                                 repoConfig: rc.error || 'ok', judgedAt, dryRun: DRY });
    console.log(`${id} (${app.id}): ${verdict.verdict}` + (verdict.reason ? ' (' + verdict.reason + ')' : '') + ` in ${meta.seconds}s`);
    if (verdict.verdict === 'valid') {
      const target = verdict.fileIn === 'upstream' && upstream ? upstream.repo : app.repo;
      const body = renderIssue({ verdict, report, repos: { repo: app.repo, main: app.repo, upstream: upstream && upstream.repo }, shas: code.shas, judgedAt,
                                videoFrames: video ? video.frames.length : null });
      write(dir, 'issue.md', `# ${verdict.issue.title}\n\n_${target}_\n\n${body}`);
      if (DRY) console.log(`${id}: dry run, issue.md written for ${target}, nothing sent to GitHub`);
      else {
        const made = await gh('POST', `/repos/${target}/issues`, { title: verdict.issue.title, body, labels: [cfg.label] });
        write(dir, 'filed.json', { repo: target, number: made.number, url: made.html_url });
        console.log(`${id}: filed ${target}#${made.number} ${made.html_url}`);
      }
    }
  } catch (e) {
    /* a failure of ours (git, docker, GitHub), not a verdict on the report:
       written down so it is not retried forever at every boot */
    write(dir, 'verdict.json', { verdict: 'error', reason: e.message, judgedAt: new Date().toISOString(), dryRun: DRY });
    console.error(`${id}: error: ${e.message}`);
  } finally {
    if (code) await releaseCode({ mirrors: code.mirrors, workDir });
    else fs.rmSync(workDir, { recursive: true, force: true });
  }
}
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) await process1(queue.shift());
  busy = false;
}
for (const id of fs.readdirSync(reportsDir).sort()) {
  if (fs.existsSync(path.join(reportsDir, id, 'report.json')) && !fs.existsSync(path.join(reportsDir, id, 'verdict.json'))) queue.push(id);
}

/* ---- the webhook */
const app = express();
app.disable('x-powered-by');
/* a 25 MB screen recording is about 34 MB as base64 */
app.use(express.json({ limit: '40mb' }));
const want = Buffer.from(cfg.secret);
function authorized(req) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
app.get('/health', (_req, res) => res.json({ ok: true, queued: queue.length, busy, dryRun: DRY }));
app.post('/feedback', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
  const { report, images, video, error } = validateReport(req.body);
  if (error) return res.status(400).json({ error });
  /* the app must be one the registry (or the override) knows */
  let app;
  try { app = await registry.resolve(report.app); }
  catch (e) { console.error('registry: ' + e.message); return res.status(503).json({ error: 'the app registry is unavailable, try again later' }); }
  if (!app) return res.status(400).json({ error: `unknown app "${report.app}"` });
  const dir = path.join(reportsDir, report.id);
  if (fs.existsSync(dir)) return res.json({ id: report.id, duplicate: true });
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  images.forEach((img, i) => fs.writeFileSync(path.join(dir, 'images', `${i + 1}.${img.ext}`), img.bytes));
  if (video) fs.writeFileSync(path.join(dir, 'video.' + video.ext), video.bytes);
  write(dir, 'report.json', report);
  queue.push(report.id);
  drain();
  res.status(202).json({ id: report.id });
});
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.type === 'entity.too.large' ? 'too large' : 'bad request' }));

app.listen(cfg.port, () => {
  console.log(`feedback-judge on :${cfg.port}, model ${cfg.model} at ${cfg.url}, apps from ` +
    (cfg.registryFile || `${cfg.registryRepo}/${cfg.registryPath}`) + (cfg.overrideFile ? ` + ${cfg.overrideFile}` : '') +
    (DRY ? ' (DRY RUN: no GITHUB_TOKEN)' : ''));
  if (queue.length) console.log(`resuming ${queue.length} report(s) without a verdict`);
  drain();
});
