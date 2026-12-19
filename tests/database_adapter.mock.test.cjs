/* Local contract tests for the Apps Script database adapter.
 * Uses Node's built-in crypto only as a TEST IMPLEMENTATION of V1458Crypto.
 * This is not shipped as a production Apps Script crypto implementation.
 */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function makeRuntime() {
  const scriptProps = new Map([
    ['V1458_PEPPER', 'test-only-pepper-never-use-in-production'],
    ['V1458_DATA_KEY', 'test-only-key-present']
  ]);
  class Range {
    constructor(sheet, row, col, rows, cols) { Object.assign(this, { sheet, row, col, rows, cols }); }
    setNumberFormat() { return this; }
    getValues() {
      this.sheet.getValuesCalls++;
      const out = [];
      for (let r = 0; r < this.rows; r++) {
        const line = [];
        for (let c = 0; c < this.cols; c++) line.push((this.sheet.data[this.row - 1 + r] || [])[this.col - 1 + c] ?? '');
        out.push(line);
      }
      return out;
    }
    setValues(values) {
      for (let r = 0; r < this.rows; r++) {
        const targetRow = this.row - 1 + r;
        while (this.sheet.data.length <= targetRow) this.sheet.data.push([]);
        for (let c = 0; c < this.cols; c++) this.sheet.data[targetRow][this.col - 1 + c] = values[r][c];
      }
      return this;
    }
  }
  class Sheet {
    constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; this.getValuesCalls = 0; }
    getLastRow() {
      for (let r = this.data.length - 1; r >= 0; r--) if ((this.data[r] || []).some(v => v !== '' && v != null)) return r + 1;
      return 0;
    }
    getLastColumn() { return Math.max(0, ...this.data.map(r => r.length)); }
    getMaxRows() { return this.maxRows; }
    insertRowsAfter(after, amount) { this.maxRows += amount; }
    getRange(row, col, rows, cols) { return new Range(this, row, col, rows, cols); }
    setFrozenRows() {}
  }
  class Spreadsheet {
    constructor() { this.id = 'test-spreadsheet-id'; this.sheets = new Map(); }
    getId() { return this.id; }
    getSheetByName(name) { return this.sheets.get(name) || null; }
    insertSheet(name) { const s = new Sheet(name); this.sheets.set(name, s); return s; }
  }
  const ss = new Spreadsheet();
  const cacheEntries = new Map();
  let scriptLockAcquires = 0;
  const scriptCache = {
    get(key) { return cacheEntries.has(key) ? cacheEntries.get(key) : null; },
    getAll(keys) { const out = {}; keys.forEach(key => { if (cacheEntries.has(key)) out[key] = cacheEntries.get(key); }); return out; },
    put(key, value) { cacheEntries.set(key, String(value)); },
    putAll(values) { Object.keys(values).forEach(key => cacheEntries.set(key, String(values[key]))); },
    remove(key) { cacheEntries.delete(key); }
  };
  const legacyTab = ss.insertSheet('V143_EXISTING_SHEET');
  legacyTab.getRange(1, 1, 2, 2).setValues([['keep', 'this'], ['existing', 'data']]);
  const context = {
    console,
    Date,
    JSON,
    Object,
    Array,
    Number,
    String,
    Math,
    isFinite,
    Error,
    PropertiesService: {
      getScriptProperties() { return {
        getProperty(k) { return scriptProps.has(k) ? scriptProps.get(k) : null; },
        setProperty(k, v) { scriptProps.set(k, String(v)); return this; },
        deleteProperty(k) { scriptProps.delete(k); return this; }
      }; }
    },
    SpreadsheetApp: {
      getActiveSpreadsheet() { return ss; },
      openById(id) { assert.equal(id, ss.id); return ss; },
      flush() {}
    },
    LockService: {
      getScriptLock() { scriptLockAcquires++; return { tryLock() { return true; }, releaseLock() {} }; }
    },
    CacheService: { getScriptCache() { return scriptCache; } },
    Utilities: { getUuid() { return crypto.randomUUID(); } },
    V1458Crypto: {
      seal(plaintext, aad) {
        const key = crypto.createHash('sha256').update('test-only-v1458-key').digest();
        const nonce = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(Buffer.from(aad));
        const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        return 'TEST-AES256GCM-V1:' + Buffer.concat([nonce, tag, encrypted]).toString('base64');
      },
      open(envelope, aad) {
        const key = crypto.createHash('sha256').update('test-only-v1458-key').digest();
        const raw = Buffer.from(String(envelope).replace(/^TEST-AES256GCM-V1:/, ''), 'base64');
        const nonce = raw.subarray(0, 12), tag = raw.subarray(12, 28), encrypted = raw.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
        decipher.setAAD(Buffer.from(aad)); decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      },
      diagnostics() { return { ready: false, bundleAvailable: false, keyConfigured: true, keyValid: false, keyErrorCode: 'CRYPTO_BUNDLE_REQUIRED' }; }
    }
  };
  vm.createContext(context);
  const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_DATABASE.gs'), 'utf8');
  vm.runInContext(source, context, { filename: 'V1458_DATABASE.gs' });
  return { context, ss, cacheEntries, scriptProps, getScriptLockAcquires: () => scriptLockAcquires };
}

