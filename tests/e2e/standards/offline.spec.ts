// The shared offline and install suite. The same file runs in every repo (vendored from offline-core,
// tests/e2e/standards/offline.spec.ts); the inputs are tests/e2e/site.config.ts and the build.
// It checks what every site promises: after one visit the whole site opens offline (also with a query
// string), unknown addresses show the 404 page, what the project left out is not cached, a new version
// waits for the visitor, and the install button appears only when the browser offers installing.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import site from '../site.config.ts';
import { expect, settle, test } from './fixtures.ts';
import { builtPages } from './pages.ts';

// Workers and offline mode are driven through Chrome's protocol.
test.skip(({ browserName }) => browserName !== 'chromium', 'service workers are tested in Chrome');
test.use({ serviceWorkers: 'allow' });

const root = process.cwd();
const dist = path.resolve(root, site.dir);

interface Plan {
  entries: { file: string; lazy: boolean }[];
  online: string[];
  left: [string, string][];
  name: string;
}

async function planOfBuild(): Promise<Plan> {
  const make = await import(pathToFileURL(path.join(root, 'scripts/offline/make-sw.mjs')).href);
  return make.plan(dist, make.readConfig(path.join(root, 'scripts/offline/offline.json')));
}

/** The first visit installs the worker; from the next load on it controls the page. */
async function installed(page: Page, url: string) {
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

const cached = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname);
    }
    return out;
  });

test.describe('offline', () => {
  test('a worker controls the site and keeps what the build lists', async ({ page }) => {
    await installed(page, './');
    const scope = await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistration())?.scope,
    );
    expect(scope).toBe(new URL('./', page.url()).href);

    const plan = await planOfBuild();
    const caches = await cached(page);
    const names = Object.keys(caches);
    expect(names, 'one cache of this site').toHaveLength(1);
    expect(names[0]).toMatch(new RegExp(`^kfa-offline/${plan.name}/[0-9a-f]{12}$`));
    const stored = new Set(caches[names[0] as string]);
    const base = new URL('./', page.url()).pathname;
    for (const { file, lazy } of plan.entries) {
      if (lazy) continue;
      expect(
        stored.has(base + file.split('/').map(encodeURIComponent).join('/')),
        `${file} is kept`,
      ).toBe(true);
    }
    for (const [file] of plan.left) {
      expect(stored.has(base + file), `${file} is left out`).toBe(false);
    }
    expect(stored.has(`${base}sw.js`)).toBe(false);
  });

  test('every page opens offline, with or without a query string', async ({
    page,
    context,
    problems,
  }) => {
    const plan = await planOfBuild();
    // Pages in a folder that needs the network are tested separately.
    const pages = builtPages(site).filter(
      (p) => !plan.online.some((folder) => p.startsWith(folder)),
    );
    // Every page is opened twice (online, then offline): more pages need more time.
    test.setTimeout(30_000 + pages.length * 6_000);
    await installed(page, './');
    // The visitor has used the site once: pages and what they load on demand are stored.
    for (const p of pages) {
      await page.goto(p);
      await settle(page);
    }
    problems.length = 0;

    await context.setOffline(true);
    try {
      for (const p of pages) {
        const query = p === pages[0] ? '?s=abc123&utm_source=x' : '';
        const response = await page.goto(p + query);
        expect(response?.status(), `${p} offline`).toBe(200);
        await settle(page);
        expect(new URL(page.url()).search, `${p} keeps its query string`).toBe(query);
        await expect(page.locator('main, body').first()).toBeVisible();
        expect(await page.title(), `${p} has its title`).not.toBe('');
      }
      // The return of a sign-in (Dropbox sends ?code=...&state=...) lands on the page, not on an error.
      const back = await page.goto('./?code=abc&state=xyz');
      expect(back?.status()).toBe(200);
      expect(new URL(page.url()).search).toBe('?code=abc&state=xyz');
      // A file the project left out of the cache is network only by design: it may fail offline.
      const unexpected = problems.filter(
        (line) => !plan.left.some(([file]) => line.includes(`/${file}`)),
      );
      expect(unexpected, 'nothing else failed to load offline').toEqual([]);
    } finally {
      await context.setOffline(false);
    }
  });

  test('a folder that needs the network gets the browser offline page, not the 404', async ({
    page,
    context,
  }) => {
    const plan = await planOfBuild();
    test.skip(plan.online.length === 0, 'the project has no online-only folder');
    await installed(page, './');
    await context.setOffline(true);
    try {
      for (const folder of plan.online) {
        await expect(page.goto(folder)).rejects.toThrow(/net::ERR_/);
      }
    } finally {
      await context.setOffline(false);
    }
  });

  test('a stored audio or video file answers byte-range requests offline', async ({
    page,
    context,
  }) => {
    const plan = await planOfBuild();
    const media = plan.entries.find(
      (e) => !e.lazy && /\.(mp3|m4a|ogg|wav|mp4|webm)$/i.test(e.file),
    );
    test.skip(!media, 'the project stores no audio or video');
    await installed(page, './');
    await context.setOffline(true);
    try {
      const got = await page.evaluate(async (file) => {
        const res = await fetch(file, { headers: { Range: 'bytes=10-109' } });
        return {
          status: res.status,
          length: (await res.arrayBuffer()).byteLength,
          range: res.headers.get('content-range'),
        };
      }, media!.file);
      expect(got.status).toBe(206);
      expect(got.length).toBe(100);
      expect(got.range).toMatch(/^bytes 10-109\//);
      // a tag reader asks for the size with HEAD first
      const size = await page.evaluate(async (file) => {
        const res = await fetch(file, { method: 'HEAD' });
        return { status: res.status, length: Number(res.headers.get('content-length')) };
      }, media!.file);
      expect(size.status).toBe(200);
      expect(size.length).toBeGreaterThan(110);
    } finally {
      await context.setOffline(false);
    }
  });

  test('an unknown address offline shows the 404 page', async ({ page, context }) => {
    test.skip(site.base === '/', 'a site at the root leaves other addresses to the browser');
    await installed(page, './');
    await context.setOffline(true);
    try {
      const response = await page.goto('no/such/page/');
      expect(response?.status()).toBe(404);
      await expect(page).toHaveTitle(/^Not found/);
    } finally {
      await context.setOffline(false);
    }
  });
});

