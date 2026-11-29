'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { previousCacheName, expectedCacheName, expectedCacheDeclaration } = require('./fixtures/current-release-cache.js');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('release worker precaches fresh files before removing the previous app cache', async () => {
  const previous = previousCacheName;
  const videoCache = 'moyzal-movekit-v1';
  const existing = new Set([previous, videoCache]);
  const handlers = {};
  const precached = [];
  const timeline = [];
  const context = vm.createContext({
    Request: class { constructor(url, options) { this.url = url; this.cache = options.cache; } },
    caches: {
      async open(key) {
        existing.add(key);
        return { async keys() { return []; }, async addAll(requests) { precached.push(...requests); timeline.push('precache'); } };
      },
      async keys() { return [...existing]; },
      async delete(key) { timeline.push('delete'); return existing.delete(key); },
    },
    self: {
      registration: { scope: 'https://stand.invalid/gym-app/' },
      addEventListener(type, handler) { handlers[type] = handler; },
      skipWaiting() {},
      clients: { async claim() { timeline.push('claim'); } },
    },
  });
  context.importScripts = file => {
    assert.equal(file, './cache-ver.js');
    vm.runInContext(read('cache-ver.js'), context);
  };
  assert.match(read('cache-ver.js'), expectedCacheDeclaration);
  vm.runInContext(read('sw.js'), context);
  function dispatch(type) {
    let result;
    handlers[type]({ waitUntil(promise) { result = promise; } });
    assert.ok(result && typeof result.then === 'function');
    return result;
  }

  await dispatch('install');
  assert.deepEqual(existing, new Set([previous, videoCache, expectedCacheName]));
  assert.equal(new Set(precached.map(request=>request.url)).size, precached.length);
  for (const file of ['index.html', 'cache-ver.js', 'app.js', 'exscreen.js', 'features.js', 'autow.js', 'i18n/dict3.js', 'sync.js', 'style.css', 'movekit.js', 'data/blocks/shelf/fit_nov_2_b_nobar_b32_s2.json']) {
    assert.ok(precached.some(request => request.url === file && request.cache === 'reload'), file);
  }
  await dispatch('activate');
  assert.deepEqual(existing, new Set([videoCache, expectedCacheName]));
  assert.deepEqual(timeline, ['precache', 'delete', 'claim']);
});
