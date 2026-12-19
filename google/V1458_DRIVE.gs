/**
 * V1458 – private file storage and complete Google Drive backups.
 * Files are encrypted before upload. This module never changes sharing on user files.
 */
var V1458_DRIVE_FILES_FOLDER_PROPERTY = 'V1458_FILES_FOLDER_ID';
var V1458_DRIVE_FILE_AAD_PREFIX = 'V1458_DRIVE|v1|';
var V1458_DRIVE_BACKUP_FILES_PREFIX = 'V1458_FILES_BACKUP_';
var V1458_DRIVE_UPLOAD_MAX_BYTES = 15 * 1024 * 1024;
var V1458_DRIVE_UPLOAD_CHUNK_CHARS = 480000;
var V1458_DRIVE_UPLOAD_TTL_SECONDS = 900;
var V1458_DRIVE_UPLOAD_CHUNK_AAD_PREFIX = 'V1458_UPLOAD_CHUNK|v1|';

function v1458DriveError_(code, message) {
  var e = new Error(message); e.code = code || 'DRIVE_ERROR'; return e;
}

/** Fail closed when a folder's actual sharing state cannot be verified as private. */
function v1458DriveAssertPrivateFolder_(folder, label) {
  if (!folder || typeof folder.getSharingAccess !== 'function' || !DriveApp.Access) {
    throw v1458DriveError_('DRIVE_FOLDER_ACCESS_UNKNOWN', 'Không xác minh được quyền riêng tư của ' + String(label || 'thư mục V1458') + '.');
  }
  try {
    if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE) {
      throw v1458DriveError_('DRIVE_FOLDER_NOT_PRIVATE', String(label || 'Thư mục V1458') + ' đang được chia sẻ. Hệ thống từ chối sử dụng thư mục này.');
    }
  } catch (e) {
    if (e && e.code) throw e;
    throw v1458DriveError_('DRIVE_FOLDER_ACCESS_UNKNOWN', 'Không xác minh được quyền riêng tư của ' + String(label || 'thư mục V1458') + '.');
  }
  return folder;
}

/** Fail closed when an individual file is shared, even if its parent folder is private. */
function v1458DriveAssertPrivateFile_(file, label) {
  if (!file || typeof file.getSharingAccess !== 'function' || !DriveApp.Access) {
    throw v1458DriveError_('DRIVE_FILE_ACCESS_UNKNOWN', 'Không xác minh được quyền riêng tư của ' + String(label || 'tệp V1458') + '.');
  }
  try {
    if (file.getSharingAccess() !== DriveApp.Access.PRIVATE) {
      throw v1458DriveError_('DRIVE_FILE_NOT_PRIVATE', String(label || 'Tệp V1458') + ' đang được chia sẻ. Hệ thống từ chối sử dụng tệp này.');
    }
  } catch (e) {
    if (e && e.code) throw e;
    throw v1458DriveError_('DRIVE_FILE_ACCESS_UNKNOWN', 'Không xác minh được quyền riêng tư của ' + String(label || 'tệp V1458') + '.');
  }
  return file;
}

/** Returns a dedicated private folder; a configured shared folder is rejected. */
function v1458DriveFilesFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(V1458_DRIVE_FILES_FOLDER_PROPERTY);
  var folder = null;
  if (id) {
    try { folder = DriveApp.getFolderById(id); }
    catch (e) { throw v1458DriveError_('DRIVE_FOLDER_UNAVAILABLE', 'Không truy cập được thư mục tệp V1458 đã cấu hình. Kiểm tra V1458_FILES_FOLDER_ID.'); }
  } else {
    folder = DriveApp.createFolder('V1458_FILES_PRIVATE');
    props.setProperty(V1458_DRIVE_FILES_FOLDER_PROPERTY, folder.getId());
  }
  return v1458DriveAssertPrivateFolder_(folder, 'Thư mục lưu tệp V1458');
}

