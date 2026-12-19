/* Full restore success/rollback and chunked encrypted upload round-trip using isolated GAS doubles. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_DRIVE.gs'), 'utf8');

function iterator(items) { let i = 0; return { hasNext() { return i < items.length; }, next() { if (i >= items.length) throw new Error('No item'); return items[i++]; } }; }
let forceNextCreatedFileShared = false;
function createDriveFolder(name, id, parent) {
  const folder = {
    name, id: id || 'folder-' + Math.random().toString(16).slice(2), parent, files: [], folders: [], trashed: false, createdAt: new Date(),
    getId() { return this.id; }, getName() { return this.name; }, getSharingAccess() { return 'PRIVATE'; }, getDateCreated() { return this.createdAt; },
    getFiles() { return iterator(this.files.filter(x => !x.trashed)); },
    getFolders() { return iterator(this.folders.filter(x => !x.trashed)); },
    getFilesByName(n) { return iterator(this.files.filter(x => !x.trashed && x.name === n)); },
    getFoldersByName(n) { return iterator(this.folders.filter(x => !x.trashed && x.name === n)); },
    createFolder(n) { const child = createDriveFolder(n, undefined, this); this.folders.push(child); return child; },
    createFile(blob) { const file = createDriveFile(blob.name || 'unnamed', blob.data || '', this); if (forceNextCreatedFileShared) { file.sharing = 'ANYONE'; forceNextCreatedFileShared = false; } this.files.push(file); return file; },
    add(file) { this.files.push(file); file.parent = this; return file; },
    setTrashed(v) { this.trashed = !!v; }
  };
  return folder;
}
function createDriveFile(name, contents, parent) {
  return {
    name, contents, parent, trashed: false,
    getId() { return 'drive-file-' + this.name; }, getName() { return this.name; }, sharing: 'PRIVATE', getSharingAccess() { return this.sharing; },
    getBlob() { const data = this.contents; return { getDataAsString() { return data; } }; },
    makeCopy(copyName, destination) { const copy = createDriveFile(copyName, this.contents, destination); destination.add(copy); return copy; },
    moveTo(destination) { if (this.parent) this.parent.files = this.parent.files.filter(x => x !== this); destination.add(this); return this; },
    setTrashed(v) { this.trashed = !!v; }
  };
}
function makeRestoreContext(persistShouldFail = false) {
  const active = createDriveFolder('V1458_FILES_PRIVATE', 'active-files');
  const oldAttachment = active.add(createDriveFile('d'.repeat(32), 'old-cipher', active));
  const sourceAttachment = createDriveFile('a'.repeat(32), 'ENC_CURRENT|V1458_DRIVE|v1|' + 'a'.repeat(32) + '|data:image/png;base64,YQ==');
  const sourceFiles = createDriveFolder('V1458_FILES_BACKUP_20261212_200000_abcdef12', 'backup-files');
  sourceFiles.add(sourceAttachment);
  const backupFile = createDriveFile('V1458_BACKUP_20261212_200000_abcdef12_manual', '', null);
  const backupSheet = { getName() { return 'V1458_STORE'; } };
  const safetyTargetSheet = { restored: false };
  const initialStore = { meta: { pepper: 'pepper-value', rev: 9 }, cols: { members: { OLD: { rec: { id: 'OLD' }, ver: 1 } } }, docs: {}, auth: { old: { username: 'old' } }, sessions: { stale: { accountId: 'old' } } };
  const restoredStore = { meta: { pepper: 'pepper-value', rev: 3 }, cols: { members: { NEW: { rec: { id: 'NEW', photo: 'drive:' + 'a'.repeat(32) }, ver: 2 } } }, docs: { settings: { v: { logo: 'drive:' + 'a'.repeat(32) } } }, auth: { secretary: { username: 'secretary', totpSecret: 'encrypted-secret' } }, sessions: { expired: { accountId: 'secretary' } } };
  let movedRestoreSheet = 0, persisted = false, uuidN = 0;
  const ctx = {
    Date, String, Object, Array, Number, Math, Error, Set, isFinite, RegExp, JSON, console,
    V1458_DB_LOCK_HELD: true, V1458_DB_BASE_RECORDS: { original: { plain: 'old' } }, V1458_DB_PEPPER_PROPERTY: 'V1458_PEPPER',
    V1458_DB_SHEET_NAME: 'V1458_STORE', V1458_DRIVE_FILES_FOLDER_PROPERTY: 'V1458_FILES_FOLDER_ID',
    S: initialStore, dirty: false,
    V1458Crypto: {
      isEncryptedText(v) { return String(v).startsWith('ENC_'); },
      open(v, aad) {
        const prefix = 'ENC_CURRENT|' + aad + '|';
        if (String(v).startsWith(prefix)) return String(v).slice(prefix.length);
        throw Object.assign(new Error('bad AAD/tag'), { code: 'DATA_DECRYPT_FAILED' });
      },
      openLegacy() { throw new Error('not legacy'); }
    },
    DriveApp: { Access: { PRIVATE: 'PRIVATE' } },
    SpreadsheetApp: { openById() { return { getSheetByName() { return backupSheet; } }; }, flush() {} },
    v1458DriveFindBackup_() { return { file: backupFile, filesFolder: sourceFiles }; },
    v1458DbLoad_() { ctx.V1458_DB_BASE_RECORDS = { backup: { plain: 'restore' } }; return JSON.parse(JSON.stringify(restoredStore)); },
    v1458DbScriptProperties_() { return { getProperty(k) { return k === 'V1458_PEPPER' ? 'pepper-value' : null; } }; },
    v1458DbCreateBackup_() { return { fileId: 'safety-backup-id', name: 'V1458_BACKUP_BEFORE_RESTORE' }; },
    v1458DriveFilesFolder_() { return active; },
    v1458DbStoreSheet_() { return safetyTargetSheet; },
    v1458DriveRestoreSheetFromBackup_() { movedRestoreSheet++; safetyTargetSheet.restored = true; },
    colPut(collection, rec) { ctx.S.cols[collection] = ctx.S.cols[collection] || {}; ctx.S.cols[collection][rec.id] = { rec, ver: 1 }; ctx.dirty = true; },
    persistNow() { if (persistShouldFail) throw new Error('simulated Sheets commit failure'); persisted = true; ctx.dirty = false; },
    hex() { return 'abcdef'; }, Utilities: { getUuid() { uuidN++; return 'uuid-' + uuidN; } }
  };
  vm.createContext(ctx); vm.runInContext(source, ctx, { filename: 'V1458_DRIVE.gs' });
  // Override service adapters after evaluating the source because function declarations are installed globally.
  ctx.v1458DriveFindBackup_ = () => ({ file: backupFile, filesFolder: sourceFiles });
  ctx.v1458DbLoad_ = () => { ctx.V1458_DB_BASE_RECORDS = { backup: { plain: 'restore' } }; return JSON.parse(JSON.stringify(restoredStore)); };
  ctx.v1458DbScriptProperties_ = () => ({ getProperty(k) { return k === 'V1458_PEPPER' ? 'pepper-value' : null; } });
  ctx.v1458DbCreateBackup_ = () => ({ fileId: 'safety-backup-id', name: 'V1458_BACKUP_BEFORE_RESTORE' });
  ctx.v1458DriveFilesFolder_ = () => active;
  ctx.v1458DbStoreSheet_ = () => safetyTargetSheet;
  ctx.v1458DriveRestoreSheetFromBackup_ = () => { movedRestoreSheet++; safetyTargetSheet.restored = true; };
  ctx.colPut = (collection, rec) => { ctx.S.cols[collection] = ctx.S.cols[collection] || {}; ctx.S.cols[collection][rec.id] = { rec, ver: 1 }; ctx.dirty = true; };
  ctx.persistNow = () => { if (persistShouldFail) throw new Error('simulated Sheets commit failure'); persisted = true; ctx.dirty = false; };
  return { ctx, active, oldAttachment, sourceFiles, safetyTargetSheet, initialStore, restoredStore, get persisted() { return persisted; }, get movedRestoreSheet() { return movedRestoreSheet; } };
}

// Success path restores collections/config/auth, moves attachments, invalidates every previous session.
{
  const t = makeRestoreContext(false);
  const result = t.ctx.v1458DriveRestoreBackup_('backup-file-id', { id: 'secretary', name: 'Bí thư' });
  assert.equal(result.ok, true);
  assert.equal(result.accounts, 1);
  assert.equal(result.attachments, 1);
  assert.equal(result.previousSessionsInvalidated, true);
  assert.equal(result.safetyBackup, 'V1458_BACKUP_BEFORE_RESTORE');
  assert.ok(t.persisted, 'restored store must be committed to Sheets');
  assert.equal(Object.keys(t.ctx.S.cols.members).join(','), 'NEW');
  assert.ok(t.ctx.S.docs.settings);
  assert.ok(t.ctx.S.auth.secretary);
  assert.deepEqual(Object.keys(t.ctx.S.sessions), []);
  assert.equal(t.ctx.S.meta.restoreInvalidatedSessions, true);
  assert.equal(t.active.files.filter(x => !x.trashed && x.name === 'a'.repeat(32)).length, 1);
  assert.match(t.oldAttachment.parent.name, /^V1458_RESTORE_OLD_/);
  assert.equal(t.oldAttachment.parent.trashed, true, 'old attachment folder is retired only after commit');
}

// Failure after the file swap must restore the prior files, prior in-memory store and sheet snapshot.
{
  const t = makeRestoreContext(true);
  assert.throws(() => t.ctx.v1458DriveRestoreBackup_('backup-file-id', { id: 'secretary', name: 'Bí thư' }), /simulated Sheets commit failure/);
  assert.equal(t.ctx.S.meta.rev, 9);
  assert.equal(t.ctx.S.cols.members.OLD.rec.id, 'OLD');
  assert.deepEqual(Object.keys(t.ctx.S.sessions), ['stale']);
  assert.equal(t.oldAttachment.parent.name, 'V1458_FILES_PRIVATE', 'rollback moves every original attachment back to active storage');
  assert.equal(t.active.files.filter(x => !x.trashed && x.name === 'd'.repeat(32)).length, 1);
  assert.equal(t.active.files.filter(x => !x.trashed && x.name === 'a'.repeat(32)).length, 0);
  assert.equal(t.movedRestoreSheet, 1, 'the pre-restore spreadsheet snapshot must be written back');
}

// A read failure part-way through backup deserialization must restore the active row-cache.
{
  const t = makeRestoreContext(false);
  const base = { live: { plain: 'live' } };
  t.ctx.V1458_DB_BASE_RECORDS = base;
  t.ctx.v1458DbLoad_ = function () { t.ctx.V1458_DB_BASE_RECORDS = { partial: { plain: 'partial' } }; throw new Error('corrupt encrypted row'); };
  assert.throws(() => t.ctx.v1458DriveRestoreBackup_('backup-file-id', { id: 'secretary', name: 'Bí thư' }), /corrupt encrypted row/);
  assert.deepEqual(t.ctx.V1458_DB_BASE_RECORDS, base);
}

// Upload chunks must be owned by the authenticated session, concatenated in order and encrypted with per-file AAD.
{
  const active = createDriveFolder('V1458_FILES_PRIVATE', 'upload-files');
  const props = new Map([['V1458_FILES_FOLDER_ID', 'upload-files']]);
  const cacheData = new Map();
  let idCounter = 0;
  const uploadContext = {
    Date, String, Object, Array, Number, Math, Error, Set, isFinite, RegExp, JSON, console,
    V1458_DRIVE_FILES_FOLDER_PROPERTY: 'V1458_FILES_FOLDER_ID',
    V1458Crypto: {
      seal(value, aad) { return 'ENC_CURRENT|' + aad + '|' + value; },
      open(value, aad) { const prefix = 'ENC_CURRENT|' + aad + '|'; if (String(value).startsWith(prefix) && !String(value).endsWith('tampered')) return String(value).slice(prefix.length); throw new Error('bad cipher'); },
      isEncryptedText(value) { return String(value).startsWith('ENC_'); }
    },
    PropertiesService: { getScriptProperties() { return { getProperty(k) { return props.get(k) || null; }, setProperty(k,v) { props.set(k,String(v)); } }; } },
    DriveApp: { Access: { PRIVATE: 'PRIVATE' }, getFolderById(id) { const walk = f => { if (f.id === id && !f.trashed) return f; for (const child of f.folders) { const found = walk(child); if (found) return found; } return null; }; const found = walk(active); if (!found) throw new Error('Folder not found: ' + id); return found; } },
    CacheService: { getScriptCache() { return { get(k) { return cacheData.get(k) || null; }, put(k,v) { cacheData.set(k, String(v)); }, remove(k) { cacheData.delete(k); } }; } },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
      computeDigest() { return new Array(32).fill(1); }, getUuid() { return 'upload-uuid-' + (++idCounter); },
      newBlob(data, mime, name) { return { data: String(data), mimeType: mime || 'text/plain', name: name || 'blob' }; }
    },
    bytesToHex_() { return String(++idCounter).padStart(32, '0').slice(-32); }, sha(v) { return 'hash-' + v; }
  };
  vm.createContext(uploadContext); vm.runInContext(source, uploadContext, { filename: 'V1458_DRIVE_upload.gs' });
  const session = { account: { id: 'member-1' }, hash: 'session-hash-1' };
  const data = Buffer.alloc(400001, 0x61);
  const b64 = data.toString('base64');
  const started = uploadContext.v1458DriveUploadStart_({ mimeType: 'text/plain', base64Length: b64.length, sizeBytes: data.length }, session);
  assert.equal(started.chunks, 2);
  assert.equal(started.chunkChars, 480000);
  assert.equal(started.maxBytes, 15 * 1024 * 1024);
  const maxFileBytes = 15 * 1024 * 1024;
  const maxFileBase64Length = 4 * Math.ceil(maxFileBytes / 3);
  const maxFileStart = uploadContext.v1458DriveUploadStart_({ mimeType: 'application/octet-stream', base64Length: maxFileBase64Length, sizeBytes: maxFileBytes }, session);
  assert.equal(maxFileStart.maxBytes, maxFileBytes, 'the full 15 MiB boundary is accepted by the upload initializer');
  uploadContext.v1458DriveUploadAbort_({ uploadId: maxFileStart.uploadId }, session);
  assert.throws(() => uploadContext.v1458DriveUploadChunk_({ uploadId: started.uploadId, index: 0, chunk: b64 }, { account: { id: 'other' }, hash: 'other-session' }), e => e.code === 'FORBIDDEN');
  const firstChunk = b64.slice(0, started.chunkChars), secondChunk = b64.slice(started.chunkChars);
  uploadContext.v1458DriveUploadChunk_({ uploadId: started.uploadId, index: 0, chunk: firstChunk }, session);
  const temporaryChunk = active.folders.find(x => x.name === 'V1458_UPLOAD_' + started.uploadId).files.find(x => x.name === 'C00000');
  assert.ok(String(temporaryChunk.contents).startsWith('ENC_CURRENT|V1458_UPLOAD_CHUNK|v1|' + started.uploadId + '|0|'), 'temporary Drive chunks must be encrypted at rest');
  assert.notEqual(temporaryChunk.contents, firstChunk, 'raw Base64 must not be persisted in Drive');
  assert.throws(() => uploadContext.v1458DriveUploadChunk_({ uploadId: started.uploadId, index: 0, chunk: firstChunk }, session), e => e.code === 'UPLOAD_CHUNK_DUPLICATE');
  uploadContext.v1458DriveUploadChunk_({ uploadId: started.uploadId, index: 1, chunk: secondChunk }, session);
  const finished = uploadContext.v1458DriveUploadFinish_({ uploadId: started.uploadId }, session);
  assert.equal(finished.sizeBytes, data.length);
  assert.match(finished.ref, /^drive:[0-9a-f]{32}$/);
  assert.equal(uploadContext.fileData(finished.ref.slice(6)), 'data:text/plain;base64,' + b64);
  const beforeSharedCreate = active.files.length;
  forceNextCreatedFileShared = true;
  assert.throws(() => uploadContext.offload('data:image/png;base64,' + 'A'.repeat(20000), 0), e => e.code === 'DRIVE_FILE_NOT_PRIVATE');
  assert.equal(active.files.length, beforeSharedCreate + 1);
  assert.equal(active.files[beforeSharedCreate].trashed, true, 'a newly-created individually shared attachment is discarded immediately');
  const storedUpload = active.files.find(x => x.name === finished.ref.slice(6));
  const storedUploadSharing = storedUpload.getSharingAccess;
  storedUpload.getSharingAccess = () => 'ANYONE';
  assert.throws(() => uploadContext.fileData(finished.ref.slice(6)), e => e.code === 'DRIVE_FILE_NOT_PRIVATE');
  storedUpload.getSharingAccess = storedUploadSharing;
  assert.throws(() => uploadContext.v1458DriveUploadStart_({ mimeType: 'text/plain', base64Length: b64.length, sizeBytes: 15 * 1024 * 1024 + 1 }, session), e => e.code === 'UPLOAD_INPUT_INVALID');
  const tamperedStart = uploadContext.v1458DriveUploadStart_({ mimeType: 'text/plain', base64Length: b64.length, sizeBytes: data.length }, session);
  uploadContext.v1458DriveUploadChunk_({ uploadId: tamperedStart.uploadId, index: 0, chunk: firstChunk }, session);
  const tamperedFolder = active.folders.find(x => x.name === 'V1458_UPLOAD_' + tamperedStart.uploadId);
  tamperedFolder.files.find(x => x.name === 'C00000').contents += 'tampered';
  assert.throws(() => uploadContext.v1458DriveUploadFinish_({ uploadId: tamperedStart.uploadId }, session), e => e.code === 'UPLOAD_CHUNK_AUTH_FAILED');
  const unrelatedFolder = active.createFolder('UNRELATED_DO_NOT_TOUCH');
  tamperedFolder.createdAt = new Date(Date.now() - 31 * 60 * 1000);
  const cleanupResult = uploadContext.v1458DriveCleanupExpiredUploads_();
  assert.equal(cleanupResult.removed, 1, 'abandoned V1458 upload folders older than 30 minutes are cleaned');
  assert.equal(tamperedFolder.trashed, true);
  assert.equal(unrelatedFolder.trashed, false, 'cleanup must not touch unrelated Drive folders');
  for (let i = 0; i < 2; i++) uploadContext.v1458DriveUploadStart_({ mimeType: 'text/plain', base64Length: b64.length, sizeBytes: data.length }, session);
  assert.throws(() => uploadContext.v1458DriveUploadStart_({ mimeType: 'text/plain', base64Length: b64.length, sizeBytes: data.length }, session), e => e.code === 'UPLOAD_RATE_LIMIT');
}

console.log('PASS: full Drive restore replaces Sheets data, configuration, auth and encrypted attachments; old sessions are invalidated');
console.log('PASS: failed Sheets commit restores previous Drive files, in-memory store and spreadsheet snapshot');
console.log('PASS: failed backup deserialization restores the active database row-cache');
console.log('PASS: chunked upload validates session ownership, rejects duplicate chunks and round-trips encrypted Drive content');
console.log('PASS: newly-created final attachments are verified private and discarded if a file is individually shared');
console.log('PASS: expired V1458 upload folders are cleaned without touching unrelated Drive folders');
