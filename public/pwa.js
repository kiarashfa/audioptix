// Page side of the offline standard (shared code: identical in every project, never edited there).
// Registers the service worker (scripts/offline/make-sw.mjs writes it), offers a new version and
// offers installing. The look of both is the project's own: this file only sets `hidden` on, and
// listens to, the elements below. Where a page has none, it adds a plain one (styled by pwa.css).
//
//   [data-install]          a button that installs the app; shown only where the browser offers it
//   [data-install-slot]     where the default install box goes (one box per slot). A slot may sit in a
//                           menu that is built only when it opens: the box is added when the slot appears
//   [data-install-dismiss]  "Not now" inside the box: hides it for 30 days
//   [data-install-hint]     iPhone and iPad only: the "Share, then Add to Home Screen" line
//   [data-update]           the note "a new version is ready", with [data-update-reload] ("Update now")
//                           and [data-update-later] inside it
// With `float: true` and no button or slot, the install box floats in after 15 seconds instead.
// <html data-pwa-install="offered"> says the browser offers installing now (and nothing was declined);
// <html data-pwa="standalone"> is set when running as an installed app.
//
// A new version is never switched on by itself: it waits until the visitor presses the button, or
// every tab of the site is closed.

                             
                                                                                                                      
               
                                                                                     
                   
                                                                                                   
                  
 

                                            
                          
 

const TEXT = {
  install: 'Install app',
  installNote: 'Works offline, opens in its own window',
  dismiss: 'Not now',
  hint: 'Tap the Share button, then Add to Home Screen.',
  update: 'A new version is ready.',
  updateNow: 'Update now',
  later: 'Later',
};
const DISMISSED_FOR = 30 * 24 * 60 * 60 * 1000;
const RECHECK = 60 * 60 * 1000;
const FLOAT_DELAY = 15_000;
const ARROW =
  '<svg class="pwa-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M12 3v12m0 0l-5-5m5 5l5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const all =                        (selector        ) =>
  Array.from(document.querySelectorAll   (selector));
const one =                        (selector        ) => document.querySelector   (selector);

function element(html        )              {
  const holder = document.createElement('div');
  holder.innerHTML = html.trim();
  return holder.firstElementChild               ;
}

let started = false;

export function initPwa(options            )       {
  if (started || typeof window === 'undefined') return;
  started = true;
  const base = options.base.replace(/\/?$/, '/');
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator                                        ).standalone === true;
  if (standalone) document.documentElement.dataset.pwa = 'standalone';
  watchInstall(base, standalone, options.float === true);
  if (!('serviceWorker' in navigator)) return;
  if (!options.enabled) {
    void forget(base);
    return;
  }
  const start = () => {
    navigator.serviceWorker
      .register(`${base}sw.js`, { scope: base })
      .then(watchUpdates)
      .catch(() => {
        // Private mode, or a browser that blocks workers: the site still works online.
      });
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

/** Development: remove a worker that an earlier preview build of this site left on the same address. */
async function forget(base        ) {
  const scope = new URL(base, location.origin).href;
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    if (registration.scope === scope) await registration.unregister();
  }
}

/* ---------------------------------------------------------------- updates */

function updateNote()              {
  const existing = one('[data-update]');
  if (existing) return existing;
  const note = element(
    `<div class="pwa-update" data-update role="status" hidden><span class="pwa-update-text">${TEXT.update}</span>` +
      `<button type="button" class="pwa-button pwa-primary" data-update-reload>${TEXT.updateNow}</button>` +
      `<button type="button" class="pwa-button" data-update-later>${TEXT.later}</button></div>`,
  );
  document.body.append(note);
  return note;
}