function offload(value, depth, createdFiles) {
  depth = Number(depth) || 0;
  if (depth > 32) throw v1458DriveError_('DRIVE_DATA_DEPTH', 'Dữ liệu tệp đính kèm lồng quá sâu.');
  if (typeof value === 'string') {
    if (value.length > 20000 && value.indexOf('data:') === 0) {
      if (value.length > 22000000) throw v1458DriveError_('DRIVE_FILE_TOO_LARGE', 'Tệp đính kèm vượt giới hạn 15 MiB của V1458.');
      if (typeof V1458Crypto === 'undefined' || !V1458Crypto || !V1458Crypto.seal) throw v1458DriveError_('CRYPTO_MODULE_REQUIRED', 'Chưa có AES-256-GCM; không tải tệp ở dạng chưa mã hóa.');
      var folder = v1458DriveFilesFolder_(), id = '';
      for (var attempt = 0; attempt < 5; attempt++) {
        id = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + '|' + Utilities.getUuid(), Utilities.Charset.UTF_8)).slice(0, 32);
        var existing = folder.getFilesByName(id);
        if (!existing.hasNext()) break;
        id = '';
      }
      if (!id) throw v1458DriveError_('DRIVE_ID_COLLISION', 'Không tạo được mã tệp duy nhất.');
      var cipher = V1458Crypto.seal(value, V1458_DRIVE_FILE_AAD_PREFIX + id);
      var blob = Utilities.newBlob(cipher, 'text/plain', id);
      var storedFile = folder.createFile(blob);
      // Register immediately after creation so every later failure is visible to both
      // operation-level and transaction-level rollback, including privacy verification.
      if (Array.isArray(createdFiles)) createdFiles.push(storedFile);
      if (typeof V1458_DB_LOCK_HELD !== 'undefined' && V1458_DB_LOCK_HELD && typeof V1458_DB_DRIVE_FILES_CREATED !== 'undefined' && Array.isArray(V1458_DB_DRIVE_FILES_CREATED)) {
        V1458_DB_DRIVE_FILES_CREATED.push(storedFile);
      }
      try { v1458DriveAssertPrivateFile_(storedFile, 'tệp đính kèm mới ' + id); }
      catch (privacyError) {
        var privacyCleanupErrors = v1458DriveCleanupCreatedFiles_([storedFile]);
        if (privacyCleanupErrors.length) {
          privacyError.code = 'DRIVE_FILE_PRIVACY_ROLLBACK_FAILED';
          privacyError.cleanupErrors = privacyCleanupErrors;
          privacyError.message = String(privacyError.message || privacyError) + ' Không thể dọn tệp Drive mới: ' + privacyCleanupErrors.join('; ');
        }
        throw privacyError;
      }
      return 'drive:' + id;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(function (item) { return offload(item, depth + 1, createdFiles); });
  if (value && typeof value === 'object') {
    var out = Object.create(null);
    Object.keys(value).forEach(function (key) {
      out[key] = offload(value[key], depth + 1, createdFiles);
    });
    return out;
  }
  return value;
}

/** Remove only the Drive files created by the current, not-yet-committed operation. */
function v1458DriveCleanupCreatedFiles_(createdFiles) {
  var errors = [];
  (Array.isArray(createdFiles) ? createdFiles : []).forEach(function (file) {
    try { if (file && typeof file.setTrashed === 'function') file.setTrashed(true); else errors.push('unknown_file'); }
    catch (e) { errors.push(String(e && e.message || e).slice(0, 180)); }
  });
  if (Array.isArray(createdFiles)) createdFiles.length = 0;
  return errors;
}

