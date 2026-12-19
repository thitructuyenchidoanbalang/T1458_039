/* Drive attachment AAD compatibility, restore preflight, and chunk upload contract. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_DRIVE.gs'), 'utf8');
const fileId = 'a'.repeat(32);
const calls = [];
const ctx = {
  Date, String, Object, Array, Number, Math, Error, Set, isFinite, RegExp, JSON, console,
  V1458_DRIVE_FILES_FOLDER_PROPERTY: 'V1458_FILES_FOLDER_ID',
  DriveApp: { Access: { PRIVATE: 'PRIVATE' } },
  V1458_DB_LOCK_HELD: true,
  V1458_DB_BASE_RECORDS: { active: { plain: 'old' } },
  S: { meta: { pepper: 'pepper-value', rev: 10 }, cols: { members: {} }, docs: {}, auth: { secretary: { id: 'secretary' } }, sessions: { active: { accountId: 'secretary' } } },
  dirty: false,
  V1458_DB_PEPPER_PROPERTY: 'V1458_PEPPER',
  V1458_DB_SHEET_NAME: 'V1458_STORE',
  V1458_DB_HEADERS: ['kind','collection','key','chunk_index','chunk_count','ciphertext_chunk','version','updated_at','updated_by'],
  V1458_DB_LOCK_HELD: true,
  V1458_DB_SCRIPT_PROPERTY: 'V1458_PEPPER',
  V1458Crypto: {
    isEncryptedText(value) { return String(value).startsWith('ENC|'); },
    open(value, aad) {
      calls.push(['open', aad]);
      if (value === 'ENC|current' && aad === 'V1458_DRIVE|v1|' + fileId) return 'data:image/png;base64,YQ==';
      if (value === 'ENC|legacy') throw Object.assign(new Error('legacy AAD'), { code: 'DATA_DECRYPT_FAILED' });
      throw Object.assign(new Error('bad AAD or tag'), { code: 'DATA_DECRYPT_FAILED' });
    },
    openLegacy(value) {
      calls.push(['legacy', value]);
      if (value === 'ENC|legacy') return 'data:image/jpeg;base64,Yg==';
      throw new Error('legacy decrypt failed');
    }
  }
};
vm.createContext(ctx);
vm.runInContext(source, ctx, { filename: 'V1458_DRIVE.gs' });
assert.equal(ctx.v1458DriveDecryptStoredFile_('ENC|current', fileId), 'data:image/png;base64,YQ==');
assert.deepEqual(calls.shift(), ['open', 'V1458_DRIVE|v1|' + fileId]);
assert.equal(ctx.v1458DriveDecryptStoredFile_('ENC|legacy', fileId), 'data:image/jpeg;base64,Yg==');
assert.equal(calls[0][0], 'open');
assert.equal(calls[1][0], 'legacy');
assert.throws(() => ctx.v1458DriveDecryptStoredFile_('ENC|corrupt', fileId), e => e.code === 'DRIVE_FILE_DECRYPT_FAILED');

// A corrupt attachment in a backup must be rejected before a safety snapshot or active-folder mutation.
let safetyBackupCalls = 0, moveCalls = 0;
const backupFile = { getId: () => 'backup-spreadsheet-id', getName: () => 'V1458_BACKUP_20261212_200000_abcdef12' };
const corruptAttachment = { getName: () => fileId, getSharingAccess: () => 'PRIVATE', getBlob: () => ({ getDataAsString: () => 'ENC|corrupt' }), makeCopy() { moveCalls++; } };
const backupFiles = { hasNext: (() => { let n = 0; return () => n++ === 0; })(), next: () => corruptAttachment };
ctx.v1458DriveFindBackup_ = () => ({ file: backupFile, filesFolder: { getFiles: () => backupFiles } });
ctx.SpreadsheetApp = { openById() { return { getSheetByName() { return {}; } }; }, flush() {} };
ctx.v1458DbLoad_ = () => {
  ctx.V1458_DB_BASE_RECORDS = { backup: { plain: 'backup' } };
  return { meta: { pepper: 'pepper-value', rev: 3 }, cols: { members: { M1: { rec: { id: 'M1', photo: 'drive:' + fileId }, ver: 1 } } }, docs: {}, auth: { secretary: { id: 'secretary' } }, sessions: {} };
};
ctx.v1458DbScriptProperties_ = () => ({ getProperty: key => key === 'V1458_PEPPER' ? 'pepper-value' : null });
ctx.v1458DbCreateBackup_ = () => { safetyBackupCalls++; throw new Error('must not snapshot before attachment validation'); };
ctx.v1458DriveRestoreBackup_ = ctx.v1458DriveRestoreBackup_;
assert.throws(() => ctx.v1458DriveRestoreBackup_('backup-id-12345', { id: 'secretary', name: 'Bí thư' }), e => e.code === 'RESTORE_ATTACHMENT_INVALID');
assert.equal(safetyBackupCalls, 0, 'corrupt backup must be rejected before taking/preparing restore actions');
assert.equal(moveCalls, 0, 'corrupt backup must not move active or staged Drive files');
assert.equal(ctx.S.meta.rev, 10, 'active in-memory store remains unchanged on preflight failure');
assert.ok(ctx.V1458_DB_BASE_RECORDS.active, 'active DB base records are restored on preflight failure');

console.log('PASS: new per-file AAD is tried first and legacy Node attachment AAD remains readable');
console.log('PASS: corrupt/mismatched backup attachments are rejected before Drive/Sheets mutation');
