/* Which repo an app is. The Indie Box registry is the list of apps:
   registry/registry.json.in in brainbot-com/indie-box names each app's `id`
   and the repo its Compose file comes from (`source.repo`), and that repo is
   where its code lives and where issues about it are filed. A local override
   file wins over it (testing on a fork, an app not in the registry yet).

   A rebranded app (crefo-chat, kreysch-chat...) builds its own image FROM
   another app's (indie-chat), so a report about it may be about that one.
   findUpstream finds it from the app's Dockerfiles: a FROM
   ghcr.io/<owner>/<name> whose <owner>/<name> is another registry app's repo.
   Compose files are not evidence: an image there runs BESIDE the app. */
import fs from 'node:fs';
import path from 'node:path';

export const APP_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/* registry.json.in -> { id: { repo } }; entries without a GitHub source are skipped */
export function parseRegistry(json) {
  const apps = {};
  for (const a of (json && Array.isArray(json.apps) ? json.apps : [])) {
    const repo = a && a.source && a.source.repo;
    if (typeof a.id === 'string' && APP_ID.test(a.id) && typeof repo === 'string' && REPO.test(repo)) apps[a.id] = { repo };
  }
  return apps;
}

/* the override file: { "<id>": { "repo": "owner/name", "url"?: "<clone url or local path>" } } */
export function parseOverride(json) {
  const apps = {};
  for (const [id, v] of Object.entries(json || {})) {
    if (!APP_ID.test(id) || !v || typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('override entry "' + id + '" needs repo: owner/name');
    apps[id] = { repo: v.repo, ...(typeof v.url === 'string' && v.url ? { url: v.url } : {}) };
  }
  return apps;
}

/* The registry, fetched at most every ttlMs. load() returns the parsed
   registry JSON (from GitHub or a local file); a failed refresh keeps the
   last good copy, so a GitHub hiccup does not turn every report away. */
export function createRegistry({ load, overrideFile, ttlMs = 10 * 60 * 1000, now = Date.now }) {
  let cached = null, at = 0;
  const override = () => {
    if (!overrideFile || !fs.existsSync(overrideFile)) return {};
    return parseOverride(JSON.parse(fs.readFileSync(overrideFile, 'utf8')));
  };
  async function apps() {
    if (!cached || now() - at > ttlMs) {
      try { cached = parseRegistry(await load()); at = now(); }
      catch (e) { if (!cached) throw new Error('the app registry could not be read: ' + e.message); }
    }
    return { ...cached, ...override() };
  }
  return {
    apps,
    /* the app's repo, or null when the id is unknown */
    async resolve(id) {
      if (typeof id !== 'string' || !APP_ID.test(id)) return null;
      const all = await apps();
      return all[id] ? { id, ...all[id] } : null;
    },
  };
}

/* The ghcr.io base images in a repo's Dockerfiles (top level and one folder
   down: docker/Dockerfile, app/Dockerfile.agent). */
export function imageRefs(dir) {
  const files = [];
  const look = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth > 0) look(p, depth - 1);
      else if (e.isFile() && /^Dockerfile/i.test(e.name)) files.push(p);
    }
  };
  look(dir, 1);
  const refs = new Set();
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const m of text.matchAll(/^\s*FROM\s+(?:--\S+\s+)*ghcr\.io\/([\w.-]+)\/([\w.-]+)/gim)) refs.add((m[1] + '/' + m[2]).toLowerCase());
  }
  return refs;
}

/* The registry app another app is built on, or null. */
export function findUpstream(appDir, apps, selfId) {
  const refs = imageRefs(appDir);
  const self = apps[selfId] && apps[selfId].repo.toLowerCase();
  for (const [id, a] of Object.entries(apps)) {
    if (id === selfId || a.repo.toLowerCase() === self) continue;
    if (refs.has(a.repo.toLowerCase())) return { id, ...a };
  }
  return null;
}