function watchUpdates(registration                           ) {
  let waiting                       = null;
  let asked = false;
  let hadController = !!navigator.serviceWorker.controller;
  const offer = (worker                      ) => {
    waiting = worker;
    updateNote().hidden = false;
  };

  // The first install is not an update: offer only when a version already controls the page.
  if (registration.waiting && navigator.serviceWorker.controller) offer(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
    });
  });
  // Another tab switched versions: this page still runs the old one. Ask, never reload by itself.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) hadController = true;
    else if (asked) location.reload();
    else offer(null);
  });

  document.addEventListener('click', (event) => {
    const target = event.target                  ;
    if (target?.closest('[data-update-reload]')) {
      if (!waiting) return location.reload();
      asked = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } else if (target?.closest('[data-update-later]')) {
      const note = one('[data-update]');
      if (note) note.hidden = true;
    }
  });

  // An installed app can stay open for days: look for a new version when it comes back to the front.
  const check = () => registration.update().catch(() => undefined);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  setInterval(check, RECHECK);
}

/* ---------------------------------------------------------------- install */

function watchInstall(base        , standalone         , float         ) {
  if (standalone) return;
  const key = `kfa-pwa-install-dismissed:${base}`;
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let prompt                            = null;
  let offered = false; // the browser offers installing (or this is an iPhone) and nobody said no
  let ready = false; // the pause before a floating box is over
  let watcher                          = null;

  const dismissed = () => {
    try {
      return Date.now() - Number(localStorage.getItem(key) ?? 0) < DISMISSED_FOR;
    } catch {
      return false;
    }
  };
  const box = (floating         ) =>
    element(
      `<div class="pwa-install-box${floating ? ' pwa-float' : ''}" data-install-box hidden>` +
        `<button type="button" class="pwa-install" data-install>${ARROW}<span class="pwa-install-title">${TEXT.install}</span>` +
        `<span class="pwa-install-note">${TEXT.installNote}</span></button>` +
        `<button type="button" class="pwa-button pwa-dismiss" data-install-dismiss>${TEXT.dismiss}</button>` +
        `<p class="pwa-hint" data-install-hint hidden>${TEXT.hint}</p></div>`,
    );

  /** Puts the install button on the page, now and for every slot or button that appears later (menus). */
  const sync = () => {
    if (!offered || !ready) return;
    for (const slot of all('[data-install-slot]')) {
      if (!slot.querySelector('[data-install-box]')) slot.append(box(false));
    }
    if (float && !one('[data-install]')) document.body.append(box(true));
    all('[data-install], [data-install-box]').forEach((e) => (e.hidden = false));
  };
  const hide = () => {
    offered = false;
    watcher?.disconnect();
    delete document.documentElement.dataset['pwaInstall'];
    all('[data-install], [data-install-box], [data-install-hint]').forEach(
      (e) => (e.hidden = true),
    );
  };
  const offer = () => {
    if (offered || dismissed()) return;
    offered = true;
    document.documentElement.dataset['pwaInstall'] = 'offered';
    watcher = new MutationObserver((records) => {
      if (records.some((r) => r.addedNodes.length)) requestAnimationFrame(sync);
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    // A floating box waits (it never greets a first visit); a button in the page does not.
    const floating = float && !one('[data-install]') && !one('[data-install-slot]');
    setTimeout(
      () => {
        ready = true;
        sync();
      },
      floating ? FLOAT_DELAY : 0,
    );
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    prompt = event                      ;
    offer();
  });
  window.addEventListener('appinstalled', () => {
    prompt = null;
    hide();
  });
  if (ios) window.addEventListener('load', offer, { once: true });

  document.addEventListener('click', (event) => {
    const target = event.target                  ;
    if (target?.closest('[data-install-dismiss]')) {
      try {
        localStorage.setItem(key, String(Date.now()));
      } catch {
        // Storage blocked: the box simply comes back next time.
      }
      hide();
    } else if (target?.closest('[data-install]')) {
      if (prompt) {
        const asking = prompt;
        prompt = null;
        // Hidden either way: if the visitor declines, the browser offers it again later.
        hide();
        void asking.prompt().catch(() => undefined);
      } else if (ios) {
        all('[data-install-hint]').forEach((e) => (e.hidden = false));
      }
    }
  });
}

// A plain HTML site loads this file as a module from its web root and needs no other code.
initPwa({
  base: new URL('./', import.meta.url).pathname,
  enabled: true,
  // <script type="module" src="pwa.js" data-float> asks for the floating install card
  float: !!document.querySelector('script[src$="pwa.js"][data-float]'),
});