function fileData(id) {
  id = String(id || '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(id)) throw v1458DriveError_('BAD_INPUT', 'Mã tệp không hợp lệ.');
  var folder = v1458DriveFilesFolder_(), iterator = folder.getFilesByName(id), file = null;
  if (!iterator.hasNext()) throw v1458DriveError_('NOT_FOUND', 'Không tìm thấy tệp.');
  file = iterator.next();
  if (iterator.hasNext()) throw v1458DriveError_('DRIVE_DUPLICATE_FILE', 'Có nhiều tệp trùng mã trong kho V1458. Đã dừng để tránh đọc nhầm.');
  v1458DriveAssertPrivateFile_(file, 'đính kèm ' + id);
  var raw = file.getBlob().getDataAsString('UTF-8');
  return v1458DriveDecryptStoredFile_(raw, id);
}

/** Authenticate a stored attachment using the current per-file AAD, then the legacy Node AAD. */
function v1458DriveDecryptStoredFile_(raw, id) {
  if (typeof V1458Crypto === 'undefined' || !V1458Crypto || typeof V1458Crypto.open !== 'function') {
    throw v1458DriveError_('CRYPTO_MODULE_REQUIRED', 'Thiếu module AES-256-GCM.');
  }
  var clear = null, currentError = null;
  try { clear = V1458Crypto.open(String(raw || ''), V1458_DRIVE_FILE_AAD_PREFIX + String(id)); }
  catch (e) { currentError = e; }
  if (typeof clear === 'string' && clear.indexOf('data:') === 0) return clear;
  if (V1458Crypto.isEncryptedText && V1458Crypto.isEncryptedText(raw) && typeof V1458Crypto.openLegacy === 'function') {
    try { clear = V1458Crypto.openLegacy(String(raw)); }
    catch (legacyError) {
      throw v1458DriveError_('DRIVE_FILE_DECRYPT_FAILED', 'Không xác thực/giải mã được tệp đính kèm ' + String(id) + ' theo định dạng hiện tại hoặc định dạng cũ.');
    }
    if (typeof clear === 'string' && clear.indexOf('data:') === 0) return clear;
  }
  if (currentError && currentError.code === 'CRYPTO_BUNDLE_REQUIRED') throw currentError;
  throw v1458DriveError_('DRIVE_FILE_CONTENT_INVALID', 'Nội dung tệp đính kèm ' + String(id) + ' không phải Data URL đã xác thực.');
}

/** Only files named by our 32-hex IDs inside the dedicated folder can be removed. */
function v1458DriveDeleteOrphans_(referencedIds) {
  var refs = referencedIds || new Set(), folder = v1458DriveFilesFolder_(), iterator = folder.getFiles(), removed = 0;
  while (iterator.hasNext()) {
    var file = iterator.next(), name = String(file.getName() || '').toLowerCase();
    if (/^[0-9a-f]{32}$/.test(name) && !refs.has(name)) {
      file.setTrashed(true); removed++;
    }
  }
  return removed;
}

function v1458DriveBackupFiles_(backupFolder) {
  var source = v1458DriveFilesFolder_(), iterator = source.getFiles(), copied = 0;
  while (iterator.hasNext()) {
    var file = iterator.next(), name = String(file.getName() || '');
    if (!/^[0-9a-f]{32}$/.test(name)) continue;
    v1458DriveAssertPrivateFile_(file, 'nguồn sao lưu ' + name);
    var copy = file.makeCopy(name, backupFolder);
    v1458DriveAssertPrivateFile_(copy, 'bản sao đính kèm ' + name);
    copied++;
  }
  return copied;
}

function v1458DbCreateBackup_(tag) {
  var props = PropertiesService.getScriptProperties(), spreadsheetId = props.getProperty('V1458_SHEET_ID');
  if (!spreadsheetId) throw v1458DriveError_('DATABASE_NOT_CONFIGURED', 'Chưa cấu hình V1458_SHEET_ID.');
  SpreadsheetApp.flush();
  var root = v1458DbBackupFolder_();
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Ho_Chi_Minh', 'yyyyMMdd_HHmmss');
  var runId = String(Utilities.getUuid()).replace(/-/g, '').slice(0, 8).toLowerCase();
  var safeTag = String(tag || 'daily').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24);
  var backupName = 'V1458_BACKUP_' + stamp + '_' + runId + (safeTag && safeTag !== 'daily' ? '_' + safeTag : '');
  var spreadsheetCopy = null, filesCopyFolder = null, copiedAttachments = 0;
  try {
    spreadsheetCopy = DriveApp.getFileById(spreadsheetId).makeCopy(backupName, root);
    if (!spreadsheetCopy || typeof spreadsheetCopy.getSharingAccess !== 'function' || spreadsheetCopy.getSharingAccess() !== DriveApp.Access.PRIVATE) {
      throw v1458DriveError_('DRIVE_BACKUP_NOT_PRIVATE', 'Bản sao lưu bảng tính không xác minh được quyền riêng tư.');
    }
    filesCopyFolder = root.createFolder(V1458_DRIVE_BACKUP_FILES_PREFIX + stamp + '_' + runId);
    v1458DriveAssertPrivateFolder_(filesCopyFolder, 'Thư mục tệp đính kèm của bản sao lưu');
    copiedAttachments = v1458DriveBackupFiles_(filesCopyFolder);

    // A backup is considered valid only after both the spreadsheet and every detached file copy succeed.
    var snapshots = [], files = root.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      if (/^V1458_BACKUP_\d{8}_\d{6}(?:_|$)/.test(f.getName())) snapshots.push(f);
    }
    snapshots.sort(function (a, b) { return b.getDateCreated().getTime() - a.getDateCreated().getTime(); });
    for (var i = 30; i < snapshots.length; i++) {
      var oldName = snapshots[i].getName(); snapshots[i].setTrashed(true);
      var stampMatch = /^V1458_BACKUP_(\d{8}_\d{6})(?:_([a-z0-9]+))?/i.exec(oldName);
      if (stampMatch) {
        var folderName = V1458_DRIVE_BACKUP_FILES_PREFIX + stampMatch[1] + (stampMatch[2] ? '_' + stampMatch[2] : '');
        var oldFolders = root.getFoldersByName(folderName);
        while (oldFolders.hasNext()) oldFolders.next().setTrashed(true);
      }
    }
    return { ok: true, fileId: spreadsheetCopy.getId(), name: spreadsheetCopy.getName(), attachments: copiedAttachments, retained: Math.min(snapshots.length, 30) };
  } catch (error) {
    // Remove incomplete snapshots so that an interrupted copy is never mistaken for a valid backup.
    try { if (filesCopyFolder) filesCopyFolder.setTrashed(true); } catch (cleanupFolderError) {}
    try { if (spreadsheetCopy) spreadsheetCopy.setTrashed(true); } catch (cleanupFileError) {}
    throw error;
  }
}

/** Called from inside a database transaction after the pending state is committed. */
function v1458DbBackupInsideTransaction_(tag) {
  if (!V1458_DB_LOCK_HELD) throw v1458DriveError_('DATABASE_LOCK_REQUIRED', 'Sao lưu trước khi xóa chỉ được gọi trong giao dịch database.');
  persistNow();
  return v1458DbCreateBackup_(tag || 'snapshot');
}


