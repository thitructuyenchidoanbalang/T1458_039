/* Guards around the public Apps Script HTTP entry; no real Google services are used. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_HTTP_ENTRY.gs'), 'utf8');
let selfTestCalls = 0, dbDiagnosticsCalls = 0, cryptoDiagnosticsCalls = 0, propertiesUnavailable = false, readSnapshotCalls = 0, replayLockAcquire = 0, replayLockRelease = 0, replayLockAvailable = true;
const scriptProperties = new Map();
const routedOptions = [];
const context = {
  JSON, String, Object, Array, Error, console: { error() {}, warn() {} }, Utilities: { newBlob(value) { return { getBytes() { return Array.from(Buffer.from(String(value), 'utf8')); } }; } },
  PUBLIC: {},
  hmac(message, key) { return crypto.createHmac('sha256', String(key)).update(String(message)).digest('hex'); },
  sha(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); },
  same(a, b) { return String(a) === String(b); },
  fail(code, message) { const error = new Error(message); error.code = code; throw error; },
  PropertiesService: { getScriptProperties() { if (propertiesUnavailable) throw new Error('script properties offline'); return { getProperty(key) { return scriptProperties.has(key) ? scriptProperties.get(key) : null; }, setProperty(key, value) { scriptProperties.set(key, String(value)); return this; }, deleteProperty(key) { scriptProperties.delete(key); return this; }, getProperties() { return Object.fromEntries(scriptProperties); } }; } },
  LockService: { getScriptLock() { return { tryLock() { replayLockAcquire++; return replayLockAvailable; }, releaseLock() { replayLockRelease++; } }; } },
  v1458DbWithTransaction(fn) { return fn(); },
  v1458DbWithReadSnapshot(fn) { readSnapshotCalls++; return fn(); },
  v1458Route_(request, options) { routedOptions.push(options || {}); return { action: request.action }; },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput(text) { return { text, setMimeType(type) { this.mime = type; return this; } }; }
  },
  v1458DbDiagnostics() { dbDiagnosticsCalls++; return { productionReady: false }; },
  v1458CryptoDiagnostics() { cryptoDiagnosticsCalls++; return { ready: false }; },
  v1458DbSelfTest() { selfTestCalls++; return { ok: true }; }
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'V1458_HTTP_ENTRY.gs' });

const testResponse = context.doPost({ postData: { contents: JSON.stringify({ action: 'databaseSelfTest' }) } });
assert.equal(JSON.parse(testResponse.text).code, 'EDITOR_ONLY');
assert.equal(selfTestCalls, 0, 'HTTP must never expose the write-enabled database self-test');

for (const action of ['databaseHealth', 'cryptoDiagnostics']) {
  for (const invoke of [
    () => context.doPost({ postData: { contents: JSON.stringify({ action }) } }),
    () => context.doGet({ parameter: { action } })
  ]) {
    const response = JSON.parse(invoke().text);
    assert.equal(response.ok, false);
    assert.equal(response.code, 'EDITOR_ONLY');
  }
}
assert.equal(dbDiagnosticsCalls, 0, 'Database diagnostics must not be public');
assert.equal(cryptoDiagnosticsCalls, 0, 'Crypto diagnostics must not be public');

const deployProbe = JSON.parse(context.doGet({ parameter: { action: 'deployReadiness' } }).text);
assert.equal(deployProbe.ok, true, 'deployment readiness must be a non-mutating public probe');
assert.equal(deployProbe.data.ready, false, 'missing Google setup must fail readiness closed');
assert.deepEqual(Object.keys(deployProbe.data.checks).sort(), ['bundleAvailable','cryptoSelfTest','dataKeyReady','pepperReady','storeSheetReady'].sort());
assert.equal(JSON.stringify(deployProbe.data).includes('spreadsheetId'), false, 'readiness probe must not expose spreadsheet identifiers');
assert.equal(JSON.stringify(deployProbe.data).includes('key'), false, 'readiness probe must not expose keys or secret names');

for (const contents of ['null', '[]', '"not-an-object"', '123']) {
  const response = context.doPost({ postData: { contents } });
  const payload = JSON.parse(response.text);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'BAD_REQUEST');
}

const malformed = context.doPost({ postData: { contents: '{' } });
assert.equal(JSON.parse(malformed.text).code, 'BAD_JSON');
console.log('PASS: HTTP endpoint does not expose write-enabled database self-test');
console.log('PASS: database and crypto diagnostics are editor-only');
console.log('PASS: non-object and malformed JSON bodies are rejected');

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}
function signedRequest(action, token, nonce, stamp, extra = {}) {
  const payload = Object.assign({ action, token }, extra);
  const bodyHash = crypto.createHash('sha256').update(canonical(payload)).digest('hex');
  const message = 'V1458_HTTP_V1|' + action + '|' + stamp + '|' + nonce + '|' + bodyHash;
  return Object.assign({}, payload, { _ts: String(stamp), _nonce: nonce, _proof: crypto.createHmac('sha256', token).update(message).digest('hex') });
}
const token = 'a'.repeat(64), nonce = 'b'.repeat(32), stamp = Date.now();
const valid = context.doPost({ postData: { contents: JSON.stringify(signedRequest('privateTest', token, nonce, stamp)) } });
assert.equal(JSON.parse(valid.text).ok, true, 'valid HMAC proof should allow a private API call');
assert.equal(routedOptions.at(-1).readOnly, false, 'unknown actions must remain on the locked transactional path');
assert.equal(replayLockAcquire, 0, 'mutating calls must reuse their already-held transaction lock instead of nesting ScriptLock');
const readonlyRequest = signedRequest('snapshot', token, 'f'.repeat(32), Date.now());
const readonlyResponse = context.doPost({ postData: { contents: JSON.stringify(readonlyRequest) } });
assert.equal(JSON.parse(readonlyResponse.text).ok, true);
assert.equal(readSnapshotCalls, 1, 'only the explicit read-only allow-list may use the read snapshot path');
assert.equal(replayLockAcquire, 1, 'read-only calls use only a short lock around the nonce replay check');
assert.equal(replayLockRelease, 1, 'the short nonce lock must be released after durable Script Properties access');
assert.equal(routedOptions.at(-1).readOnly, true, 'read-only allow-list actions must tell authCtx not to mutate expired-session state');
const replay = context.doPost({ postData: { contents: JSON.stringify(signedRequest('privateTest', token, nonce, stamp)) } });
assert.equal(JSON.parse(replay.text).code, 'REQUEST_REPLAY', 'the same nonce must not be accepted twice');
const noncePrefix = 'V1458_HTTP_NONCE_V1_' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 24) + '_';
scriptProperties.set('V1458_HTTP_REPLAY_CLEANUP_AT', String(Date.now() - 120000));
scriptProperties.set(noncePrefix + '1'.repeat(32), String(Date.now() - 10 * 60 * 1000));
const afterCleanup = context.doPost({ postData: { contents: JSON.stringify(signedRequest('snapshot', token, '8'.repeat(32), Date.now())) } });
assert.equal(JSON.parse(afterCleanup.text).ok, true);
assert.equal(scriptProperties.has(noncePrefix + '1'.repeat(32)), false, 'expired durable nonce markers are removed by bounded cleanup');
for (let i = 0; i < 128; i++) scriptProperties.set(noncePrefix + i.toString(16).padStart(32, '0'), String(Date.now()));
scriptProperties.set('V1458_HTTP_REPLAY_CLEANUP_AT', String(Date.now()));
const limited = context.doPost({ postData: { contents: JSON.stringify(signedRequest('snapshot', token, '7'.repeat(32), Date.now())) } });
assert.equal(JSON.parse(limited.text).code, 'REQUEST_RATE_LIMITED', 'a token cannot grow the durable replay ledger without bound');
for (const key of [...scriptProperties.keys()]) if (key.indexOf(noncePrefix) === 0) scriptProperties.delete(key);
const expired = context.doPost({ postData: { contents: JSON.stringify(signedRequest('privateTest', token, 'c'.repeat(32), stamp - 4 * 60 * 1000)) } });
assert.equal(JSON.parse(expired.text).code, 'REQUEST_EXPIRED');
const tampered = signedRequest('privateTest', token, 'd'.repeat(32), Date.now(), { record: { amount: 10 } }); tampered.record.amount = 11;
const invalid = context.doPost({ postData: { contents: JSON.stringify(tampered) } });
assert.equal(JSON.parse(invalid.text).code, 'REQUEST_PROOF_INVALID', 'the proof must cover the exact action payload, not only the action name');
propertiesUnavailable = true;
const noReplayStore = context.doPost({ postData: { contents: JSON.stringify(signedRequest('privateTest', token, 'e'.repeat(32), Date.now())) } });
assert.equal(JSON.parse(noReplayStore.text).code, 'SECURITY_CONTROL_UNAVAILABLE', 'private API must fail closed when durable replay storage is unavailable');
propertiesUnavailable = false;
replayLockAvailable = false;
const lockUnavailable = context.doPost({ postData: { contents: JSON.stringify(signedRequest('snapshot', token, '9'.repeat(32), Date.now())) } });
assert.equal(JSON.parse(lockUnavailable.text).code, 'SECURITY_CONTROL_UNAVAILABLE', 'read-only replay checks must fail closed when the short ScriptLock cannot be acquired');
assert.equal(replayLockAcquire, 4);
replayLockAvailable = true;
const tooLarge = context.doPost({ contentLength: 15 * 1024 * 1024 + 1, postData: { contents: '{}' } });
assert.equal(JSON.parse(tooLarge.text).code, 'TOO_BIG');
console.log('PASS: authenticated requests require a valid, fresh HMAC proof and reject replay using durable Script Properties (not evictable CacheService)');
console.log('PASS: explicit read-only HTTP allow-list uses guarded snapshots and a short replay lock; mutating/unknown actions reuse the transaction lock');
console.log('PASS: oversized bodies are rejected before JSON parsing');
