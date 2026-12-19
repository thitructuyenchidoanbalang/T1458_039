'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_DRIVE.gs'), 'utf8');
const start = source.indexOf('function offload(value, depth, createdFiles)');
const end = source.indexOf('function fileData(id)', start);
assert.ok(start >= 0 && end > start, 'Drive offload source block must exist');
const block = source.slice(start, end);

function harness({ privacyFailure = false, trashFailure = false } = {}) {
  const files = [];
  const props = [];
  const folder = {
    getFilesByName() { return { hasNext() { return false; } }; },
    createFile(blob) {
      const file = {
        blob,
        trashed: false,
        setTrashed(value) {
          if (trashFailure) throw new Error('simulated setTrashed permission failure');
          this.trashed = !!value;
        }
      };
      files.push(file);
      return file;
    }
  };
  const context = {
    Object, Array, String, Number, RegExp, Error, JSON,
    V1458_DB_LOCK_HELD: true,
    V1458_DB_DRIVE_FILES_CREATED: props,
    V1458_DRIVE_FILE_AAD_PREFIX: 'v1458-file:',
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA-256' },
      Charset: { UTF_8: 'UTF-8' },
      computeDigest() { return new Array(32).fill(1); },
      getUuid() { return 'uuid-' + (files.length + 1); },
      newBlob(data, mime, name) { return { data, mime, name }; }
    },
    V1458Crypto: { seal(value, aad) { return 'cipher:' + aad + ':' + value.length; } },
    v1458DriveFilesFolder_() { return folder; },
    v1458DriveAssertPrivateFile_(file) {
      assert.ok(files.includes(file), 'file must be registered immediately after createFile');
      if (privacyFailure) throw Object.assign(new Error('simulated privacy verification failure'), { code: 'DRIVE_FILE_NOT_PRIVATE' });
    },
    v1458DriveError_(code, message) { return Object.assign(new Error(message), { code }); },
    bytesToHex_() { return 'a'.repeat(64); }
  };
  vm.createContext(context);
  vm.runInContext(block, context, { filename: 'V1458_DRIVE.offload.test.js' });
  return { context, files, props };
}

// Successful creation remains registered for transaction rollback until the Sheets commit.
{
  const h = harness();
  const created = [];
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(20001);
  const reference = h.context.offload(dataUrl, 0, created);
  assert.match(reference, /^drive:[0-9a-f]{32}$/);
  assert.equal(created.length, 1);
  assert.equal(h.props.length, 1);
  assert.equal(h.files[0].trashed, false);
}

// A file is already registered when privacy verification fails; a failed cleanup is explicit.
{
  const h = harness({ privacyFailure: true, trashFailure: true });
  const created = [];
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(20001);
  assert.throws(() => h.context.offload(dataUrl, 0, created), error => {
    assert.equal(error.code, 'DRIVE_FILE_PRIVACY_ROLLBACK_FAILED');
    assert.match(error.message, /Không thể dọn tệp Drive mới/);
    assert.ok(Array.isArray(error.cleanupErrors) && error.cleanupErrors.length === 1);
    return true;
  });
  assert.equal(created.length, 1, 'operation rollback must still know the file after privacy failure');
  assert.equal(h.props.length, 1, 'transaction rollback must also know the file after privacy failure');
}

console.log('PASS: Drive files are registered for rollback immediately after creation');
console.log('PASS: privacy-check cleanup failures are explicit and retain transaction rollback tracking');
