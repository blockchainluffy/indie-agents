/* Workflow step: read the app's .indie-agents.yml and write what the next
   steps need as GitHub step outputs (ok, error, node, python, pnpm, uv).
   Usage: node config.mjs <repo dir>   (appends to $GITHUB_OUTPUT when set) */
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, parseRepoConfig } from '../lib/repo-config.mjs';

const dir = process.argv[2] || '.';
const file = path.join(dir, CONFIG_FILE);
const r = fs.existsSync(file) ? parseRepoConfig(fs.readFileSync(file, 'utf8')) : { error: 'there is no ' + CONFIG_FILE };
const out = r.error
  ? { ok: 'false', error: r.error }
  : { ok: 'true', error: '', node: r.config.setup.node || '', python: r.config.setup.python || '',
      pnpm: String(r.config.setup.pnpm), uv: String(r.config.setup.uv) };
const lines = Object.entries(out).map(([k, v]) => `${k}=${String(v).replace(/\n/g, ' ')}`).join('\n') + '\n';
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines);
process.stdout.write(lines);