test.describe('updates', () => {
  const port = 4400 + 600 + ([...site.name].reduce((n, c) => n + c.charCodeAt(0), 0) % 500);
  const origin = `http://127.0.0.1:${port}${site.base}`;
  let dir = '';
  let server: ChildProcess | undefined;

  test.beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'kfa-update-'));
    cpSync(dist, dir, { recursive: true });
    server = spawn(
      process.execPath,
      [path.join(root, 'tests/e2e/standards/serve.mjs'), dir, site.base, String(port)],
      { stdio: 'ignore' },
    );
    for (let i = 0; i < 50; i++) {
      if (
        await fetch(origin).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  test.afterAll(() => {
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** A second release: one page changes, and the build step writes the new sw.js, as the real build does. */
  function release(mark: string) {
    const index = path.join(dir, 'index.html');
    expect(existsSync(index)).toBe(true);
    appendFileSync(index, `\n<!-- ${mark} -->\n`);
    const made = spawnSync(process.execPath, ['scripts/offline/make-sw.mjs', dir], { cwd: root });
    expect(made.status, String(made.stderr)).toBe(0);
  }

  test('a new version waits for the visitor and is never switched on by itself', async ({
    page,
    context,
  }) => {
    // The release is served from a second local address, which the shared watcher would treat as a third party.
    await context.unroute('**/*');
    // A returning visitor who answered the cookie bar already (the second address has no stored answer yet).
    await page.addInitScript(() =>
      localStorage.setItem('kfa-consent', JSON.stringify({ v: 1, analytics: 'denied' })),
    );
    await installed(page, origin);
    await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
    const note = page.locator('[data-update]').first();
    await expect(note).toBeHidden();

    release('second release');
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    await expect(note).toBeVisible({ timeout: 15_000 });
    // Still the old version: the page did not reload, and the new one is only waiting.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { kept: number }).kept)).toBe(1);
    expect(
      await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
    ).toBe(true);
    expect(Object.keys(await cached(page))).toHaveLength(2);

    // "Later" hides the note; a new visit asks again.
    await note.locator('[data-update-later]').click();
    await expect(note).toBeHidden();
    await page.reload();
    await expect(note).toBeVisible();

    // "Update now" hands over and reloads once, onto the new files.
    await Promise.all([page.waitForEvent('load'), note.locator('[data-update-reload]').click()]);
    await expect(page.locator('[data-update]').first()).toBeHidden();
    await expect.poll(async () => Object.keys(await cached(page)).length).toBe(1);
    const html = await page.evaluate(() => fetch(location.pathname).then((r) => r.text()));
    expect(html).toContain('second release');
    expect(
      await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
    ).toBe(false);
  });
});

test.describe('install', () => {
  test('the install button appears only when the browser offers installing', async ({ page }) => {
    // A floating install box waits before it shows; the fake clock skips the wait.
    await page.clock.install();
    await page.goto('./');
    const html = page.locator('html');
    const shown = () =>
      page
        .locator('[data-install]')
        .evaluateAll((els) => els.filter((e) => !(e as HTMLElement).hidden).length);
    await expect(html).not.toHaveAttribute('data-pwa-install', 'offered');
    expect(await shown(), 'hidden before the browser offers it').toBe(0);

    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
      };
      event.prompt = async () => {
        (window as unknown as { prompted: boolean }).prompted = true;
      };
      window.dispatchEvent(event);
    });
    await page.clock.fastForward(16_000);
    await expect(html).toHaveAttribute('data-pwa-install', 'offered');

    // A button that sits in a menu exists only while the menu is open: the project's own tests press that
    // one. A button in the page is pressed here the way a visitor would.
    if ((await shown()) > 0) {
      await page.locator('[data-install]:not([hidden])').first().dispatchEvent('click');
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted))
        .toBe(true);
      await expect.poll(shown).toBe(0);
      await expect(html).not.toHaveAttribute('data-pwa-install', 'offered');
    }
  });
});
