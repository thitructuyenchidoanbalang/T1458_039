/* Regression tests: V1458 must isolate CacheStorage reads and cleanup to its own namespace. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const listeners = {};
const deleted = [];
const matchCalls = [];
let claimed = false;
let activatePromise;
let cacheLookup = new Map();
const self = {
  addEventListener(name, callback) { listeners[name] = callback; },
  clients: { claim: async () => { claimed = true; } },
  skipWaiting: async () => {}
};
const ownCache = {
  add: async () => {},
  put: async (request, response) => { cacheLookup.set(String(request.url || request), response); },
  match: async request => {
    const key = String(request.url || request);
    matchCalls.push(key);
    return cacheLookup.get(key);
  }
};
const caches = {
  keys: async () => [
    'balang-v1458-ui',
    'balang-v1458-gas-oldbuild',
    'other-app-cache-v1',
    'v143-cache',
    'unrelated-offline-data'
  ],
  delete: async name => { deleted.push(name); return true; },
  open: async name => {
    assert.match(name, /^balang-v1458-/);
    return ownCache;
  },
  // A global match would be able to return another app's cached response.
  match: async () => { throw new Error('Global CacheStorage.match must not be used.'); }
};
const context = {
  self,
  caches,
  URL,
  location: { origin: 'https://example.github.io' },
  fetch: async request => {
    if (context.forceOffline) throw new Error('offline');
    return { ok: true, url: request.url, clone() { return this; } };
  },
  forceOffline: false
};
vm.runInNewContext(source, context);

(async () => {
  assert.equal(typeof listeners.activate, 'function');
  listeners.activate({ waitUntil(promise) { activatePromise = promise; } });
  await activatePromise;
  assert.deepEqual(deleted, ['balang-v1458-gas-oldbuild']);
  assert.equal(claimed, true);
  assert.equal(deleted.includes('other-app-cache-v1'), false);
  assert.equal(deleted.includes('v143-cache'), false);

  // Online app-shell response is cached in V1458's own cache only.
  const appShell = { url: 'https://example.github.io/repo/', method: 'GET', mode: 'navigate' };
  let onlinePromise;
  listeners.fetch({ request: appShell, respondWith(promise) { onlinePromise = promise; } });
  await onlinePromise;

  // Offline fallback looks up only V1458's own cache.
  const cachedShell = { marker: 'V1458 cached shell' };
  cacheLookup.set(appShell.url, cachedShell);
  context.forceOffline = true;
  let offlinePromise;
  listeners.fetch({ request: appShell, respondWith(promise) { offlinePromise = promise; } });
  assert.equal(await offlinePromise, cachedShell);

  // Static asset cache lookup also uses the V1458 cache object, not a global match.
  const asset = { url: 'https://example.github.io/repo/assets/logo.png', method: 'GET', mode: 'no-cors' };
  const cachedAsset = { marker: 'V1458 cached logo' };
  cacheLookup.set(asset.url, cachedAsset);
  let assetPromise;
  listeners.fetch({ request: asset, respondWith(promise) { assetPromise = promise; } });
  assert.equal(await assetPromise, cachedAsset);
  assert.ok(matchCalls.includes(appShell.url));
  assert.ok(matchCalls.includes(asset.url));
  console.log('PASS: service worker cleanup deletes only stale balang-v1458-* caches');
  console.log('PASS: unrelated GitHub Pages applications and V143 caches are preserved');
  console.log('PASS: app-shell and asset cache reads are scoped to V1458 cache only');
})().catch(error => { console.error(error); process.exitCode = 1; });
