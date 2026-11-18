/* Workflow step: the app's own setup commands (setup.run), in order, in the
   app's checkout. A failing one stops the run. */
import fs from 'node:fs';
import { parseRepoConfig } from '../lib/repo-config.mjs';
import { sh } from './core.mjs';

const { config } = parseRepoConfig(fs.readFileSync('.indie-agents.yml', 'utf8'));
for (const cmd of config.setup.run) {
  console.log('$ ' + cmd);
  const r = sh(cmd, { cwd: '.', timeoutMs: 20 * 60 * 1000 });
  console.log(r.output);
  if (r.code !== 0) { console.error(`setup failed (${r.code}): ${cmd}`); process.exit(1); }
}
