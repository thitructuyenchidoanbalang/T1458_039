const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = {
  Error, String, Number, Object, Array, JSON, RegExp, isFinite, Date, Math,
  V1458_DB_COLLECTIONS: ['members', 'accounts', 'certificates'],
  V1458_DB_DOCS: ['settings', 'organizationProfile']
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('google/V1458_IMPORT.gs', 'utf8'), context, { filename: 'V1458_IMPORT.gs' });

const fileId = '0123456789abcdef0123456789abcdef';
const source = {
  meta: { pepper: 'a'.repeat(64), rev: 12, labelsMigrated: true },
  cols: {
    members: {
      M001: { rec: { id: 'M001', name: 'Nguyễn Văn A', photo: 'drive:' + fileId }, ver: 3, updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'admin' }
    },
    accounts: { A001: { rec: { id: 'A001', role: 'Bí thư' }, ver: 1 } }
  },
  docs: { settings: { v: { brandName: 'Chi đoàn Ba Lăng' } } },
  auth: { A001: { username: 'admin', verifier: 'b'.repeat(64) } },
  sessions: { oldhash: { accountId: 'A001' } }
};

const valid = context.v1458ImportValidateStore_(source, { [fileId]: true });
assert.equal(valid.collectionCount, 2);
assert.equal(valid.recordCount, 2);
assert.equal(valid.documentCount, 1);
assert.equal(valid.accountCount, 1);
assert.equal(valid.oldSessionCount, 1);
assert.deepEqual(Array.from(valid.referencedFiles), [fileId]);

assert.equal(context.v1458ImportEntryName_({ getName: () => 'server/data/store.json' }), 'server/data/store.json');
assert.equal(context.v1458ImportEntryName_({ getName: () => 'server\\data\\files\\' + fileId }), 'server/data/files/' + fileId);
assert.equal(context.v1458ImportIsStorePath_('server/data/store.json'), true);
assert.equal(context.v1458ImportIsStorePath_('data/store.json'), true);
assert.equal(context.v1458ImportIsStorePath_('prefix/server/data/store.json'), false);
assert.equal(context.v1458ImportFileIdFromPath_('server/data/files/' + fileId), fileId);
assert.equal(context.v1458ImportFileIdFromPath_('prefix/server/data/files/' + fileId), '');
for (const unsafePath of ['/etc/passwd', '../store.json', 'server/../store.json', 'C:\\temp\\store.json', 'server/data/\u0000store.json']) {
  assert.throws(() => context.v1458ImportEntryName_({ getName: () => unsafePath }), e => e && e.code === 'IMPORT_ZIP_PATH_INVALID', 'unsafe archive path must be rejected: ' + JSON.stringify(unsafePath));
}

assert.throws(() => context.v1458ImportValidateStore_(source, {}), e => e.code === 'IMPORT_FILE_MISSING');
const unknownCollection = structuredClone(source);
unknownCollection.cols.unexpected = {};
assert.throws(() => context.v1458ImportValidateStore_(unknownCollection, { [fileId]: true }), e => e.code === 'IMPORT_UNKNOWN_COLLECTION');
const badRecord = structuredClone(source);
badRecord.cols.members.M001.rec.id = 'WRONG';
assert.throws(() => context.v1458ImportValidateStore_(badRecord, { [fileId]: true }), e => e.code === 'IMPORT_RECORD_INVALID');
const badPepper = structuredClone(source);
badPepper.meta.pepper = 'short';
assert.throws(() => context.v1458ImportValidateStore_(badPepper, { [fileId]: true }), e => e.code === 'IMPORT_PEPPER_INVALID');
const badDoc = structuredClone(source);
badDoc.docs.unexpected = { v: true };
assert.throws(() => context.v1458ImportValidateStore_(badDoc, { [fileId]: true }), e => e.code === 'IMPORT_UNKNOWN_DOC');

console.log('PASS: legacy V1458 store shape and data schema validated');
console.log('PASS: record counts, account counts and attachment references are detected');
console.log('PASS: missing attachment, unknown collection/doc, bad ID and bad pepper are rejected');
console.log('PASS: absolute, traversal, drive-letter and control-character ZIP paths are rejected');
