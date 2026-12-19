'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

// Import validator must reject prototype-sensitive IDs in every top-level map and collection.
const importContext = {
  Error, String, Number, Object, Array, JSON, RegExp, isFinite, Date, Math,
  V1458_DB_COLLECTIONS: ['members', 'accounts'], V1458_DB_DOCS: ['settings']
};
vm.createContext(importContext);
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_IMPORT.gs'), 'utf8'), importContext);
const validStore = () => ({
  meta: { pepper: 'a'.repeat(64), rev: 1 },
  cols: { members: { M001: { rec: { id: 'M001' }, ver: 1 } } },
  docs: { settings: { v: {} } }, auth: { A001: { username: 'a' } }, sessions: { H001: { accountId: 'A001' } }
});
for (const mapName of ['meta', 'cols', 'docs', 'auth', 'sessions']) {
  const value = validStore();
  Object.defineProperty(value[mapName], '__proto__', { value: mapName === 'meta' ? 'polluted' : {}, enumerable: true, configurable: true });
  assert.throws(() => importContext.v1458ImportValidateStore_(value, {}), e => e && e.code === 'IMPORT_UNSAFE_MAP_KEY', mapName + ' __proto__ should be rejected');
}
for (const badId of ['constructor', 'prototype']) {
  const value = validStore();
  Object.defineProperty(value.cols.members, badId, { value: { rec: { id: badId }, ver: 1 }, enumerable: true });
  assert.throws(() => importContext.v1458ImportValidateStore_(value, {}), e => e && e.code === 'IMPORT_UNSAFE_MAP_KEY', 'unsafe collection id ' + badId + ' should be rejected');
}

// colGet must not expose inherited Object.prototype members as records.
const dbSource = fs.readFileSync(path.join(root, 'google/V1458_DATABASE.gs'), 'utf8');
const colGetBlock = dbSource.slice(dbSource.indexOf('function colGet(c, id)'), dbSource.indexOf('function colList(c)'));
assert.match(colGetBlock, /hasOwnProperty\.call\(bucket, key\)/);
assert.match(dbSource, /function v1458DbNormalizeStoreMaps_\(store\)/);
assert.match(dbSource, /Object\.create\(null\)/);

// defang and offload must create null-prototype objects and safely preserve own __proto__ data keys.
const business = fs.readFileSync(path.join(root, 'google/V1458_BUSINESS.gs'), 'utf8');
const defangBlock = business.slice(business.indexOf('function defang(v, d)'), business.indexOf('function selfPatchReason'));
assert.match(defangBlock, /Object\.create\(null\)/);
const defangContext = { Object, Array, String };
vm.createContext(defangContext);
vm.runInContext(defangBlock, defangContext);
const hostileJson = JSON.parse('{\"__proto__\":{\"polluted\":true},\"constructor\":{\"prototype\":{\"polluted\":true}}}');
const safeDefanged = defangContext.defang(hostileJson);
assert.equal(Object.getPrototypeOf(safeDefanged), null, 'defang output dictionary must have no prototype');
assert.equal(Object.hasOwn(safeDefanged, '__proto__'), true, 'hostile-looking user property is retained as inert own data');
assert.equal(({}).polluted, undefined, 'prototype pollution must not affect ordinary objects');
const drive = fs.readFileSync(path.join(root, 'google/V1458_DRIVE.gs'), 'utf8');
assert.match(drive, /function offload\(value, depth, createdFiles\)/);
assert.match(drive, /function v1458DriveCleanupCreatedFiles_\(createdFiles\)/);
assert.match(drive, /var out = Object\.create\(null\)/);

// QR check-in must enforce the narrower legacy permission and milliseconds conversion.
const memberQrStart = business.indexOf('const memberQrSig');
const memberQrEnd = business.indexOf('function apiCertPublic', memberQrStart);
const memberQrBlock = business.slice(memberQrStart, memberQrEnd);
assert.match(memberQrBlock, /new Date\(exp \* 1000\)\.toISOString\(\)/);
assert.match(memberQrBlock, /ctx\.role !== 'Bí thư' && grantMode\(ctx, 'attendance_edit'\) !== 'edit'/);
assert.doesNotMatch(memberQrBlock, /canManageSessionAttendance\(ctx\)/);

// apiSync must defer Drive offload until after validation and report partial outcomes.
const sync = business.slice(business.indexOf('function apiSync(r, ctx)'), business.indexOf('/* ---- điểm danh QR theo buổi ---- */'));
assert.ok(sync.indexOf("if (c === 'mapPoints')") < sync.indexOf('rec = offload(rec, 0, operationFiles)'), 'all record validation must precede Drive side effects');
assert.match(sync, /operationCommitted = true; operationApplied = true;/);
assert.match(sync, /out\.warnings\.push/);
assert.match(sync, /v1458DriveCleanupCreatedFiles_\(operationFiles\)/);
assert.match(sync, /out\.rejected\.push\(\{ col: operationCol, id: operationId, reason:/);

console.log('PASS: prototype-sensitive import maps and IDs are rejected');
console.log('PASS: colGet uses own-property lookup and store maps are normalized to null prototypes');
console.log('PASS: defang/offload preserve dangerous property names without prototype mutation');
console.log('PASS: personal QR expiry and check-in permissions match the legacy policy');
console.log('PASS: apiSync defers Drive effects, rolls back uncommitted attachments, and reports partial outcomes');
