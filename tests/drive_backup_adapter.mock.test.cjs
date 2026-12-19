/* Google Drive backup tests using strict service doubles; no Google account is accessed. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const props = new Map([
  ['V1458_SHEET_ID', 'spreadsheet-test-id'],
  ['V1458_BACKUP_FOLDER_ID', 'backup-root-id'],
  ['V1458_FILES_FOLDER_ID', 'private-files-id']
]);
const folders = [];
let nextFileId = 1;
let lockAcquired = 0, lockReleased = 0, flushed = false;
function iteratorOf(items) {
  let index = 0;
  return { hasNext() { return index < items.length; }, next() { if (index >= items.length) throw new Error('No next item'); return items[index++]; } };
}
function makeFile(name, createdAt, parent) {
  return {
    id: 'drive-file-' + nextFileId++, name, createdAt: new Date(createdAt), trashed: false,
    getId() { return this.id; }, getName() { return this.name; }, getDateCreated() { return this.createdAt; },
    getSharingAccess() { return 'PRIVATE'; },
    setTrashed(value) { this.trashed = value; },
    makeCopy(copyName, folder) { const copy = makeFile(copyName, Date.UTC(2026, 11, 12, 13, 0, nextFileId % 60), folder); folder.addFile(copy); return copy; }
  };
}
function makeFolder(name, id, sharing = 'PRIVATE') {
  const folder = {
    id: id || 'drive-folder-' + (folders.length + 1), name, sharing, files: [], children: [], trashed: false,
    getId() { return this.id; }, getName() { return this.name; }, getSharingAccess() { return this.sharing; },
    getFiles() { return iteratorOf(this.files.filter(f => !f.trashed)); },
    getFilesByName(n) { return iteratorOf(this.files.filter(f => !f.trashed && f.name === n)); },
    getFoldersByName(n) { return iteratorOf(this.children.filter(f => !f.trashed && f.name === n)); },
    addFile(file) { this.files.push(file); },
    createFolder(childName) { const child = makeFolder(childName); this.children.push(child); return child; },
    setTrashed(value) { this.trashed = value; }
  };
  folders.push(folder); return folder;
}
const backupFolder = makeFolder('V1458_BAO_SAO_LUU', 'backup-root-id');
for (let i = 0; i < 31; i++) {
  const day = String(i + 1).padStart(2, '0');
  const stamp = '202611' + day + '_020000';
  backupFolder.addFile(makeFile('V1458_BACKUP_' + stamp, Date.UTC(2026, 10, i + 1), backupFolder));
  backupFolder.children.push(makeFolder('V1458_FILES_BACKUP_' + stamp));
}
const unrelated = makeFile('HUONG_DAN_KHONG_DUOC_XOA.txt', Date.UTC(2020, 0, 1), backupFolder);
backupFolder.addFile(unrelated);
const privateFilesFolder = makeFolder('V1458_FILES_PRIVATE', 'private-files-id');
privateFilesFolder.addFile(makeFile('a'.repeat(32), Date.UTC(2026, 11, 1), privateFilesFolder));
const sourceSpreadsheet = { makeCopy(name, folder) { const copy = makeFile(name, Date.UTC(2026, 11, 12, 13, 0), folder); folder.addFile(copy); return copy; } };
const context = {
  Date, String, Object, Array, Number, Math, Error, isFinite, RegExp, Set,
  V1458_DB_LOCK_HELD: false, V1458_DB_LOCK_WAIT_MS: 20000,
  PropertiesService: { getScriptProperties() { return {
    getProperty(key) { return props.has(key) ? props.get(key) : null; },
    setProperty(key, value) { props.set(key, String(value)); return this; }
  }; } },
  LockService: { getScriptLock() { return { tryLock() { lockAcquired++; return true; }, releaseLock() { lockReleased++; } }; } },
  SpreadsheetApp: { flush() { flushed = true; } },
  DriveApp: {
    Access: { PRIVATE: 'PRIVATE' },
    getFileById(id) { assert.equal(id, 'spreadsheet-test-id'); return sourceSpreadsheet; },
    getFolderById(id) { const folder = folders.find(x => x.id === id && !x.trashed); if (!folder) throw new Error('Folder not found: ' + id); return folder; },
    getFoldersByName(name) { return iteratorOf(folders.filter(x => x.name === name && !x.trashed)); },
    createFolder(name) { return makeFolder(name); }
  },
  Utilities: { formatDate() { return '20261212_200000'; }, getUuid() { return 'aaaa-bbbb-cccc-dddd-eeeeffff0000'; } },
  Session: { getScriptTimeZone() { return 'Asia/Ho_Chi_Minh'; } },
  persistNow() { return true; }
};
vm.createContext(context);
for (const file of ['V1458_DATABASE.gs', 'V1458_DRIVE.gs']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'google', file), 'utf8'), context, { filename: file });
}

const first = context.v1458SaoLuuNgay();
assert.equal(first.ok, true);
assert.equal(first.retained, 30);
assert.equal(first.attachments, 1, 'encrypted attachment copy must be included');
assert.equal(props.get('V1458_BACKUP_FOLDER_ID'), backupFolder.id);
assert.equal(folders.filter(f => f.name === 'V1458_BAO_SAO_LUU').length, 1);
assert.equal(backupFolder.files.filter(file => !file.trashed && /^V1458_BACKUP_\d{8}_\d{6}/.test(file.name)).length, 30);
assert.equal(unrelated.trashed, false, 'unrelated Drive files must never be trashed');
assert.equal(flushed, true, 'spreadsheet changes must be flushed before snapshot');
assert.equal(lockAcquired, 1);
assert.equal(lockReleased, 1);
assert.equal(backupFolder.children.filter(f => !f.trashed && /^V1458_FILES_BACKUP_/.test(f.name)).length, 30);
assert.match(first.name, /_aaaabbbb(?:_|$)/, 'backup names include a collision-resistant run suffix');
const listedBackups = context.v1458DriveListBackups_();
assert.ok(listedBackups.some(b => b.name === first.name), 'a complete private backup pair is shown in the restore list');
const listedPair = backupFolder.children.find(f => f.name === 'V1458_FILES_BACKUP_20261212_200000_aaaabbbb');
const listedAttachment = listedPair.files.find(f => /^[0-9a-f]{32}$/.test(f.name));
const listedAttachmentSharing = listedAttachment.getSharingAccess;
listedAttachment.getSharingAccess = () => 'ANYONE';
assert.ok(!context.v1458DriveListBackups_().some(b => b.name === first.name), 'a backup with an individually shared attachment is hidden from restore options');
listedAttachment.getSharingAccess = listedAttachmentSharing;

const sharedFilesFolder = makeFolder('SHARED', 'shared-folder-id', 'ANYONE');
props.set('V1458_FILES_FOLDER_ID', sharedFilesFolder.id);
assert.throws(() => context.v1458DriveFilesFolder_(), e => e && e.code === 'DRIVE_FOLDER_NOT_PRIVATE');
props.set('V1458_FILES_FOLDER_ID', privateFilesFolder.id);

const sharedBackup = makeFolder('SHARED_BACKUP', 'shared-backup-id', 'ANYONE');
props.set('V1458_BACKUP_FOLDER_ID', sharedBackup.id);
assert.throws(() => context.v1458DbBackupFolder_(), e => e && e.code === 'DRIVE_FOLDER_NOT_PRIVATE');

// If attachment copy fails, neither the partial spreadsheet nor the incomplete file folder may remain.
props.set('V1458_BACKUP_FOLDER_ID', backupFolder.id);
const sourceAttachment = privateFilesFolder.files.find(f => !f.trashed && /^[0-9a-f]{32}$/.test(f.name));
const originalMakeCopy = sourceAttachment.makeCopy;
sourceAttachment.makeCopy = function () { throw new Error('simulated attachment-copy failure'); };
const fileCountBeforeFailure = backupFolder.files.length;
const childCountBeforeFailure = backupFolder.children.length;
assert.throws(() => context.v1458SaoLuuNgay(), /simulated attachment-copy failure/);
assert.ok(backupFolder.files.slice(fileCountBeforeFailure).every(f => f.trashed), 'partial spreadsheet snapshots must be trashed');
assert.ok(backupFolder.children.slice(childCountBeforeFailure).every(f => f.trashed), 'incomplete attachment folders must be trashed');
sourceAttachment.makeCopy = originalMakeCopy;

// Individual files are checked separately from their parent folder's sharing state.
const originalSharing = sourceAttachment.getSharingAccess;
sourceAttachment.getSharingAccess = () => 'ANYONE';
assert.throws(() => context.v1458SaoLuuNgay(), e => e && e.code === 'DRIVE_FILE_NOT_PRIVATE');
sourceAttachment.getSharingAccess = originalSharing;

console.log('PASS: Drive backup snapshots spreadsheet and encrypted attachments');
console.log('PASS: backup folder is reused and only 30 latest snapshots are retained');
console.log('PASS: unrelated Drive files are never deleted');
console.log('PASS: file and backup folders plus individual attachment files must be verifiably private');
console.log('PASS: backup list hides pairs containing individually shared attachments');
console.log('PASS: snapshot is protected by ScriptLock and SpreadsheetApp.flush');
console.log('PASS: incomplete backups are rolled back when attachment copying fails');
