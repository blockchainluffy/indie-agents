/* .indie-feedback-loop.yml: how an app repo is set up and tested, read by the
   judge (so the reproduction spec in an issue matches how that repo tests) and
   by the implementation workflow (setup, the commands the agent may run, what
   it must not touch). The reference with comments is
   contract/indie-feedback-loop.yml.

   parseRepoConfig never throws: it returns { config } or { error }, and the
   caller decides (the judge carries on with defaults, CI stops and says so). */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export const CONFIG_FILE = '.indie-feedback-loop.yml';
export const DEFAULT_PROTECTED = ['.github/', '.env*', CONFIG_FILE];

/* Reads and parses the app's CONFIG_FILE in dir: { config } or { error }.
   Like parseRepoConfig, it never throws. */
export function readRepoConfig(dir) {
  const file = path.join(dir, CONFIG_FILE);
  if (!fs.existsSync(file)) return { error: 'there is no ' + CONFIG_FILE };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { error: `${CONFIG_FILE} cannot be read: ${e.message}` }; }
  return parseRepoConfig(text);
}
/* secrets an end-to-end check may ask for: an Actions secret name, but never
   one of the workflow's own credentials (the board's included) */
const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
const RESERVED_SECRETS = /^(GITHUB_|ACTIONS_|RUNNER_)|^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|GH_TOKEN|E2E_SECRETS|PROJECT_TOKEN|BOARD_APP_KEY|BOARD_TOKEN)$/;

const isStr = v => typeof v === 'string' && v.trim() !== '';
const list = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
/* one line, no shell control characters a config could smuggle into the
   allow list of the agent (it is a pattern for Claude Code, not a script) */
const command = v => isStr(v) && v.length <= 300 && !/[\n\r`]|\$\(/.test(v);
const relPath = v => isStr(v) && v.length <= 200 && !v.startsWith('/') && !v.split('/').includes('..');

export function parseRepoConfig(text) {
  let raw;
  try { raw = YAML.parse(String(text || '')); } catch (e) { return { error: 'it does not parse: ' + e.message.split('\n')[0] }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'it is not a mapping' };
  const errors = [];

  const docs = list(raw.docs);
  if (!docs.every(relPath)) errors.push('docs must be relative paths');

  const s = raw.setup || {};
  const setup = {
    node: s.node == null ? null : String(s.node),
    python: s.python == null ? null : String(s.python),
    pnpm: s.pnpm === true,
    uv: s.uv === true,
    run: list(s.run),
  };
  for (const k of ['node', 'python']) if (setup[k] != null && !/^[\w.]{1,20}$/.test(setup[k])) errors.push(`setup.${k} is not a version`);
  if (!setup.run.every(command)) errors.push('setup.run must be one-line commands');

  const checks = list(raw.checks);
  if (!checks.every(command)) errors.push('checks must be one-line commands');

  const t = raw.tests || {};
  const tests = { run: t.run, one: t.one, dir: t.dir, example: t.example == null ? null : t.example };
  if (!command(tests.run)) errors.push('tests.run is required: the command that runs the whole suite');
  if (!command(tests.one) || !tests.one.includes('{file}')) errors.push('tests.one is required and must contain {file}: the command that runs one test file');
  if (!relPath(tests.dir)) errors.push('tests.dir is required: where a regression test goes');
  if (tests.example != null && !relPath(tests.example)) errors.push('tests.example must be a relative path');

  /* end-to-end: the repo's own scenario tests against real services, run by
     the workflow after the proof with the secrets named here. Written and
     owned by people: their folder is protected from the agent. */
  let e2e = null;
  if (raw.e2e != null) {
    const e = raw.e2e || {};
    e2e = { run: list(e.run), secrets: list(e.secrets), dir: e.dir == null ? null : e.dir, required: e.required !== false };
    if (!e2e.run.length || !e2e.run.every(command)) errors.push('e2e.run must be one or more one-line commands');
    if (!e2e.secrets.every(n => typeof n === 'string' && SECRET_NAME.test(n) && !RESERVED_SECRETS.test(n))) errors.push('e2e.secrets must be secret names (A-Z, 0-9, _), not the workflow\'s own');
    if (e2e.dir != null && !relPath(e2e.dir)) errors.push('e2e.dir must be a relative path');
    if (e.required != null && typeof e.required !== 'boolean') errors.push('e2e.required must be true or false');
    if (e2e.dir) e2e.dir = e2e.dir.replace(/\/?$/, '/');
  }

  const protectedPaths = [...new Set([...DEFAULT_PROTECTED, ...list(raw.protected), ...(e2e && e2e.dir ? [e2e.dir] : [])])];
  if (!protectedPaths.every(p => isStr(p) && p.length <= 200)) errors.push('protected must be paths or globs');

  if (errors.length) return { error: errors.join('; ') };
  return { config: { docs: docs.length ? docs : ['README.md'], setup, checks, tests: { ...tests, dir: tests.dir.replace(/\/?$/, '/') }, e2e, protected: protectedPaths } };
}

/* Whether a changed path is protected: a trailing "/" is a folder, "*" any
   run of characters within a name, "**" any run including "/". */
export function isProtected(file, patterns) {
  return patterns.some(p => {
    if (p.endsWith('/')) return file.startsWith(p);
    const re = new RegExp('^' + p.split('**').map(part => part.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
    return re.test(file) || re.test(file.split('/').pop());
  });
}

/* The Bash rules Claude Code gets: exactly the repo's own commands, plus a
   look at the change. "{file}" in tests.one becomes a wildcard. */
export function allowedBash(config) {
  const rules = [...config.checks, config.tests.run, config.tests.one.replace('{file}', '*').replace(/\s*\*$/, ':*'), 'git diff:*', 'git status:*'];
  return [...new Set(rules)].map(c => `Bash(${c})`);
}