/* -------------------- Complete Drive backup / restore -------------------- */
function v1458DriveBackupParts_(name) {
  var m = /^V1458_BACKUP_(\d{8}_\d{6})_([a-f0-9]{8})(?:_|$)/i.exec(String(name || ''));
  return m ? { stamp: m[1], runId: m[2].toLowerCase(), filesFolderName: V1458_DRIVE_BACKUP_FILES_PREFIX + m[1] + '_' + m[2].toLowerCase() } : null;
}
function v1458DriveUniqueFileByName_(folder, name, code) {
  var it = folder.getFilesByName(name), found = null;
  if (!it.hasNext()) throw v1458DriveError_(code || 'BACKUP_FILE_MISSING', 'Thiếu tệp ' + name + ' trong thư mục sao lưu.');
  found = it.next();
  if (it.hasNext()) throw v1458DriveError_('DRIVE_DUPLICATE_FILE', 'Có nhiều tệp trùng mã ' + name + '. Hệ thống dừng để tránh phục hồi nhầm.');
  return found;
}
function v1458DriveUniqueFolderByName_(folder, name) {
  var it = folder.getFoldersByName(name), found = null;
  if (!it.hasNext()) throw v1458DriveError_('BACKUP_ATTACHMENTS_MISSING', 'Không tìm thấy thư mục tệp đính kèm đi kèm bản sao lưu.');
  found = it.next();
  if (it.hasNext()) throw v1458DriveError_('BACKUP_ATTACHMENTS_AMBIGUOUS', 'Có nhiều thư mục tệp đính kèm trùng tên. Không thể xác định bản sao lưu chính xác.');
  return v1458DriveAssertPrivateFolder_(found, 'Thư mục tệp đính kèm của bản sao lưu');
}
function v1458DriveListBackups_() {
  var root = v1458DbBackupFolder_(), files = root.getFiles(), out = [];
  while (files.hasNext()) {
    var file = files.next(), parts = v1458DriveBackupParts_(file.getName());
    if (!parts) continue;
    try {
      if (file.getSharingAccess() !== DriveApp.Access.PRIVATE) continue;
      var pair = v1458DriveUniqueFolderByName_(root, parts.filesFolderName), count = 0, seen = {}, it = pair.getFiles();
      while (it.hasNext()) {
        var attachment = it.next(), attachmentName = String(attachment.getName() || '').toLowerCase();
        if (!/^[0-9a-f]{32}$/.test(attachmentName)) continue;
        if (seen[attachmentName]) throw v1458DriveError_('DRIVE_DUPLICATE_FILE', 'Bản sao lưu có nhiều tệp đính kèm trùng mã.');
        v1458DriveAssertPrivateFile_(attachment, 'tệp trong bản sao lưu ' + attachmentName);
        seen[attachmentName] = true; count++;
      }
      out.push({ fileId: file.getId(), name: file.getName(), createdAt: file.getDateCreated().toISOString(), attachments: count });
    } catch (invalidBackup) {
      // An incomplete or shared backup is never offered for restore; other valid backups remain visible.
      console.warn('V1458 bỏ qua bản sao lưu không hợp lệ: ' + String(file.getName() || '') + ' (' + (invalidBackup.code || 'INVALID') + ')');
    }
  }
  out.sort(function (a, b) { return String(b.createdAt).localeCompare(a.createdAt); });
  return out.slice(0, 30);
}
function v1458DriveFindBackup_(fileId) {
  fileId = String(fileId || '');
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw v1458DriveError_('BACKUP_ID_INVALID', 'Mã bản sao lưu không hợp lệ.');
  var root = v1458DbBackupFolder_(), it = root.getFiles(), found = null;
  while (it.hasNext()) {
    var file = it.next();
    if (String(file.getId()) !== fileId) continue;
    if (!v1458DriveBackupParts_(file.getName())) throw v1458DriveError_('BACKUP_ID_INVALID', 'Tệp được chọn không phải bản sao lưu V1458.');
    found = file; break;
  }
  if (!found) throw v1458DriveError_('BACKUP_NOT_FOUND', 'Không tìm thấy bản sao lưu trong thư mục sao lưu riêng tư V1458.');
  if (typeof found.getSharingAccess !== 'function' || found.getSharingAccess() !== DriveApp.Access.PRIVATE) {
    throw v1458DriveError_('DRIVE_BACKUP_NOT_PRIVATE', 'Bản sao lưu không ở chế độ riêng tư. Đã dừng phục hồi.');
  }
  var parts = v1458DriveBackupParts_(found.getName());
  var filesFolder = v1458DriveUniqueFolderByName_(root, parts.filesFolderName);
  return { file: found, parts: parts, filesFolder: filesFolder };
}
function v1458DriveCollectRefs_(value, out, depth) {
  if (depth > 40) throw v1458DriveError_('RESTORE_DATA_DEPTH', 'Dữ liệu trong bản sao lưu lồng quá sâu. Đã dừng phục hồi.');
  if (typeof value === 'string') {
    var match = /^drive:([0-9a-f]{32})$/i.exec(value);
    if (match) out[match[1].toLowerCase()] = true;
    return;
  }
  if (Array.isArray(value)) { value.forEach(function (item) { v1458DriveCollectRefs_(item, out, depth + 1); }); return; }
  if (value && typeof value === 'object') Object.keys(value).forEach(function (key) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') return;
    v1458DriveCollectRefs_(value[key], out, depth + 1);
  });
}
function v1458DriveRestoreSheetFromBackup_(backupFileId, targetSheet) {
  var backupSpreadsheet = SpreadsheetApp.openById(backupFileId);
  var sourceSheet = backupSpreadsheet.getSheetByName(V1458_DB_SHEET_NAME);
  if (!sourceSheet || sourceSheet.getLastRow() < 1 || sourceSheet.getLastColumn() < V1458_DB_HEADERS.length) {
    throw v1458DriveError_('RESTORE_ROLLBACK_SOURCE_INVALID', 'Bản sao lưu trước phục hồi không có bảng V1458_STORE hợp lệ.');
  }
  var rowCount = sourceSheet.getLastRow(), matrix = sourceSheet.getRange(1, 1, rowCount, V1458_DB_HEADERS.length).getValues();
  targetSheet.clearContents();
  if (targetSheet.getMaxRows() < rowCount) targetSheet.insertRowsAfter(targetSheet.getMaxRows(), rowCount - targetSheet.getMaxRows());
  targetSheet.getRange(1, 1, rowCount, V1458_DB_HEADERS.length).setNumberFormat('@');
  targetSheet.getRange(1, 1, rowCount, V1458_DB_HEADERS.length).setValues(matrix);
  SpreadsheetApp.flush();
}
function v1458DriveRestoreBackup_(backupFileId, actor) {
  if (!V1458_DB_LOCK_HELD) throw v1458DriveError_('DATABASE_LOCK_REQUIRED', 'Phục hồi chỉ được thực hiện trong giao dịch database có khóa.');
  var backup = v1458DriveFindBackup_(backupFileId);
  var backupSpreadsheet = SpreadsheetApp.openById(backup.file.getId());
  var backupSheet = backupSpreadsheet.getSheetByName(V1458_DB_SHEET_NAME);
  if (!backupSheet) throw v1458DriveError_('RESTORE_STORE_MISSING', 'Bản sao lưu không có trang V1458_STORE.');

  var oldStore = JSON.parse(JSON.stringify(S));
  var oldBaseRecords = JSON.parse(JSON.stringify(V1458_DB_BASE_RECORDS || {}));
  var oldDirty = dirty;
  var restoredStore, referenceIds = [], sourceFiles = {};
  try {
    restoredStore = v1458DbLoad_(backupSheet);
    var configuredPepper = String(v1458DbScriptProperties_().getProperty(V1458_DB_PEPPER_PROPERTY) || '');
    if (!configuredPepper || configuredPepper !== String(restoredStore.meta.pepper || '')) {
      throw v1458DriveError_('RESTORE_PEPPER_MISMATCH', 'Pepper trong bản sao lưu không khớp V1458_PEPPER. Đã dừng để bảo toàn xác minh mật khẩu.');
    }
    if (!Object.keys(restoredStore.auth || {}).length || !Object.keys(restoredStore.meta || {}).length) {
      throw v1458DriveError_('RESTORE_STORE_INCOMPLETE', 'Bản sao lưu thiếu tài khoản hoặc metadata hệ thống. Đã dừng phục hồi.');
    }
    var refs = {};
    v1458DriveCollectRefs_(restoredStore.cols, refs, 0);
    v1458DriveCollectRefs_(restoredStore.docs, refs, 0);
    v1458DriveCollectRefs_(restoredStore.meta, refs, 0);
    referenceIds = Object.keys(refs).sort();
    var sourceIterator = backup.filesFolder.getFiles();
    while (sourceIterator.hasNext()) {
      var sourceFile = sourceIterator.next(), sourceName = String(sourceFile.getName() || '').toLowerCase();
      if (/^[0-9a-f]{32}$/.test(sourceName)) {
        v1458DriveAssertPrivateFile_(sourceFile, 'trong bản sao lưu ' + sourceName);
        if (sourceFiles[sourceName]) throw v1458DriveError_('RESTORE_ATTACHMENT_DUPLICATE', 'Bản sao lưu có nhiều tệp cùng mã ' + sourceName + '.');
        sourceFiles[sourceName] = sourceFile;
      }
    }
    var missing = referenceIds.filter(function (id) { return !sourceFiles[id]; });
    if (missing.length) throw v1458DriveError_('RESTORE_ATTACHMENT_MISSING', 'Bản sao lưu thiếu ' + missing.length + ' tệp đính kèm đang được dữ liệu tham chiếu. Chưa thay đổi dữ liệu hiện tại.');
    // Verify every referenced attachment's AES-GCM tag and Data URL before touching live data.
    try {
      referenceIds.forEach(function (id) {
        var cipher = sourceFiles[id].getBlob().getDataAsString('UTF-8');
        v1458DriveDecryptStoredFile_(cipher, id);
      });
    } catch (attachmentValidationError) {
      throw v1458DriveError_('RESTORE_ATTACHMENT_INVALID', 'Bản sao lưu có tệp đính kèm bị hỏng, sai khóa/AAD hoặc không xác thực được. Chưa thay đổi dữ liệu hiện tại. (' + (attachmentValidationError.code || 'INVALID') + ')');
    }
  } catch (preflightError) {
    // Any unsuccessful backup read/preflight must put the active row cache back exactly as it was.
    V1458_DB_BASE_RECORDS = oldBaseRecords;
    if (preflightError && preflightError.code === 'DRIVE_FILE_DECRYPT_FAILED') {
      throw v1458DriveError_('RESTORE_ATTACHMENT_INVALID', 'Bản sao lưu có tệp đính kèm bị hỏng, sai khóa/AAD hoặc không xác thực được. Chưa thay đổi dữ liệu hiện tại.');
    }
    throw preflightError;
  }

  // A full pre-restore snapshot is made before touching either Sheets or active Drive files.
  var safetyBackup = v1458DbCreateBackup_('before-restore');
  var activeFolder = v1458DriveFilesFolder_();
  var unique = String(Utilities.getUuid()).replace(/-/g, '').slice(0, 12).toLowerCase();
  var stageFolder = null, oldFolder = null;
  try {
    stageFolder = activeFolder.createFolder('V1458_RESTORE_STAGE_' + unique);
    oldFolder = activeFolder.createFolder('V1458_RESTORE_OLD_' + unique);
    v1458DriveAssertPrivateFolder_(stageFolder, 'Thư mục tạm phục hồi');
    v1458DriveAssertPrivateFolder_(oldFolder, 'Thư mục dữ liệu cũ trong quá trình phục hồi');
  } catch (folderPreparationError) {
    try { if (stageFolder) stageFolder.setTrashed(true); } catch (stageCleanupError) {}
    try { if (oldFolder) oldFolder.setTrashed(true); } catch (oldCleanupError) {}
    throw folderPreparationError;
  }
  var staged = [], oldMoved = [], newMoved = [], dbCommitted = false;
  var targetSheet = v1458DbStoreSheet_();
  try {
    referenceIds.forEach(function (id) {
      var copy = sourceFiles[id].makeCopy(id, stageFolder);
      if (!copy || String(copy.getName()) !== id) throw v1458DriveError_('RESTORE_ATTACHMENT_COPY_FAILED', 'Không sao chép được tệp đính kèm ' + id + '.');
      v1458DriveAssertPrivateFile_(copy, 'bản sao phục hồi ' + id);
      staged.push(copy);
    });
    var liveFiles = activeFolder.getFiles();
    while (liveFiles.hasNext()) {
      var live = liveFiles.next();
      if (/^[0-9a-f]{32}$/i.test(String(live.getName() || ''))) {
        live.moveTo(oldFolder); oldMoved.push(live);
      }
    }
    staged.forEach(function (file) { file.moveTo(activeFolder); newMoved.push(file); });

    S = restoredStore;
    S.sessions = {}; // Sessions from the snapshot are intentionally invalidated after restoring accounts/data.
    S.meta.rev = Math.max(Number(oldStore.meta && oldStore.meta.rev) || 0, Number(S.meta.rev) || 0) + 1;
    S.meta.restoredAt = new Date().toISOString();
    S.meta.restoredFromBackup = backup.file.getName();
    S.meta.restoreInvalidatedSessions = true;
    colPut('auditLog', {
      id: 'AUD-RESTORE-' + Date.now() + '-' + hex(3),
      time: new Date().toISOString(), actor: actor && actor.name ? String(actor.name) : 'Bí thư',
      actorAccountId: actor && actor.id ? String(actor.id) : '', role: 'Bí thư',
      action: 'Phục hồi toàn bộ dữ liệu V1458 từ Google Drive',
      target: backup.file.getName(),
      reason: 'Đã tạo bản sao lưu an toàn trước phục hồi: ' + safetyBackup.name + '; phiên đăng nhập cũ bị vô hiệu hóa.'
    }, actor && actor.name ? actor.name : 'Bí thư');
    dirty = true;
    persistNow();
    dbCommitted = true;

    try { oldFolder.setTrashed(true); } catch (cleanupOldError) { console.error('V1458 restore old-file cleanup: ' + cleanupOldError); }
    try { stageFolder.setTrashed(true); } catch (cleanupStageError) { console.error('V1458 restore stage cleanup: ' + cleanupStageError); }
    return { ok: true, backupName: backup.file.getName(), collections: Object.keys(S.cols || {}).length,
      records: Object.keys(S.cols || {}).reduce(function (n, c) { return n + Object.keys(S.cols[c] || {}).length; }, 0),
      documents: Object.keys(S.docs || {}).length, accounts: Object.keys(S.auth || {}).length,
      attachments: referenceIds.length, previousSessionsInvalidated: true, safetyBackup: safetyBackup.name,
      note: 'Đã phục hồi dữ liệu, cấu hình, tài khoản xác thực và tệp đính kèm. Tất cả tài khoản cần đăng nhập lại.' };
  } catch (error) {
    if (!dbCommitted) {
      var rollbackErrors = [];
      newMoved.forEach(function (file) { try { file.setTrashed(true); } catch (e) { rollbackErrors.push(String(e)); } });
      oldMoved.forEach(function (file) { try { file.moveTo(activeFolder); } catch (e) { rollbackErrors.push(String(e)); } });
      try {
        v1458DriveRestoreSheetFromBackup_(safetyBackup.fileId, targetSheet);
      } catch (sheetRollbackError) { rollbackErrors.push(String(sheetRollbackError)); }
      S = oldStore; V1458_DB_BASE_RECORDS = oldBaseRecords; dirty = false;
      try { stageFolder.setTrashed(true); } catch (e) { rollbackErrors.push(String(e)); }
      try { oldFolder.setTrashed(true); } catch (e) { rollbackErrors.push(String(e)); }
      if (rollbackErrors.length) throw v1458DriveError_('RESTORE_ROLLBACK_FAILED', 'Phục hồi gặp lỗi và một phần rollback cũng thất bại. Giữ nguyên bản sao lưu an toàn ' + safetyBackup.name + ' (ID ' + safetyBackup.fileId + ') để quản trị viên khôi phục thủ công. Chi tiết: ' + rollbackErrors.join(' | '));
      dirty = oldDirty;
    }
    throw error;
  }
}

