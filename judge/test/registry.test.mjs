import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRegistry, parseOverride, createRegistry, findUpstream } from '../registry.js';

const REGISTRY = { schema_version: 1, apps: [
  { id: 'indie-chat', source: { repo: 'brainbot-com/indie-chat', path: 'indiebox/indie-chat.compose.yml' } },
  { id: 'crefo-chat', source: { repo: 'brainbot-com/crefo-chat', path: 'indiebox/crefo-chat.compose.yml' } },
  { id: 'hand-added' },
  { id: 'Bad Id', source: { repo: 'x/y' } },
] };

test('the registry maps app ids to repos and skips entries without a source', () => {
  assert.deepEqual(parseRegistry(REGISTRY), { 'indie-chat': { repo: 'brainbot-com/indie-chat' }, 'crefo-chat': { repo: 'brainbot-com/crefo-chat' } });
  assert.throws(() => parseOverride({ x: { repo: 'nope' } }), /owner\/name/);
});

test('the override wins, unknown ids resolve to null, a failed refresh keeps the last copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const overrideFile = path.join(dir, 'o.json');
  fs.writeFileSync(overrideFile, JSON.stringify({ 'indie-chat': { repo: 'me/indie-chat', url: '/src/indie-chat' } }));
  let t = 0, fail = false, loads = 0;
  const reg = createRegistry({ overrideFile, ttlMs: 10, now: () => t, load: async () => { loads++; if (fail) throw new Error('down'); return REGISTRY; } });
  assert.deepEqual(await reg.resolve('indie-chat'), { id: 'indie-chat', repo: 'me/indie-chat', url: '/src/indie-chat' });
  assert.deepEqual(await reg.resolve('crefo-chat'), { id: 'crefo-chat', repo: 'brainbot-com/crefo-chat' });
  assert.equal(await reg.resolve('nope'), null);
  assert.equal(await reg.resolve('../x'), null);
  assert.equal(loads, 1, 'cached');
  t = 100; fail = true;
  assert.equal((await reg.resolve('crefo-chat')).repo, 'brainbot-com/crefo-chat', 'last good copy');
  const cold = createRegistry({ load: async () => { throw new Error('down'); } });
  await assert.rejects(cold.resolve('indie-chat'), /registry could not be read/);
});

test('an app built FROM another registry app finds it as its upstream', () => {
  const apps = parseRegistry(REGISTRY);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  fs.mkdirSync(path.join(dir, 'indiebox'));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'ARG TAG\nFROM --platform=linux/amd64 ghcr.io/brainbot-com/indie-chat:${TAG}\nCOPY config /config\n');
  fs.writeFileSync(path.join(dir, 'indiebox', 'crefo-chat.compose.yml'), 'services:\n  app:\n    image: ghcr.io/brainbot-com/crefo-chat:1.0\n');
  assert.deepEqual(findUpstream(dir, apps, 'crefo-chat'), { id: 'indie-chat', repo: 'brainbot-com/indie-chat' });
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  fs.writeFileSync(path.join(plain, 'Dockerfile'), 'FROM ghcr.io/brainbot-com/indie-chat:1\n');
  assert.equal(findUpstream(plain, apps, 'indie-chat'), null, 'never itself');
  fs.writeFileSync(path.join(plain, 'Dockerfile'), 'FROM node:22\n');
  fs.writeFileSync(path.join(plain, 'x.compose.yml'), 'services: { a: { image: ghcr.io/brainbot-com/crefo-chat:1 } }\n');
  assert.equal(findUpstream(plain, apps, 'indie-chat'), null, 'an image in a compose file runs beside the app');
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:22\n');
  assert.equal(findUpstream(dir, apps, 'crefo-chat'), null);
});
