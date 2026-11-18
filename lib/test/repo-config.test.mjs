import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRepoConfig, isProtected, allowedBash } from '../repo-config.mjs';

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
