/* A partial Sheets write during one-time legacy import must leave the empty target retryable. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_IMPORT.gs'), 'utf8');
const fileId = '0123456789abcdef0123456789abcdef';

function createContext(options = {}) {
  const properties = new Map([['V1458_DATA_KEY', 'old-data-key']]);
  let lastRow = 1, releaseCount = 0;
  const createdFiles = [];
  const sheet = {
    getLastRow() { return lastRow; },
    getRange(row, col, rows, cols) {
      return { clearContent() { if (options.failSheetRollback) throw new Error('simulated clear failure'); lastRow = 1; } };
    }
  };
  const folder = {
    getFilesByName() { return { hasNext() { return false; }, next() { throw new Error('none'); } }; },
    createFile(blob) {
      const file = { name: blob.name, trashed: false, setTrashed(v) { this.trashed = !!v; } };
      createdFiles.push(file); return file;
    }
  };
  const store = {
    meta: { pepper: 'a'.repeat(64), rev: 8 },
    cols: { members: { M1: { rec: { id: 'M1', photo: 'drive:' + fileId }, ver: 1 } } },
    docs: { settings: { v: { title: 'test' } } },
    auth: { A1: { username: 'admin' } }, sessions: { old: { accountId: 'A1' } }
  };
  const ctx = {
    Error, String, Number, Object, Array, JSON, RegExp, isFinite, Date, Math,
    V1458_DB_COLLECTIONS: ['members', 'accounts', 'auditLog'],
    V1458_DB_DOCS: ['settings'],
    V1458_DB_PEPPER_PROPERTY: 'V1458_PEPPER', V1458_DB_DATA_KEY_PROPERTY: 'V1458_DATA_KEY', V1458_DB_SHEET_NAME: 'V1458_STORE', V1458_DRIVE_FILE_AAD_PREFIX: 'V1458_DRIVE|v1|',
    V1458_DB_LOCK_WAIT_MS: 1000, V1458_DB_HEADERS: ['kind','collection','key','chunk_index','chunk_count','ciphertext_chunk','version','updated_at','updated_by'],
    V1458_DB_LOCK_HELD: false, V1458_DB_BASE_RECORDS: {}, S: null, dirty: false,
    PropertiesService: { getScriptProperties() { return {
      getProperty(k) { return properties.has(k) ? properties.get(k) : null; },
      setProperty(k, v) { properties.set(k, String(v)); },
      deleteProperty(k) { properties.delete(k); }
    }; } },
    LockService: { getScriptLock() { return { tryLock() { return true; }, releaseLock() { releaseCount++; } }; } },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet() { return spreadsheet; } },
    Utilities: { newBlob(data, mime, name) { return { data, mimeType: mime, name }; } },
    V1458Crypto: { seal(value, aad) { return 'ENC|' + aad + '|' + value; }, openLegacy(value) { return String(value).replace(/^OLDENC\|/, ''); } },
    v1458DbSpreadsheet_() { return spreadsheet; },
    v1458DbLoad_() { return { meta: { pepper: 'a'.repeat(64), rev: 0 }, cols: {}, docs: {}, auth: {}, sessions: {} }; },
    v1458DriveFilesFolder_() { return folder; },
    colPut(collection, record) { ctx.S.cols[collection] = ctx.S.cols[collection] || {}; ctx.S.cols[collection][record.id] = { rec: record, ver: 1 }; ctx.dirty = true; },
    v1458DbCommit_() { lastRow = 4; throw new Error('simulated partial Sheets write failure'); }
  };
  const spreadsheet = { getSheetByName() { return sheet; }, getId() { return 'spreadsheet-test-id'; } };
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: 'V1458_IMPORT.gs' });
  ctx.v1458ImportReadArchive_ = () => ({
    archive: { getName() { return 'legacy.zip'; } }, store,
    processingStartedAt: options.expiredBudget ? Date.now() - 240000 : Date.now(),
    fileBlobs: { [fileId]: { getDataAsString() { return 'OLDENC|data:image/png;base64,YQ=='; } } },
    summary: { referencedFiles: [fileId], collectionCount: 1, recordCount: 1, documentCount: 1, accountCount: 1, oldSessionCount: 1 }
  });
  return { ctx, sheet, createdFiles, properties, getLastRow: () => lastRow, getReleaseCount: () => releaseCount };
}

const t = createContext();
assert.throws(
  () => t.ctx.v1458NhapDuLieuCuTuZip('zip-id', 'IMPORT_V1458_DATA'),
  error => error.message.includes('simulated partial Sheets write failure')
);
assert.equal(t.getLastRow(), 1, 'partial database rows are cleared while the validated header row is retained');
assert.equal(t.createdFiles.length, 1);
assert.equal(t.createdFiles[0].trashed, true, 'only the new Drive file from this import is removed');
assert.equal(t.properties.has('V1458_PEPPER'), false, 'newly set pepper property is reverted');
assert.equal(t.getReleaseCount(), 1, 'ScriptLock is always released');
assert.equal(t.ctx.S, null, 'the partial in-memory store is discarded');

const failedRollback = createContext({ failSheetRollback: true });
assert.throws(
  () => failedRollback.ctx.v1458NhapDuLieuCuTuZip('zip-id', 'IMPORT_V1458_DATA'),
  error => error.code === 'IMPORT_ROLLBACK_FAILED'
);

assert.match(source, /S\.meta = source\.meta;[\s\S]*S\.cols = source\.cols;[\s\S]*S\.docs = source\.docs;[\s\S]*S\.auth = source\.auth;/,
  'the importer should move the validated object graph instead of cloning the entire store');
assert.match(source, /parsed\.store = null; source = null;/, 'the parser root should be released once S owns the imported objects');
assert.match(source, /var referencedFileBlobs = Object\.create\(null\);[\s\S]*fileBlobs = referencedFileBlobs;/,
  'the importer should drop orphan attachment Blob references and retain only files referenced by the validated store');
assert.match(source, /Date\.now\(\) - parsed\.processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS\) throw v1458ImportErr_\('IMPORT_TIME_BUDGET',[\s\S]*v1458DbCommit_\(\)/,
  'the importer must re-check the soft runtime budget immediately before the Sheets commit');
console.log('PASS: legacy import transfers the validated object graph without a second full JSON clone, drops orphan Drive blobs and checks budget before Sheets commit');

console.log('PASS: failed legacy import clears partial Sheets rows, removes newly-created Drive files and reverts a newly-set pepper');
console.log('PASS: failed rollback is reported explicitly as IMPORT_ROLLBACK_FAILED');


const expiredBudget = createContext({ expiredBudget: true });
assert.throws(
  () => expiredBudget.ctx.v1458NhapDuLieuCuTuZip('zip-id', 'IMPORT_V1458_DATA'),
  error => error.code === 'IMPORT_TIME_BUDGET'
);
assert.equal(expiredBudget.createdFiles.length, 0, 'an exhausted preflight/runtime budget must stop before creating Drive files');
assert.equal(expiredBudget.properties.has('V1458_PEPPER'), false, 'time-budget abort restores a newly-set pepper');
assert.equal(expiredBudget.getReleaseCount(), 1, 'time-budget abort always releases ScriptLock');
console.log('PASS: total migration runtime budget includes ZIP preflight and validation, aborts before file creation and leaves the target retryable');
