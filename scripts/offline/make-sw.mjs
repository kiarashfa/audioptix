// Writes sw.js into a built site: the list of files the service worker keeps for offline use.
// One shared script for every stack (see offline-core/README.md in Repo Organizer). Do not edit a
// copy in a repo: change the original and sync it.
//
//   node scripts/offline/make-sw.mjs <root>          write <root>/sw.js
//   node scripts/offline/make-sw.mjs <root> --check  write nothing, fail if sw.js is missing or stale
//
// <root> is the folder that is served as the site root: `dist` (Astro, Vite, run it LAST in the
// build) or `public` for plain HTML (the output is committed, like the sitemap).
//
// The site address is read from the canonical link of <root>/index.html, so the project name (which
// names the cache) and the base path are written down in one place only. File names in sw.js are
// relative to the worker, so it works under any base path.
//
// The project's own choices are in scripts/offline/offline.json (all keys optional):
//   exclude        globs of files that are never cached (the network answers them)
//   online         folders of pages that need the network: the pages, and every file only they use
//   lazy           globs of files not stored at install, but kept after their first use
//   eager          globs that stay stored at install although `lazy` matches them
//   include        globs of audio, video or archives the owner wants stored (they are left out by default)
//   budgetMB       most the install may download (default 10); the build fails above it
//   legacyCaches   names (prefixes) of caches an earlier kind of worker left; removed on activate
//
// Never cached, whatever the config says: sw.js, source maps, robots.txt, sitemaps, link-preview
// images (og-image.*), hidden files, and a .woff next to its .woff2. Audio, video and archives are left out
// by default (big, and a folder of them grows); `include` stores the ones listed, and the worker then also
// answers the byte-range requests an <audio> or <video> element makes. `exclude` always wins.

/* global process, console, URL */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const NEVER = [
  'sw.js',
  '**/*.map',
  'robots.txt',
  'sitemap*.xml',
  'CNAME',
  '**/og-image.*',
  '**/.*',
  '**/.*/**',
];
const MEDIA = ['**/*.{mp3,m4a,aac,ogg,oga,opus,wav,flac,mp4,m4v,webm,mov,mkv,zip,tar,gz,7z}'];
const KEYS = ['exclude', 'include', 'online', 'lazy', 'eager', 'budgetMB', 'legacyCaches'];

