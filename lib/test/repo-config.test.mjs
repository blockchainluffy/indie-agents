import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRepoConfig, isProtected, allowedBash, readRepoConfig, CONFIG_FILE } from '../repo-config.mjs';

const GOOD = `
docs: [CLAUDE.md]
setup: { node: "22", run: [npm ci] }
checks: [npm run check]
tests:
  run: node --test 'test/**/*.test.mjs'
  one: node --test {file}
  dir: test
  example: test/server.test.mjs
protected: ["project/vendor/", "**/package-lock.json"]
`;

test('a good config is read with defaults filled in', () => {
  const { config, error } = parseRepoConfig(GOOD);
  assert.equal(error, undefined);
  assert.deepEqual(config.docs, ['CLAUDE.md']);
  assert.equal(config.setup.node, '22');
  assert.equal(config.tests.dir, 'test/');
  assert.ok(config.protected.includes('.github/') && config.protected.includes('project/vendor/'));
});

test('a config without a way to run one test, or with smuggled commands, is refused', () => {
  assert.match(parseRepoConfig('docs: [README.md]').error, /tests.run is required/);
  assert.match(parseRepoConfig(GOOD.replace('{file}', 'x')).error, /must contain \{file\}/);
  assert.match(parseRepoConfig(GOOD.replace('npm run check', 'npm run check $(curl x)')).error, /checks/);
  assert.match(parseRepoConfig(GOOD.replace('dir: test', 'dir: ../etc')).error, /tests.dir/);
  assert.match(parseRepoConfig(': : :').error, /parse|mapping/);
});

test('protected paths and the allow list', () => {
  const { config } = parseRepoConfig(GOOD);
  assert.ok(isProtected('.github/workflows/x.yml', config.protected));
  assert.ok(isProtected('.env.local', config.protected));
  assert.ok(isProtected('feedback/package-lock.json', config.protected));
  assert.ok(isProtected('project/vendor/react.js', config.protected));
  assert.ok(!isProtected('server.js', config.protected));
  assert.deepEqual(allowedBash(config), [
    'Bash(npm run check)', "Bash(node --test 'test/**/*.test.mjs')", 'Bash(node --test:*)', 'Bash(git diff:*)', 'Bash(git status:*)',
  ]);
});

test('an e2e section names commands and secrets, and its folder becomes protected', () => {
  const { config, error } = parseRepoConfig(GOOD + 'e2e:\n  run: [npm run e2e]\n  secrets: [E2E_ANTHROPIC_KEY]\n  dir: e2e\n');
  assert.equal(error, undefined);
  assert.deepEqual(config.e2e, { run: ['npm run e2e'], secrets: ['E2E_ANTHROPIC_KEY'], dir: 'e2e/', required: true });
  assert.ok(isProtected('e2e/chat.test.mjs', config.protected), 'the agent may not edit them');
  assert.ok(!allowedBash(config).some(r => r.includes('e2e')), 'the agent may not run them');
  assert.equal(parseRepoConfig(GOOD).config.e2e, null, 'optional');
  assert.match(parseRepoConfig(GOOD + 'e2e:\n  run: [x]\n  secrets: [CLAUDE_CODE_OAUTH_TOKEN]\n').error, /e2e.secrets/);
  assert.match(parseRepoConfig(GOOD + 'e2e:\n  run: [x]\n  secrets: [GITHUB_TOKEN]\n').error, /e2e.secrets/);
  for (const name of ['PROJECT_TOKEN', 'BOARD_APP_KEY', 'BOARD_TOKEN']) {
    assert.match(parseRepoConfig(GOOD + `e2e:\n  run: [x]\n  secrets: [${name}]\n`).error, /e2e.secrets/, `the board's ${name} is never handed to e2e tests`);
  }
  assert.match(parseRepoConfig(GOOD + 'e2e:\n  secrets: [A]\n').error, /e2e.run/);
  assert.equal(parseRepoConfig(GOOD + 'e2e:\n  run: [x]\n  required: false\n').config.e2e.required, false);
});

test('the config file is read from the app checkout, and a missing one is reported', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-config-'));
  try {
    assert.match(readRepoConfig(dir).error, /there is no \.indie-feedback-loop\.yml/);
    fs.writeFileSync(path.join(dir, CONFIG_FILE), GOOD);
    assert.equal(readRepoConfig(dir).config.tests.dir, 'test/');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the agent may not change the config file', () => {
  const { config } = parseRepoConfig(GOOD);
  assert.ok(isProtected('.indie-feedback-loop.yml', config.protected));
});