(function run() {
  const { context, ss, cacheEntries, scriptProps, getScriptLockAcquires } = makeRuntime();
  const setup = context.v1458CaiDatDatabase();
  assert.equal(setup.ok, true);
  assert.equal(setup.logicalCollections, 71);
  assert.equal(setup.documents, 9);
  assert.equal(setup.cryptoReady, false, 'a seal/open mock without a verified bundle must not be marked ready');
  assert.deepEqual(ss.getSheetByName('V143_EXISTING_SHEET').data, [['keep', 'this'], ['existing', 'data']]);
  const blockedDiagnostics = context.v1458DbDiagnostics();
  assert.equal(blockedDiagnostics.cryptoModuleReady, false);
  assert.equal(blockedDiagnostics.productionReady, false);
  assert.equal(blockedDiagnostics.cryptoBundleAvailable, false);
  assert.throws(() => context.v1458DbWithTransaction(() => context.colPut('members', { id: 'blocked-write', name: 'must not save' }, 'test')), e => e && e.code === 'CRYPTO_BUNDLE_REQUIRED');
  context.V1458Crypto.diagnostics = () => ({ ready: true, bundleAvailable: true, keyConfigured: true, keyValid: true, keyErrorCode: null });
  assert.equal(context.v1458DbDiagnostics().productionReady, true, 'only a ready crypto diagnostic can enable storage readiness in this mock');

  context.v1458DbWithTransaction(() => {
    assert.equal(context.colPut('members', { id: 'm-1', name: 'Nguyen Van A' }, 'tester'), 1);
    assert.equal(context.colPut('accounts', { id: 'a-1', role: 'Bí thư' }, 'tester'), 1);
    context.docPut('settings', { brandName: 'Ba Lang' }, 'tester');
    context.S.meta.labelsMigrated = true;
    context.S.meta.notificationsMigrated = true;
    context.S.meta.activitySessionsMigrated = true;
    context.S.meta.certificateTokensMigrated = true;
    context.S.auth['a-1'] = { username: 'admin', verifier: 'dummy-verifier' };
    context.S.sessions['hash-1'] = { accountId: 'a-1', exp: 123456789 };
    context.persistSoon();
  });

  context.v1458DbWithTransaction(() => {
    assert.equal(context.colGet('members', 'm-1').rec.name, 'Nguyen Van A');
    assert.equal(context.colGet('members', 'm-1').ver, 1);
    assert.equal(context.colGet('accounts', 'a-1').rec.role, 'Bí thư');
    assert.equal(context.docGet('settings').brandName, 'Ba Lang');
    assert.equal(context.S.auth['a-1'].username, 'admin');
    assert.equal(context.S.sessions['hash-1'].accountId, 'a-1');
    assert.equal(context.S.meta.pepper, 'test-only-pepper-never-use-in-production');
    assert.equal(context.colGet('members', 'constructor'), null, 'inherited constructor must never be returned as a record');
    assert.equal(context.colGet('members', 'toString'), null, 'inherited toString must never be returned as a record');
    assert.equal(context.colGet('members', '__proto__'), null, 'prototype key must never be returned as a record');
  });

  // The cache is encrypted, complete-only, and an optional read accelerator.
  const storeSheet = ss.getSheetByName('V1458_STORE');
  const sheetReadsBeforeCacheHit = storeSheet.getValuesCalls;
  assert.ok([...cacheEntries.keys()].some(key => key.includes('_manifest')), 'a cache manifest should be published after a successful commit');
  context.v1458DbWithTransaction(() => {
    assert.equal(context.colGet('members', 'm-1').rec.name, 'Nguyen Van A');
    assert.equal(context.S.auth['a-1'].username, 'admin');
  });
  assert.equal(storeSheet.getValuesCalls, sheetReadsBeforeCacheHit, 'valid cache hit must avoid re-reading all rows from Sheets');
  const lockCallsBeforeReadSnapshot = getScriptLockAcquires();
  const readonlyValue = context.v1458DbWithReadSnapshot(() => context.colGet('members', 'm-1').rec.name);
  assert.equal(readonlyValue, 'Nguyen Van A');
  assert.equal(getScriptLockAcquires(), lockCallsBeforeReadSnapshot, 'allow-listed read snapshots must not take the global ScriptLock');
  const currentRevision = scriptProps.get('V1458_DB_CACHE_REVISION');
  // A corrupted/deleted revision must not reset to a reusable low key such as "1",
  // otherwise a still-live old cache entry could be mistaken for the current store.
  cacheEntries.set('V1458_DB_SNAPSHOT_1_manifest', JSON.stringify({ format: 'stale', revision: '1', chunks: 1, length: 1 }));
  scriptProps.set('V1458_DB_CACHE_REVISION', 'corrupted');
  const recoveredRevision = context.v1458DbCacheRevision_();
  assert.match(recoveredRevision, /^[1-9][0-9]{12}$/);
  assert.notEqual(recoveredRevision, '1');
  assert.notEqual(recoveredRevision, currentRevision);
  scriptProps.set('V1458_DB_CACHE_REVISION', currentRevision);
  console.log('PASS: damaged cache revision rotates to a fresh namespace instead of risking reuse of stale revision-1 cache');
  scriptProps.set('V1458_DB_WRITE_IN_PROGRESS', String(Date.now()));
  assert.throws(() => context.v1458DbWithReadSnapshot(() => 'must not return'), e => e && e.code === 'DATABASE_BUSY');
  scriptProps.delete('V1458_DB_WRITE_IN_PROGRESS');
  assert.throws(() => context.v1458DbWithReadSnapshot(() => {
    scriptProps.set('V1458_DB_CACHE_REVISION', String(Number(currentRevision) + 1));
    return 'stale snapshot must not escape';
  }), e => e && e.code === 'DATABASE_BUSY', 'a revision change during a read must abort rather than return a stale result');
  scriptProps.set('V1458_DB_CACHE_REVISION', currentRevision);
  // A failed snapshot load must still clear invocation-local globals.
  const originalLoad = context.load;
  context.S = { partial: true }; context.dirty = true; context.V1458_DB_BASE_RECORDS = { partial: true };
  context.load = function () { context.S = { partial: true }; throw new Error('intentional snapshot load failure'); };
  assert.throws(() => context.v1458DbWithReadSnapshot(() => 'must not run'), /intentional snapshot load failure/);
  assert.equal(context.S, null, 'a failed read load must clear the partially loaded in-memory store');
  assert.equal(context.dirty, false, 'a failed read load must clear the dirty flag');
  assert.equal(Object.keys(context.V1458_DB_BASE_RECORDS).length, 0, 'a failed read load must clear cached row metadata');
  context.load = originalLoad;
  console.log('PASS: failed read-snapshot loads clear partial in-memory state in finally');
  console.log('PASS: allow-listed read-only snapshots bypass the global ScriptLock and reject active/concurrent commits');
  // CacheService is evictable; a missing chunk must safely fall back to the authoritative Sheet.
  const manifestKey = [...cacheEntries.keys()].filter(key => key.endsWith('_manifest')).at(-1);
  const manifest = JSON.parse(cacheEntries.get(manifestKey));
  const revisionPrefix = manifestKey.slice(0, -'manifest'.length);
  cacheEntries.delete(revisionPrefix + String(manifest.chunks - 1));
  const sheetReadsBeforeEvictionFallback = storeSheet.getValuesCalls;
  context.v1458DbWithTransaction(() => { assert.equal(context.colGet('members', 'm-1').rec.name, 'Nguyen Van A'); });
  assert.ok(storeSheet.getValuesCalls > sheetReadsBeforeEvictionFallback, 'missing cache chunk must fall back to Sheets');
  const cachedPayloads = [...cacheEntries.values()].join('');
  assert.ok(!cachedPayloads.includes('Nguyen Van A'), 'cache must not contain plaintext store records');
  assert.ok(cachedPayloads.includes('TEST-AES256GCM-V1:'), 'cache must hold only encrypted snapshot chunks');

  // Mutations made before an error are still committed, matching Node's persistSoon() behavior
  // for authentication failure counters/session revocations.
  assert.throws(() => context.v1458DbWithTransaction(() => {
    context.colPut('members', { id: 'm-err', name: 'Persist before thrown error' }, 'tester');
    throw new Error('intentional test error');
  }), /intentional test error/);
  context.v1458DbWithTransaction(() => {
    assert.equal(context.colGet('members', 'm-err').rec.name, 'Persist before thrown error');
    context.colDel('members', 'm-err');
  });

  context.v1458DbWithTransaction(() => {
    assert.equal(context.colPut('members', { id: 'm-1', name: 'Nguyen Van A Updated' }, 'tester'), 2);
    assert.equal(context.colGet('members', 'm-1').ver, 2);
  });

  const sheetReadsBeforeInvalidatedCache = storeSheet.getValuesCalls;
  context.v1458DbWithTransaction(() => {
    assert.equal(context.colGet('members', 'm-1').rec.name, 'Nguyen Van A Updated');
  });
  assert.equal(storeSheet.getValuesCalls, sheetReadsBeforeInvalidatedCache, 'successful commit must republish a snapshot at the new revision');

  context.v1458DbWithTransaction(() => {
    assert.equal(context.colDel('members', 'm-1'), true);
    assert.equal(context.colGet('members', 'm-1'), null);
  });

  // Multi-chunk records must reject mixed metadata across chunks.
  context.v1458DbWithTransaction(() => {
    context.colPut('members', { id: 'm-chunk', payload: 'X'.repeat(50000) }, 'tester');
  });
  const chunkSheet = ss.getSheetByName('V1458_STORE');
  const chunkRows = [];
  for (let i = 1; i < chunkSheet.data.length; i++) {
    if (chunkSheet.data[i][0] === 'COL' && chunkSheet.data[i][1] === 'members' && chunkSheet.data[i][2] === 'm-chunk') chunkRows.push(i);
  }
  assert.equal(chunkRows.length, 2, 'large encrypted records must be split into two chunks');
  const savedUpdatedAt = chunkSheet.data[chunkRows[1]][7];
  cacheEntries.clear(); // Manual Sheet mutation is intentionally outside the supported write path.
  chunkSheet.data[chunkRows[1]][7] = String(savedUpdatedAt) + '-tampered';
  assert.throws(() => context.v1458DbWithTransaction(() => context.colGet('members', 'm-chunk')), /metadata không đồng nhất/);
  chunkSheet.data[chunkRows[1]][7] = savedUpdatedAt;
  context.v1458DbWithTransaction(() => { context.colDel('members', 'm-chunk'); });

  // Ensure stored payloads are ciphertext, never the plaintext member/account values.
  const store = ss.getSheetByName('V1458_STORE');
  const dumped = JSON.stringify(store.data);
  assert.ok(!dumped.includes('Nguyen Van A Updated'));
  assert.ok(!dumped.includes('dummy-verifier'));
  assert.ok(dumped.includes('TEST-AES256GCM-V1:'));

  // Wrong AAD must fail authentication (protects against moving ciphertext between keys/collections).
  const original = store.data[1][5];
  cacheEntries.clear(); // Force a Sheet read so the tamper test inspects the authoritative ciphertext.
  store.data[1][5] = original.slice(0, -4) + 'AAAA';
  assert.throws(() => context.v1458DbWithTransaction(() => context.colList('members')), /Unsupported state|authenticate|bad decrypt|unable to authenticate/i);

  console.log('PASS: setup creates schema without deleting existing sheets');
  console.log('PASS: database refuses seal/open mocks unless crypto diagnostics confirm a real ready bundle and valid key');
  console.log('PASS: changes before a thrown business error are committed when marked dirty');
  console.log('PASS: round-trip preserves cols/docs/auth/sessions/meta');
  console.log('PASS: CRUD and version increments');
  console.log('PASS: payloads encrypted in the mock adapter');
  console.log('PASS: encrypted CacheService snapshot skips full Sheets read on cache hit');
  console.log('PASS: missing/evicted cache chunks fall back to the authoritative Sheets snapshot');
  console.log('PASS: successful commit advances cache revision and republishes a consistent snapshot');
  console.log('PASS: mixed metadata across ciphertext chunks is rejected');
  console.log('PASS: tampered ciphertext is rejected');
  console.log('NOTE: crypto in this test is Node AES-256-GCM mock only; not included as GAS crypto module.');
})();