/** A glob (`*` inside a folder, `**` across folders, `{a,b}`, `?`) as a regular expression. A trailing `/` means the whole folder. */
export function glob(pattern) {
  let p = pattern.endsWith('/') ? `${pattern}**` : pattern;
  p = p.replace(/^\.?\//, '');
  let out = '';
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      i++;
      if (p[i + 1] === '/') {
        i++;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') {
      depth++;
      out += '(?:';
    } else if (c === '}' && depth) {
      depth--;
      out += ')';
    } else if (c === ',' && depth) out += '|';
    else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
const any = (list) => {
  const rx = list.map(glob);
  return (file) => rx.some((r) => r.test(file));
};

function walk(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(relative(base, full).split('\\').join('/'));
  }
  return out.sort();
}

const sha = (data, n) => createHash('sha256').update(data).digest('hex').slice(0, n);
const MB = 1024 * 1024;

/** The stem of a font file without its hash and extension, to find a .woff that a .woff2 replaces. */
const fontStem = (file) => file.replace(/\.woff2?$/, '').replace(/[-.][A-Za-z0-9_-]{8}$/, '');

/** Files that the pages of `online` folders use and no other page uses. */
function onlineOnly(root, files, online, base) {
  const inFolder = any(online);
  const isOnlinePage = (f) => f.endsWith('.html') && inFolder(f);
  const text = new Map();
  const read = (f) => {
    if (!text.has(f)) text.set(f, readFileSync(join(root, f), 'utf8'));
    return text.get(f);
  };
  const set = new Set(files);
  const SCANNED = /\.(html|js|mjs|css)$/;
  const TOKEN = /[A-Za-z0-9_@~%./-]+\.[A-Za-z0-9]{1,6}(?![A-Za-z0-9_])/g;
  const refs = (f) => {
    const found = new Set();
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    for (const [token] of read(f).matchAll(TOKEN)) {
      const candidates = [];
      if (token.startsWith('/')) {
        if (token.startsWith(base)) candidates.push(token.slice(base.length));
        else if (base === '/') candidates.push(token.slice(1));
      } else {
        candidates.push(posix.resolve('/', dir, token).slice(1), token.replace(/^\.\//, ''));
      }
      for (const c of candidates) if (set.has(c) && c !== f) found.add(c);
    }
    return found;
  };
  const reach = (starts) => {
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length) {
      const f = queue.pop();
      if (!SCANNED.test(f)) continue;
      for (const next of refs(f)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return seen;
  };
  const pages = files.filter((f) => f.endsWith('.html'));
  const shared = reach(pages.filter((f) => !isOnlinePage(f)));
  const only = reach(pages.filter(isOnlinePage));
  return new Set([...only].filter((f) => !shared.has(f)));
}

export function readConfig(file) {
  if (!existsSync(file)) return {};
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const unknown = Object.keys(config).filter((k) => !KEYS.includes(k));
  if (unknown.length)
    throw new Error(
      `offline.json: unknown key ${unknown.join(', ')} (allowed: ${KEYS.join(', ')})`,
    );
  for (const k of ['exclude', 'include', 'online', 'lazy', 'eager', 'legacyCaches']) {
    if (k in config && !(Array.isArray(config[k]) && config[k].every((s) => typeof s === 'string')))
      throw new Error(`offline.json: ${k} must be a list of strings`);
  }
  if ('budgetMB' in config && !(typeof config.budgetMB === 'number' && config.budgetMB > 0))
    throw new Error('offline.json: budgetMB must be a positive number');
  return config;
}

/** What goes into sw.js, and what is left out and why. Pure: reads the folder, writes nothing. */
export function plan(root, config = {}) {
  if (!existsSync(join(root, 'index.html')))
    throw new Error(`${root}/index.html does not exist (build first)`);
  const home = readFileSync(join(root, 'index.html'), 'utf8');
  const address =
    /<link\s+rel="canonical"\s+href="([^"]+)"/i.exec(home) ??
    /<meta\s+property="og:url"\s+content="([^"]+)"/i.exec(home);
  if (!address)
    throw new Error('index.html has no canonical link or og:url, so the project name is unknown');
  const site = new URL(address[1]);
  const base = site.pathname.replace(/\/?$/, '/');
  const name = (base === '/' ? site.hostname : base.split('/').filter(Boolean)[0]).toLowerCase();

  const all = walk(root);
  const media = any(MEDIA);
  const included = any(config.include ?? []);
  const hard = any([...NEVER, ...(config.exclude ?? [])]);
  const never = (f) => hard(f) || (media(f) && !included(f));
  const lazyMatch = any(config.lazy ?? []);
  const eagerMatch = any(config.eager ?? []);
  const left = []; // [file, reason]
  let files = [];
  for (const f of all) {
    if (never(f)) left.push([f, 'excluded']);
    else files.push(f);
  }
  const stems = new Set(files.filter((f) => f.endsWith('.woff2')).map(fontStem));
  files = files.filter((f) => {
    const dup = f.endsWith('.woff') && stems.has(fontStem(f));
    if (dup) left.push([f, 'a .woff2 of the same font is kept']);
    return !dup;
  });
  if (config.online?.length) {
    const drop = onlineOnly(root, files, config.online, base);
    const onlinePage = any(config.online);
    files = files.filter((f) => {
      if (drop.has(f) || (f.endsWith('.html') && onlinePage(f))) {
        left.push([f, 'online only']);
        return false;
      }
      return true;
    });
  }
  const entries = files.map((f) => {
    const lazy = lazyMatch(f) && !eagerMatch(f);
    const bytes = readFileSync(join(root, f));
    return { file: f, rev: sha(bytes, 10), size: bytes.length, lazy };
  });
  const notFound = entries.some((e) => e.file === '404.html') ? '404.html' : null;
  const install = entries.filter((e) => !e.lazy);
  return {
    name,
    base,
    notFound,
    entries,
    left,
    installBytes: install.reduce((n, e) => n + e.size, 0),
    lazyBytes: entries.filter((e) => e.lazy).reduce((n, e) => n + e.size, 0),
    budget: (config.budgetMB ?? 10) * MB,
    legacy: config.legacyCaches ?? [],
    // folders that need the network: offline, the browser's own page answers them, not the 404 page
    online: (config.online ?? [])
      .map((s) => s.replace(/^\.?\//, ''))
      .filter((s) => s.endsWith('/') && !/[*?{]/.test(s)),
  };
}

/** The text of sw.js for a plan. */
export function render(p, core) {
  const version = sha(
    JSON.stringify([
      core,
      p.name,
      p.notFound,
      p.legacy,
      p.online,
      p.entries.map((e) => [e.file, e.rev, e.lazy]),
    ]),
    12,
  );
  const files = p.entries
    .map((e) => `    ${JSON.stringify(e.lazy ? [e.file, e.rev, 1] : [e.file, e.rev])}`)
    .join(',\n');
  const kfa = `const KFA = {\n  name: ${JSON.stringify(p.name)},\n  version: ${JSON.stringify(version)},\n  notFound: ${JSON.stringify(p.notFound)},\n  legacy: ${JSON.stringify(p.legacy)},\n  online: ${JSON.stringify(p.online)},\n  files: [\n${files},\n  ],\n};\n`;
  return {
    text: `// Generated by scripts/offline/make-sw.mjs. Do not edit: run the build.\n${kfa}\n${core}`,
    version,
  };
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const rootArg = args.find((a) => !a.startsWith('--'));
  const fail = (message) => {
    console.error(`make-sw: ${message}`);
    process.exit(1);
  };
  if (!rootArg) {
    console.error('usage: node scripts/offline/make-sw.mjs <root> [--check]');
    process.exit(2);
  }
  const root = resolve(rootArg);
  let p;
  try {
    p = plan(root, readConfig(join(HERE, 'offline.json')));
  } catch (e) {
    fail(e.message);
  }
  if (p.installBytes > p.budget)
    fail(
      `the install would download ${(p.installBytes / MB).toFixed(1)} MB, over the budget of ${(p.budget / MB).toFixed(0)} MB. ` +
        'List big optional files under "lazy", or pages that need the network under "online", or files under "exclude", in scripts/offline/offline.json.',
    );
  const core = readFileSync(join(HERE, 'sw-core.js'), 'utf8');
  const { text, version } = render(p, core);
  const file = join(root, 'sw.js');
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text)
      fail(
        `${rootArg}/sw.js is missing or out of date: run the build (npm run build:offline) and commit the result`,
      );
    console.log(`make-sw: ${rootArg}/sw.js is current (${version})`);
    return;
  }
  writeFileSync(file, text);
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  console.log(
    `make-sw: ${p.entries.filter((e) => !e.lazy).length} files stored at install (${kb(p.installBytes)}), ` +
      `${p.entries.filter((e) => e.lazy).length} after first use (${kb(p.lazyBytes)}), ${p.left.length} left out; ` +
      `${p.name} ${version}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
