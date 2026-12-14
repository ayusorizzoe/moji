/* ==========================================================================
   moji: offline support (0.0.6)

   a service worker with one job: keep moji's own files on the device so it
   opens without a connection once it has been opened online. it never
   touches projects (indexeddb), preferences (localstorage), artwork or
   exports, never caches anything but the files listed below, and sends
   nothing anywhere: no push, no sync, no analytics.

   versions: every release has its own cache, named after CACHE_VERSION.
   CACHE_VERSION is moji's release version (as in CHANGELOG.md and
   APP_VERSION in js/main.js); change it whenever any file below changes
   (that change is what tells browsers there is an update). the new version downloads in the
   background into its own cache and waits: the moji that is open keeps
   running on the old files, all from one version, and the new one is used
   the next time moji starts (every moji tab or the home screen app closed).
   nothing reloads by itself, so unsaved work is never at risk. once the new
   version takes over, only older moji caches are removed.

   paths are relative to this file, so moji works at a domain's root or in a
   subfolder (for example github pages).
   ========================================================================== */

const CACHE_VERSION = '0.0.10';
const CACHE_PREFIX = 'moji-shell-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

// everything moji needs to run, and nothing else
const SHELL = [
  './',
  'index.html',
  'manifest.json',
  'css/styles.css',
  'js/emoji-data.js',
  'js/emoji-creative.js',
  'js/history.js',
  'js/library.js',
  'js/mp4.js',
  'js/gif.js',
  'js/gif-worker.js',
  'js/main.js',
  'assets/fonts/AtkinsonHyperlegible-Regular.ttf',
  'assets/fonts/AtkinsonHyperlegible-Bold.ttf',
  'assets/icons/icon.svg',
  'assets/icons/icon-32.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-maskable-512.png',
  'assets/icons/apple-touch-icon.png',
];

const scopeUrl = new URL('./', self.location.href);
const shellUrls = new Set(SHELL.map((path) => new URL(path, scopeUrl).href));

// download every file fresh (not from the http cache). if any one fails, the
// half-filled cache is removed and installation fails: moji keeps working as
// before (online, or on the previous version) and tries again next time
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL.map((path) => new Request(new URL(path, scopeUrl), { cache: 'reload' }))))
      .catch((error) => caches.delete(CACHE_NAME).then(() => { throw error; }))
  );
});

// only caches that belong to moji and are not this version are removed
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// moji's own files come from this version's cache (the network only if one
// is missing). every other request (other sites, other files, anything but
// GET) is left to the browser, untouched and uncached
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scopeUrl.origin || !url.href.startsWith(scopeUrl.href)) return;

  let key = null;
  if (request.mode === 'navigate') {
    // opening moji (with or without ?query or #hash) is the app shell
    const path = url.pathname;
    if (path === scopeUrl.pathname || path === scopeUrl.pathname + 'index.html') key = new URL('index.html', scopeUrl).href;
  } else {
    url.hash = '';
    if (shellUrls.has(url.href)) key = url.href;
  }
  if (!key) return;

  event.respondWith(
    caches.open(CACHE_NAME)
      .then((cache) => cache.match(key))
      .then((cached) => cached || fetch(request))
  );
});