/* -------------------- Chunked, authenticated file transfer -------------------- */
function v1458DriveUploadCache_() { return CacheService.getScriptCache(); }
function v1458DriveUploadCacheKey_(id) { return 'V1458_UPLOAD_' + String(id || ''); }
function v1458DriveUploadChunkAad_(uploadId, index) { return V1458_DRIVE_UPLOAD_CHUNK_AAD_PREFIX + String(uploadId) + '|' + String(index); }
/** Remove only this application's abandoned upload folders after the metadata TTL has elapsed. */
function v1458DriveCleanupExpiredUploads_() {
  var root;
  try { root = v1458DriveFilesFolder_(); } catch (error) { return { removed: 0, skipped: true }; }
  var folders = root.getFolders(), removed = 0, cutoff = Date.now() - 30 * 60 * 1000;
  while (folders.hasNext()) {
    var folder = folders.next(), name = String(folder.getName() || '');
    if (!/^V1458_UPLOAD_[0-9a-f]{32}$/.test(name) || typeof folder.getDateCreated !== 'function') continue;
    var created = folder.getDateCreated();
    if (!(created instanceof Date) || !isFinite(created.getTime()) || created.getTime() > cutoff) continue;
    try {
      folder.setTrashed(true);
      var id = name.slice('V1458_UPLOAD_'.length);
      v1458DriveUploadCache_().remove(v1458DriveUploadCacheKey_(id));
      removed++;
    } catch (cleanupError) { console.error('V1458 expired upload cleanup: ' + cleanupError); }
  }
  return { removed: removed, skipped: false };
}
function v1458DriveUploadMeta_(id, ctx) {
  if (!/^[0-9a-f]{32}$/.test(String(id || ''))) throw v1458DriveError_('UPLOAD_ID_INVALID', 'Mã tải tệp không hợp lệ.');
  var raw = v1458DriveUploadCache_().get(v1458DriveUploadCacheKey_(id));
  if (!raw) throw v1458DriveError_('UPLOAD_EXPIRED', 'Phiên tải tệp đã hết hạn. Hãy chọn tệp và tải lại.');
  var meta;
  try { meta = JSON.parse(raw); } catch (_) { throw v1458DriveError_('UPLOAD_STATE_INVALID', 'Trạng thái tải tệp không hợp lệ.'); }
  if (!ctx || !ctx.hash || String(meta.sessionHash || '') !== String(ctx.hash)) throw v1458DriveError_('FORBIDDEN', 'Phiên tải tệp không thuộc tài khoản đang đăng nhập.');
  return meta;
}
function v1458DriveUploadStart_(request, ctx) {
  if (!ctx || !ctx.account || !ctx.account.id) throw v1458DriveError_('AUTH', 'Chưa đăng nhập.');
  var mime = String(request.mimeType || '').trim().toLowerCase();
  var chars = Number(request.base64Length), size = Number(request.sizeBytes);
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(mime) || !isFinite(chars) || Math.floor(chars) !== chars || chars < 4 ||
      !isFinite(size) || Math.floor(size) !== size || size < 1 || size > V1458_DRIVE_UPLOAD_MAX_BYTES) {
    throw v1458DriveError_('UPLOAD_INPUT_INVALID', 'Thông tin tệp tải lên không hợp lệ hoặc vượt giới hạn 15 MiB.');
  }
  var calculatedBytes = Math.floor(chars * 3 / 4);
  if (calculatedBytes - 2 > size || calculatedBytes < size || Math.abs(calculatedBytes - size) > 2) {
    throw v1458DriveError_('UPLOAD_SIZE_MISMATCH', 'Kích thước tệp không khớp dữ liệu Base64.');
  }
  v1458DriveCleanupExpiredUploads_();
  var cache = v1458DriveUploadCache_(), rateKey = 'V1458_UPLOAD_RATE_' + sha(String(ctx.account.id)).slice(0, 24), current = Number(cache.get(rateKey) || 0);
  if (current >= 5) throw v1458DriveError_('UPLOAD_RATE_LIMIT', 'Tài khoản đã tạo 5 phiên tải tệp trong 15 phút. Vui lòng thử lại sau.');
  cache.put(rateKey, String(current + 1), 900);
  var uploadId = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + '|' + Utilities.getUuid(), Utilities.Charset.UTF_8)).slice(0, 32);
  var chunks = Math.ceil(chars / V1458_DRIVE_UPLOAD_CHUNK_CHARS), folder = v1458DriveFilesFolder_().createFolder('V1458_UPLOAD_' + uploadId);
  try {
    v1458DriveAssertPrivateFolder_(folder, 'Thư mục tải tệp tạm');
    var meta = { uploadId: uploadId, sessionHash: ctx.hash, accountId: String(ctx.account.id), mimeType: mime,
      base64Length: chars, sizeBytes: size, chunks: chunks, folderId: folder.getId(), createdAt: Date.now() };
    cache.put(v1458DriveUploadCacheKey_(uploadId), JSON.stringify(meta), V1458_DRIVE_UPLOAD_TTL_SECONDS);
  } catch (startError) {
    try { folder.setTrashed(true); } catch (cleanupError) { console.error('V1458 upload-start cleanup: ' + cleanupError); }
    try { cache.remove(v1458DriveUploadCacheKey_(uploadId)); } catch (cacheCleanupError) {}
    throw startError;
  }
  return { uploadId: uploadId, chunkChars: V1458_DRIVE_UPLOAD_CHUNK_CHARS, chunks: chunks, maxBytes: V1458_DRIVE_UPLOAD_MAX_BYTES, expiresInSeconds: V1458_DRIVE_UPLOAD_TTL_SECONDS };
}
function v1458DriveUploadChunk_(request, ctx) {
  var meta = v1458DriveUploadMeta_(request.uploadId, ctx), index = Number(request.index), chunk = String(request.chunk || '');
  if (!isFinite(index) || Math.floor(index) !== index || index < 0 || index >= meta.chunks || !chunk || chunk.length > V1458_DRIVE_UPLOAD_CHUNK_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)) {
    throw v1458DriveError_('UPLOAD_CHUNK_INVALID', 'Phần dữ liệu tải lên không hợp lệ.');
  }
  var expectedLength = Math.min(V1458_DRIVE_UPLOAD_CHUNK_CHARS, meta.base64Length - index * V1458_DRIVE_UPLOAD_CHUNK_CHARS);
  if (chunk.length !== expectedLength || (index < meta.chunks - 1 && chunk.length % 4 !== 0)) throw v1458DriveError_('UPLOAD_CHUNK_SIZE', 'Độ dài phần dữ liệu không đúng.');
  var folder = DriveApp.getFolderById(meta.folderId);
  v1458DriveAssertPrivateFolder_(folder, 'Thư mục tải tệp tạm');
  var name = 'C' + ('00000' + index).slice(-5), existing = folder.getFilesByName(name);
  if (existing.hasNext()) throw v1458DriveError_('UPLOAD_CHUNK_DUPLICATE', 'Phần dữ liệu này đã được nhận. Không ghi đè phần đã tải.');
  var encryptedChunk = V1458Crypto.seal(chunk, v1458DriveUploadChunkAad_(meta.uploadId, index));
  if (typeof encryptedChunk !== 'string' || !V1458Crypto.isEncryptedText(encryptedChunk)) throw v1458DriveError_('UPLOAD_CHUNK_ENCRYPT_FAILED', 'Không mã hóa được phần dữ liệu tải lên.');
  var chunkFile = folder.createFile(Utilities.newBlob(encryptedChunk, 'text/plain', name));
  try { v1458DriveAssertPrivateFile_(chunkFile, 'phần tải lên ' + name); }
  catch (privacyError) { try { chunkFile.setTrashed(true); } catch (cleanupError) {} throw privacyError; }
  return { received: index + 1, total: meta.chunks };
}
function v1458DriveUploadFinish_(request, ctx) {
  var meta = v1458DriveUploadMeta_(request.uploadId, ctx), folder = DriveApp.getFolderById(meta.folderId);
  v1458DriveAssertPrivateFolder_(folder, 'Thư mục tải tệp tạm');
  var pieces = [], total = 0;
  for (var i = 0; i < meta.chunks; i++) {
    var part = v1458DriveUniqueFileByName_(folder, 'C' + ('00000' + i).slice(-5), 'UPLOAD_CHUNK_MISSING');
    v1458DriveAssertPrivateFile_(part, 'phần tải lên C' + ('00000' + i).slice(-5));
    var encryptedChunk = part.getBlob().getDataAsString('UTF-8'), value;
    try { value = V1458Crypto.open(encryptedChunk, v1458DriveUploadChunkAad_(meta.uploadId, i)); }
    catch (chunkAuthError) { throw v1458DriveError_('UPLOAD_CHUNK_AUTH_FAILED', 'Phần dữ liệu tải lên không xác thực được. Hãy hủy và tải lại tệp.'); }
    if (!value || value.length > V1458_DRIVE_UPLOAD_CHUNK_CHARS) throw v1458DriveError_('UPLOAD_CHUNK_INVALID', 'Phần dữ liệu tải lên bị hỏng.');
    pieces.push(value); total += value.length;
  }
  var base64 = pieces.join('');
  if (total !== meta.base64Length || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw v1458DriveError_('UPLOAD_TOTAL_MISMATCH', 'Dữ liệu tải lên không đầy đủ hoặc sai định dạng Base64.');
  var dataUrl = 'data:' + meta.mimeType + ';base64,' + base64;
  var paddedLength = base64.length, decodedBytes = Math.floor(paddedLength * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (decodedBytes !== meta.sizeBytes || decodedBytes > V1458_DRIVE_UPLOAD_MAX_BYTES) throw v1458DriveError_('UPLOAD_SIZE_MISMATCH', 'Kích thước tệp sau ghép không khớp.');
  var ref = offload(dataUrl, 0);
  if (typeof ref !== 'string' || !/^drive:[0-9a-f]{32}$/.test(ref)) throw v1458DriveError_('UPLOAD_STORE_FAILED', 'Không tạo được tệp Drive đã mã hóa.');
  // The encrypted attachment is already committed. Cleanup failure must not report a false upload failure.
  try { folder.setTrashed(true); } catch (cleanupFolderError) { console.error('V1458 upload temp-folder cleanup: ' + cleanupFolderError); }
  try { v1458DriveUploadCache_().remove(v1458DriveUploadCacheKey_(meta.uploadId)); } catch (cleanupCacheError) { console.error('V1458 upload cache cleanup: ' + cleanupCacheError); }
  return { ref: ref, sizeBytes: decodedBytes, mimeType: meta.mimeType };
}
function v1458DriveUploadAbort_(request, ctx) {
  var meta = v1458DriveUploadMeta_(request.uploadId, ctx), folder = DriveApp.getFolderById(meta.folderId);
  v1458DriveAssertPrivateFolder_(folder, 'Thư mục tải tệp tạm');
  folder.setTrashed(true); v1458DriveUploadCache_().remove(v1458DriveUploadCacheKey_(meta.uploadId));
  return { aborted: true };
}
