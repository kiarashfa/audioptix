// Service worker of the offline standard (shared code: identical in every project, never edited there).
// scripts/offline/make-sw.mjs writes the build's sw.js as one generated `const KFA = {...}` line
// (the file list and its version) followed by this file.
//
// What it does, and nothing else:
// - The files the build lists are stored in one cache per version. A page, a script or a font of
//   the site is answered from that cache, offline too. A query string never matters: the cache key
//   is the path only, so `?s=...` links and the `?code=...` of a sign-in return open offline.
// - Everything else goes straight to the network: other hosts (analytics, cloud save), every address the
//   build does not list. Nothing is cached by accident. A stored audio or video file answers the byte-range
//   requests of an <audio> or <video> element from the stored copy (status 206).
// - A new version installs in the background and WAITS. The page shows an "update ready" note; the
//   visitor decides (message SKIP_WAITING). Nothing reloads or switches in the middle of use.
// - Files whose revision did not change are copied from the previous version, not downloaded again.
/* global KFA, self, caches, fetch, URL, Response, Headers */
'use strict';

const SCOPE = self.registration.scope; // always ends with "/"
const PREFIX = `kfa-offline/${KFA.name}/`;
const CURRENT = PREFIX + KFA.version;
const REV = 'x-kfa-rev';
const FILES = new Map(KFA.files.map(([file, rev, lazy]) => [file, { rev, lazy: !!lazy }]));
const BASE_PATH = new URL(SCOPE).pathname;

/** The address of a listed file: each path segment is encoded the way the browser sends it. */
const addressOf = (file) => new URL(file.split('/').map(encodeURIComponent).join('/'), SCOPE).href;

/** The part of the address below the scope, decoded (so it compares with the list), or null. */
function below(url) {
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const base = decodeURIComponent(BASE_PATH);
  return path.startsWith(base) ? path.slice(base.length) : null;
}

async function lookup(file) {
  const hit = await caches.match(addressOf(file), { cacheName: CURRENT, ignoreVary: true });
  return hit || null;
}

function withRevision(response, rev) {
  const headers = new Headers(response.headers);
  headers.set(REV, rev);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function store(file, response) {
  const cache = await caches.open(CURRENT);
  await cache.put(addressOf(file), withRevision(response, FILES.get(file).rev));
}

/** Install: fill this version's cache. Any failure fails the install, and the old version stays. */
async function install() {
  // A cache of this very version can exist: a failed earlier try (finished here), or the running
  // worker's own (kept: nothing in it is deleted).
  const existed = await caches.has(CURRENT);
  try {
    const cache = await caches.open(CURRENT);
    const older = (await caches.keys()).filter((n) => n.startsWith(PREFIX) && n !== CURRENT);
    const previous = older.length ? await caches.open(older[0]) : null;
    const todo = [];
    for (const [file, { rev, lazy }] of FILES) {
      const key = addressOf(file);
      if (existed && (await cache.match(key, { ignoreVary: true }))) continue;
      const was = previous ? await previous.match(key, { ignoreVary: true }) : null;
      if (was && was.headers.get(REV) === rev)
        await cache.put(key, was); // unchanged: no download
      else if (!lazy) todo.push([file, key]);
    }
    const workers = Array.from({ length: Math.min(6, todo.length) }, async () => {
      for (let item = todo.shift(); item; item = todo.shift()) {
        const [file, key] = item;
        const response = await fetch(key, { cache: 'reload', credentials: 'same-origin' });
        if (!response.ok || response.redirected) throw new Error(`${file}: ${response.status}`);
        await store(file, response);
      }
    });
    await Promise.all(workers);
  } catch (error) {
    if (!existed) await caches.delete(CURRENT);
    throw error;
  }
}

/** Activate: drop the caches of older versions (and of an earlier kind of worker), then take over. */
async function activate() {
  for (const name of await caches.keys()) {
    const old = name.startsWith(PREFIX) && name !== CURRENT;
    if (old || KFA.legacy.some((prefix) => name.startsWith(prefix))) await caches.delete(name);
  }
  await self.clients.claim();
}

/** A page: the listed file for this address (query string and hash ignored), else the network. */
async function navigate(request, url) {
  const rel = below(url);
  if (rel !== null) {
    const directory = rel === '' || rel.endsWith('/');
    const file = directory
      ? `${rel}index.html`
      : [rel, `${rel}.html`, `${rel}/index.html`].find((f) => FILES.has(f));
    if (file && FILES.has(file)) {
      // `/about` for a folder page: send the visitor to `/about/` so relative links work, as the host does
      if (!directory && file === `${rel}/index.html`)
        return Response.redirect(new URL(`${url.pathname}/${url.search}`, url).href, 301);
      const hit = await lookup(file);
      if (hit) return hit;
    }
  }
  try {
    return await fetch(request);
  } catch (error) {
    // Offline and not a listed page: the site's own 404 page, as the host would answer. A site at
    // the root of its host leaves other projects' addresses alone (the browser's own offline page).
    // A page of a folder that needs the network is not "missing": the browser's offline page says it better.
    const needsNetwork = rel !== null && KFA.online.some((folder) => rel.startsWith(folder));
    const page =
      KFA.notFound && BASE_PATH !== '/' && !needsNetwork ? await lookup(KFA.notFound) : null;
    if (!page) throw error;
    return new Response(page.body, { status: 404, statusText: 'Not Found', headers: page.headers });
  }
}

/** The answer to a HEAD request (a tag reader asks for the size first): the stored file's headers, no body. */
async function head(hit) {
  const headers = new Headers(hit.headers);
  headers.set('Content-Length', String((await hit.clone().blob()).size));
  headers.set('Accept-Ranges', 'bytes');
  return new Response(null, { status: 200, headers });
}

/** The part of a stored file that a Range request asks for (one range: what media elements send). */
async function slice(hit, range) {
  const blob = await hit.blob();
  const size = blob.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = m && (m[1] === '' ? size - Number(m[2]) : Number(m[1]));
  const end = m && m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (!m || !(start >= 0) || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': hit.headers.get('content-type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

/** A script, style, font or image of the build: the stored copy, else the network (stored when lazy). */
async function asset(request, file) {
  const hit = await lookup(file);
  const range = request.headers.get('range');
  if (hit && request.method === 'HEAD') return head(hit);
  if (hit) return range ? slice(hit, range) : hit;
  if (request.method === 'HEAD') return fetch(request);
  const response = await fetch(request);
  if (response.ok && response.status === 200 && response.type === 'basic' && FILES.get(file).lazy) {
    await store(file, response.clone()).catch(() => undefined);
  }
  return response;
}

self.addEventListener('install', (event) => event.waitUntil(install()));
self.addEventListener('activate', (event) => event.waitUntil(activate()));

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && request.method === 'GET') {
    event.respondWith(navigate(request, url));
    return;
  }
  const rel = below(url);
  if (rel !== null && FILES.has(rel)) event.respondWith(asset(request, rel));
});
