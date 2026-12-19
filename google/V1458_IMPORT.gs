/**
 * V1458 one-time legacy migration: encrypted Node store.json + server/data/files/*. 
 * Run only from the Apps Script editor on a dedicated, empty V1458 spreadsheet.
 * Never exposes source records, password verifiers, pepper, data key or attachment contents.
 */
var V1458_IMPORT_MAX_ZIP_BYTES = 18 * 1024 * 1024;
var V1458_IMPORT_MAX_UNZIPPED_BYTES = 24 * 1024 * 1024;
var V1458_IMPORT_MAX_ZIP_ENTRIES = 2000;
var V1458_IMPORT_MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024;
var V1458_IMPORT_SOFT_RUNTIME_MS = 210000;
var V1458_IMPORT_CONFIRM_TEXT = 'IMPORT_V1458_DATA';

function v1458ImportErr_(code, message) {
  var e = new Error(message || 'Không thể di trú dữ liệu V1458.');
  e.code = code || 'IMPORT_ERROR';
  return e;
}

function v1458ImportAssertSafeMapKey_(key, label) {
  key = String(key == null ? '' : key);
  if (!key || key === '__proto__' || key === 'prototype' || key === 'constructor' || /[\u0000-\u001f]/.test(key)) {
    throw v1458ImportErr_('IMPORT_UNSAFE_MAP_KEY', 'ZIP chứa khóa dữ liệu không an toàn tại ' + String(label || 'database') + '.');
  }
  return key;
}
function v1458ImportAssertSafeMap_(map, label) {
  Object.keys(map || {}).forEach(function (key) { v1458ImportAssertSafeMapKey_(key, label); });
}
function v1458ImportEntryName_(blob) {
  var name = String(blob && blob.getName ? blob.getName() : '').replace(/\\/g, '/');
  if (!name || name.charAt(0) === '/' || /^[a-z]:/i.test(name) || /[\u0000-\u001f]/.test(name)) {
    throw v1458ImportErr_('IMPORT_ZIP_PATH_INVALID', 'ZIP chứa đường dẫn rỗng, tuyệt đối hoặc có ký tự điều khiển.');
  }
  var parts = name.split('/');
  if (parts.some(function (part) { return part === '..' || part === '.'; })) {
    throw v1458ImportErr_('IMPORT_ZIP_PATH_INVALID', 'ZIP chứa đường dẫn thoát khỏi thư mục dữ liệu.');
  }
  return name;
}
function v1458ImportIsStorePath_(name) {
  return /^(?:server\/)?data\/store\.json$/i.test(name);
}
function v1458ImportFileIdFromPath_(name) {
  var match = /^(?:server\/)?data\/files\/([0-9a-f]{32})$/i.exec(name);
  return match ? match[1].toLowerCase() : '';
}
function v1458ImportCollectDriveRefs_(value, out, depth) {
  if (depth > 40) throw v1458ImportErr_('IMPORT_DATA_DEPTH', 'Dữ liệu lồng quá sâu; dừng di trú để tránh xử lý sai.');
  if (typeof value === 'string') {
    var match = /^drive:([0-9a-f]{32})$/i.exec(value);
    if (match) out[match[1].toLowerCase()] = true;
    return;
  }
  if (Array.isArray(value)) {
    value.forEach(function (item) { v1458ImportCollectDriveRefs_(item, out, depth + 1); });
    return;
  }
  if (value && typeof value === 'object') {
    Object.keys(value).forEach(function (key) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') return;
      v1458ImportCollectDriveRefs_(value[key], out, depth + 1);
    });
  }
}
function v1458ImportValidateStore_(store, availableFileIds) {
  if (!store || typeof store !== 'object' || Array.isArray(store)) throw v1458ImportErr_('IMPORT_STORE_INVALID', 'store.json không có cấu trúc đối tượng V1458.');
  ['meta', 'cols', 'docs', 'auth', 'sessions'].forEach(function (key) {
    if (!store[key] || typeof store[key] !== 'object' || Array.isArray(store[key])) throw v1458ImportErr_('IMPORT_STORE_INVALID', 'Thiếu hoặc sai cấu trúc phần ' + key + ' trong store.json.');
  });
  v1458ImportAssertSafeMap_(store.meta, 'meta');
  v1458ImportAssertSafeMap_(store.cols, 'cols');
  v1458ImportAssertSafeMap_(store.docs, 'docs');
  v1458ImportAssertSafeMap_(store.auth, 'auth');
  v1458ImportAssertSafeMap_(store.sessions, 'sessions');
  if (!/^[0-9a-f]{64}$/i.test(String(store.meta.pepper || ''))) throw v1458ImportErr_('IMPORT_PEPPER_INVALID', 'Không tìm thấy pepper 32 byte của V1458 cũ. Không thể bảo toàn xác minh mật khẩu.');
  Object.keys(store.cols).forEach(function (collection) {
    if (V1458_DB_COLLECTIONS.indexOf(collection) < 0) throw v1458ImportErr_('IMPORT_UNKNOWN_COLLECTION', 'Dữ liệu có bộ sưu tập không nằm trong schema V1458 hiện tại: ' + collection + '.');
    var bucket = store.cols[collection];
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) throw v1458ImportErr_('IMPORT_COLLECTION_INVALID', 'Bộ sưu tập ' + collection + ' không hợp lệ.');
    v1458ImportAssertSafeMap_(bucket, 'cols.' + collection);
    Object.keys(bucket).forEach(function (id) {
      var entry = bucket[id];
      if (!entry || !entry.rec || typeof entry.rec !== 'object' || Array.isArray(entry.rec) || String(entry.rec.id) !== String(id)) {
        throw v1458ImportErr_('IMPORT_RECORD_INVALID', 'Bản ghi ' + collection + '/' + id + ' không hợp lệ hoặc lệch ID.');
      }
      if (entry.ver != null && (!isFinite(Number(entry.ver)) || Number(entry.ver) < 0)) throw v1458ImportErr_('IMPORT_RECORD_VERSION', 'Phiên bản bản ghi ' + collection + '/' + id + ' không hợp lệ.');
    });
  });
  Object.keys(store.docs).forEach(function (key) {
    if (V1458_DB_DOCS.indexOf(key) < 0) throw v1458ImportErr_('IMPORT_UNKNOWN_DOC', 'Dữ liệu có cấu hình không nằm trong schema V1458 hiện tại: ' + key + '.');
    var entry = store.docs[key];
    if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'v')) throw v1458ImportErr_('IMPORT_DOC_INVALID', 'Cấu hình ' + key + ' không hợp lệ.');
  });
  Object.keys(store.auth).forEach(function (id) {
    if (!store.auth[id] || typeof store.auth[id] !== 'object' || Array.isArray(store.auth[id])) throw v1458ImportErr_('IMPORT_AUTH_INVALID', 'Thông tin xác thực tài khoản ' + id + ' không hợp lệ.');
  });
  Object.keys(store.sessions).forEach(function (id) {
    if (!store.sessions[id] || typeof store.sessions[id] !== 'object' || Array.isArray(store.sessions[id])) throw v1458ImportErr_('IMPORT_SESSION_INVALID', 'Phiên đăng nhập ' + id + ' không hợp lệ.');
  });

  var refs = {};
  v1458ImportCollectDriveRefs_(store.cols, refs, 0);
  v1458ImportCollectDriveRefs_(store.docs, refs, 0);
  var missing = Object.keys(refs).filter(function (id) { return !availableFileIds[id]; });
  if (missing.length) throw v1458ImportErr_('IMPORT_FILE_MISSING', 'Thiếu ' + missing.length + ' tệp đính kèm được dữ liệu tham chiếu. Hãy xuất đủ thư mục server/data/files rồi thử lại.');
  return {
    collectionCount: Object.keys(store.cols).length,
    recordCount: Object.keys(store.cols).reduce(function (n, c) { return n + Object.keys(store.cols[c]).length; }, 0),
    documentCount: Object.keys(store.docs).length,
    accountCount: Object.keys(store.auth).length,
    oldSessionCount: Object.keys(store.sessions).length,
    referencedFiles: Object.keys(refs),
    setupPending: Object.keys(store.auth).length === 0
  };
}
/**
 * Inspect a normalized ZIP32 central directory before Utilities.unzip allocates expanded blobs.
 * ZIP64, encrypted and split source archives must first be normalized locally using
 * tools/legacy-import-normalizer.html. This keeps passwords and raw source archives off the server.
 * Conservative limits: 18 MiB compressed, 24 MiB expanded, 2,000 entries and 16 MiB per file.
 * Utilities.unzip still materializes all entry Blobs; this is bounded import, not streaming import.
 * The implementation drops the original archive/temporary byte arrays and only retains the
 * store Blob plus attachment Blob handles; plaintext attachments are decoded one at a time.
 * Apps Script's six-minute execution limit applies; the 3.5-minute soft budget covers the
 * entire preflight, unzip, validation and Drive-copy path, leaving time for rollback.
 */
function v1458ImportPreflightZip_(blob) {
  var bytes = blob.getBytes(), length = bytes.length;
  if (length > V1458_IMPORT_MAX_ZIP_BYTES) throw v1458ImportErr_('IMPORT_ARCHIVE_TOO_LARGE', 'ZIP chuẩn hóa vượt giới hạn 18 MiB của Apps Script importer.');
  if (length < 22) throw v1458ImportErr_('IMPORT_ZIP_INVALID', 'Tệp không có cấu trúc ZIP hợp lệ.');
  function u16(p) { if (p < 0 || p + 2 > length) throw v1458ImportErr_('IMPORT_ZIP_INVALID', 'Metadata ZIP bị cắt cụt.'); return (bytes[p] & 255) | ((bytes[p + 1] & 255) << 8); }
  function u32(p) { if (p < 0 || p + 4 > length) throw v1458ImportErr_('IMPORT_ZIP_INVALID', 'Metadata ZIP bị cắt cụt.'); return ((bytes[p] & 255) + ((bytes[p + 1] & 255) << 8) + ((bytes[p + 2] & 255) << 16) + ((bytes[p + 3] & 255) * 0x1000000)); }
  var eocd = -1, min = Math.max(0, length - 65557);
  for (var p = length - 22; p >= min; p--) if (u32(p) === 0x06054b50) { eocd = p; break; }
  if (eocd < 0) throw v1458ImportErr_('IMPORT_ZIP_INVALID', 'Không tìm thấy mục kết thúc ZIP.');
  var disk = u16(eocd + 4), centralDisk = u16(eocd + 6), diskEntries = u16(eocd + 8), entryCount = u16(eocd + 10);
  var centralSize = u32(eocd + 12), centralOffset = u32(eocd + 16), commentLength = u16(eocd + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== entryCount) throw v1458ImportErr_('IMPORT_ZIP_MULTIDISK', 'ZIP nhiều phần phải được ghép/chuẩn hóa bằng tools/legacy-import-normalizer.html trước khi tải lên Drive.');
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw v1458ImportErr_('IMPORT_ZIP64_UNSUPPORTED', 'Importer chỉ nhận ZIP32 đã chuẩn hóa. Hãy chạy tools/legacy-import-normalizer.html để xử lý ZIP64.');
  if (!entryCount || entryCount > V1458_IMPORT_MAX_ZIP_ENTRIES) throw v1458ImportErr_('IMPORT_ZIP_ENTRY_LIMIT', 'ZIP phải có từ 1 đến ' + V1458_IMPORT_MAX_ZIP_ENTRIES + ' mục sau chuẩn hóa.');
  if (eocd + 22 + commentLength > length || centralOffset + centralSize > eocd || centralOffset + centralSize < centralOffset) throw v1458ImportErr_('IMPORT_ZIP_DIRECTORY_INVALID', 'Thư mục trung tâm ZIP không hợp lệ.');
  var cursor = centralOffset, end = centralOffset + centralSize, expanded = 0;
  for (var i = 0; i < entryCount; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw v1458ImportErr_('IMPORT_ZIP_DIRECTORY_INVALID', 'Mục trong thư mục trung tâm ZIP không hợp lệ.');
    var flags = u16(cursor + 8), method = u16(cursor + 10), compressed = u32(cursor + 20), uncompressed = u32(cursor + 24);
    var nameLength = u16(cursor + 28), extraLength = u16(cursor + 30), fileCommentLength = u16(cursor + 32), startDisk = u16(cursor + 34), localOffset = u32(cursor + 42);
    if (flags & 1) throw v1458ImportErr_('IMPORT_ZIP_ENCRYPTED', 'ZIP nguồn phải được mở và chuẩn hóa bằng tools/legacy-import-normalizer.html trên thiết bị trước khi tải lên Drive.');
    if (method !== 0 && method !== 8) throw v1458ImportErr_('IMPORT_ZIP_METHOD_UNSUPPORTED', 'ZIP dùng phương pháp nén không được hỗ trợ (' + method + ').');
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff || startDisk !== 0) throw v1458ImportErr_('IMPORT_ZIP64_UNSUPPORTED', 'Mục ZIP64 hoặc chia đĩa không được hỗ trợ.');
    if (localOffset >= eocd || !nameLength) throw v1458ImportErr_('IMPORT_ZIP_DIRECTORY_INVALID', 'Đường dẫn mục ZIP không hợp lệ.');
    expanded += uncompressed;
    if (expanded > V1458_IMPORT_MAX_UNZIPPED_BYTES) throw v1458ImportErr_('IMPORT_EXPANSION_TOO_LARGE', 'Tổng dữ liệu sau giải nén vượt giới hạn bộ nhớ an toàn 24 MiB.');
    if (uncompressed > V1458_IMPORT_MAX_SINGLE_FILE_BYTES) throw v1458ImportErr_('IMPORT_SINGLE_FILE_TOO_LARGE', 'Một tệp trong ZIP vượt giới hạn an toàn 16 MiB.');
    cursor += 46 + nameLength + extraLength + fileCommentLength;
    if (cursor > end) throw v1458ImportErr_('IMPORT_ZIP_DIRECTORY_INVALID', 'Metadata mục ZIP vượt ngoài thư mục trung tâm.');
  }
  if (cursor !== end) throw v1458ImportErr_('IMPORT_ZIP_DIRECTORY_INVALID', 'Kích thước thư mục trung tâm ZIP không khớp.');
  return { compressedBytes: length, expandedBytes: expanded, entries: entryCount };
}

function v1458ImportReadArchive_(archiveFileId) {
  var processingStartedAt = Date.now();
  if (typeof V1458Crypto === 'undefined' || !V1458Crypto || !V1458Crypto.openLegacy || !V1458Crypto.isEncryptedText) {
    throw v1458ImportErr_('CRYPTO_MODULE_REQUIRED', 'Thiếu module AES-256-GCM đã build và kiểm thử.');
  }
  if (!PropertiesService.getScriptProperties().getProperty(V1458_DB_DATA_KEY_PROPERTY)) {
    throw v1458ImportErr_('DATA_KEY_REQUIRED', 'Thiếu V1458_DATA_KEY. Hãy cấu hình đúng BALANG_DATA_KEY của máy chủ V1458 cũ.');
  }
  var archive;
  try { archive = DriveApp.getFileById(String(archiveFileId || '').trim()); }
  catch (e) { throw v1458ImportErr_('IMPORT_ARCHIVE_NOT_FOUND', 'Không truy cập được tệp ZIP di trú trên Google Drive.'); }
  if (!DriveApp.Access || typeof archive.getSharingAccess !== 'function' || archive.getSharingAccess() !== DriveApp.Access.PRIVATE) {
    throw v1458ImportErr_('IMPORT_ARCHIVE_NOT_PRIVATE', 'Tệp ZIP di trú phải được đặt ở chế độ riêng tư trên Google Drive.');
  }
  if (archive.getSize() > V1458_IMPORT_MAX_ZIP_BYTES) throw v1458ImportErr_('IMPORT_ARCHIVE_TOO_LARGE', 'ZIP chuẩn hóa vượt giới hạn 18 MiB của Apps Script importer.');
  var archiveName = archive.getName();
  var zipBlob = archive.getBlob();
  var zipManifest = v1458ImportPreflightZip_(zipBlob); // Reject oversized expansion before Utilities.unzip allocates entry blobs.
  if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách xử lý an toàn trước khi giải nén. Hãy chia nhỏ dữ liệu di trú.');
  var entries;
  try { entries = Utilities.unzip(zipBlob); }
  catch (e) { zipBlob = null; throw v1458ImportErr_('IMPORT_ZIP_INVALID', 'Không giải nén được ZIP chuẩn hóa. Hãy chạy lại tools/legacy-import-normalizer.html và giữ các đường dẫn server/data/.'); }
  zipBlob = null; // Release the original ZIP Blob after Utilities.unzip returns its entry Blobs.
  if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Bước giải nén đã vượt ngân sách xử lý an toàn. Hãy chia nhỏ dữ liệu di trú trước khi nhập.');
  if (!Array.isArray(entries) || !entries.length || entries.length !== zipManifest.entries) throw v1458ImportErr_('IMPORT_ZIP_EMPTY', 'Số mục ZIP sau giải nén không khớp thư mục trung tâm đã kiểm tra.');
  var totalBytes = 0, storeBlobs = [], fileBlobs = {};
  for (var entryIndex = 0; entryIndex < entries.length; entryIndex++) {
    if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách kiểm tra ZIP an toàn. Hãy chia nhỏ dữ liệu di trú.');
    var blob = entries[entryIndex];
    var name = v1458ImportEntryName_(blob);
    if (/\/$/.test(name)) continue;
    var rawBytes = blob.getBytes(), size = rawBytes.length;
    rawBytes = null; // Drop the temporary byte copy before inspecting the next item.
    totalBytes += size;
    if (totalBytes > V1458_IMPORT_MAX_UNZIPPED_BYTES) throw v1458ImportErr_('IMPORT_EXPANSION_TOO_LARGE', 'Tổng dữ liệu thực sau giải nén vượt giới hạn bộ nhớ an toàn 24 MiB.');
    if (size > V1458_IMPORT_MAX_SINGLE_FILE_BYTES) throw v1458ImportErr_('IMPORT_SINGLE_FILE_TOO_LARGE', 'Một tệp thực tế trong ZIP vượt giới hạn an toàn 16 MiB.');
    if (v1458ImportIsStorePath_(name)) storeBlobs.push(blob);
    var id = v1458ImportFileIdFromPath_(name);
    if (id) {
      if (fileBlobs[id]) throw v1458ImportErr_('IMPORT_DUPLICATE_FILE', 'ZIP chứa tệp trùng mã ' + id + '.');
      fileBlobs[id] = blob;
    } else if (!v1458ImportIsStorePath_(name)) {
      throw v1458ImportErr_('IMPORT_UNEXPECTED_FILE', 'ZIP chứa tệp ngoài định dạng V1458 được phép: ' + name + '. Hãy tạo lại ZIP bằng công cụ chuẩn hóa chính thức.');
    }
  }
  entries = null; // Keep only the one store Blob and referenced attachment Blob handles.
  if (storeBlobs.length !== 1) throw v1458ImportErr_('IMPORT_STORE_COUNT', 'ZIP phải chứa đúng một tệp server/data/store.json ở thư mục dữ liệu chính. Hãy dùng công cụ chuẩn hóa nếu archive có cấu trúc khác.');
  var storeBlob = storeBlobs[0];
  storeBlobs = null;
  var encryptedStore = storeBlob.getDataAsString('UTF-8');
  storeBlob = null;
  if (!V1458Crypto.isEncryptedText(encryptedStore)) throw v1458ImportErr_('IMPORT_STORE_NOT_ENCRYPTED', 'store.json chưa được mã hóa AES-256-GCM. Không nhập dữ liệu dạng văn bản thường.');
  var clearStore;
  try { clearStore = V1458Crypto.openLegacy(encryptedStore); }
  catch (e) { throw v1458ImportErr_('IMPORT_STORE_DECRYPT_FAILED', 'Không giải mã được store.json. Hãy kiểm tra V1458_DATA_KEY có đúng BALANG_DATA_KEY của máy chủ cũ hay không.'); }
  var store;
  try { store = JSON.parse(clearStore); }
  catch (e) { throw v1458ImportErr_('IMPORT_STORE_JSON_INVALID', 'Nội dung store.json sau giải mã không phải JSON hợp lệ.'); }
  clearStore = null; // Release the decrypted JSON text; retain only the parsed, validated object.
  var props = PropertiesService.getScriptProperties();
  var existingPepper = props.getProperty(V1458_DB_PEPPER_PROPERTY);
  if (existingPepper && existingPepper !== String(store && store.meta && store.meta.pepper || '')) {
    throw v1458ImportErr_('IMPORT_PEPPER_MISMATCH', 'V1458_PEPPER đang cấu hình khác pepper trong kho cũ. Dừng để không làm sai mật khẩu tài khoản.');
  }
  var summary = v1458ImportValidateStore_(store, fileBlobs);
  if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách kiểm tra cấu trúc dữ liệu an toàn. Hãy chia nhỏ dữ liệu di trú.');
  // Release unreferenced ZIP attachment Blobs before any decryption/Drive work.
  // Legacy stores can contain orphan files; they are not reachable from records and
  // must not inflate the importer heap or be copied into the new Drive folder.
  var referencedFileBlobs = Object.create(null);
  summary.referencedFiles.forEach(function (id) {
    if (!fileBlobs[id]) throw v1458ImportErr_('IMPORT_FILE_MISSING', 'Thiếu tệp đính kèm được tham chiếu: ' + id + '.');
    referencedFileBlobs[id] = fileBlobs[id];
  });
  fileBlobs = referencedFileBlobs;
  // Verify one encrypted attachment at a time and immediately discard plaintext.
  // Keep only the encrypted source Blob references for the later copy pass.
  summary.referencedFiles.forEach(function (id) {
    if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách kiểm tra mã hóa an toàn. Hãy chia nhỏ dữ liệu di trú.');
    var cipher = fileBlobs[id].getDataAsString('UTF-8');
    if (!V1458Crypto.isEncryptedText(cipher)) throw v1458ImportErr_('IMPORT_FILE_NOT_ENCRYPTED', 'Tệp đính kèm ' + id + ' chưa được mã hóa AES-256-GCM. Không nhập tệp dạng rõ.');
    var verificationPlaintext;
    try { verificationPlaintext = V1458Crypto.openLegacy(cipher); }
    catch (e) { throw v1458ImportErr_('IMPORT_FILE_DECRYPT_FAILED', 'Không giải mã được tệp đính kèm ' + id + '. Kiểm tra đúng khóa dữ liệu cũ.'); }
    verificationPlaintext = null; cipher = null;
  });
  if (Date.now() - processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách kiểm tra dữ liệu an toàn. Hãy chia nhỏ dữ liệu di trú.');
  return { sourceFileName: archiveName, store: store, summary: summary, fileBlobs: fileBlobs, processingStartedAt: processingStartedAt };
}

/** Preview only. Run from the Apps Script editor; does not create sheets/files or alter data. */
function v1458XemTruocDiTruDuLieuCu(archiveFileId) {
  var parsed = v1458ImportReadArchive_(archiveFileId);
  var props = PropertiesService.getScriptProperties();
  var key = String(props.getProperty(V1458_DB_DATA_KEY_PROPERTY) || '');
  if (!key) throw v1458ImportErr_('DATA_KEY_REQUIRED', 'Hãy cấu hình V1458_DATA_KEY bằng đúng BALANG_DATA_KEY của hệ thống cũ trước khi xem trước.');
  var spreadsheet = v1458DbSpreadsheet_(), sheet = spreadsheet.getSheetByName(V1458_DB_SHEET_NAME);
  if (!sheet || sheet.getLastRow() > 1) throw v1458ImportErr_('IMPORT_TARGET_NOT_EMPTY', 'Bảng V1458_STORE đích phải đã khởi tạo và chưa có dữ liệu.');
  return {
    ok: true,
    sourceFile: parsed.sourceFileName,
    targetSpreadsheetId: spreadsheet.getId(),
    summary: {
      collections: parsed.summary.collectionCount,
      records: parsed.summary.recordCount,
      documents: parsed.summary.documentCount,
      accounts: parsed.summary.accountCount,
      previousSessionsToInvalidate: parsed.summary.oldSessionCount,
      attachments: parsed.summary.referencedFiles.length,
      setupPending: parsed.summary.setupPending
    },
    dataKeyDecryptsStoreAndAttachments: true,
    pepperMatchesConfiguredProperty: !!(props.getProperty(V1458_DB_PEPPER_PROPERTY) === String(parsed.store.meta.pepper || '')),
    note: 'Chỉ xem trước; chưa ghi dữ liệu, tạo tệp mới hoặc thay đổi tài khoản.'
  };
}

/**
 * Imports a legacy encrypted backup into a fresh, empty V1458 Sheets store.
 * This function is intentionally NOT exposed through HTTP. Run in the Apps Script editor.
 */
function v1458NhapDuLieuCuTuZip(archiveFileId, confirmation) {
  if (String(confirmation || '') !== V1458_IMPORT_CONFIRM_TEXT) throw v1458ImportErr_('IMPORT_CONFIRM_REQUIRED', 'Cần truyền đúng chuỗi xác nhận IMPORT_V1458_DATA khi chạy thủ công.');
  var parsed = v1458ImportReadArchive_(archiveFileId);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(V1458_DB_DATA_KEY_PROPERTY)) throw v1458ImportErr_('DATA_KEY_REQUIRED', 'Thiếu V1458_DATA_KEY.');
  var sheet = v1458DbSpreadsheet_().getSheetByName(V1458_DB_SHEET_NAME);
  if (!sheet || sheet.getLastRow() > 1) throw v1458ImportErr_('IMPORT_TARGET_NOT_EMPTY', 'Bảng V1458_STORE đích không trống. Không được nhập chồng dữ liệu.');
  var importPepper = String(parsed.store.meta.pepper || '');
  var existingPepper = props.getProperty(V1458_DB_PEPPER_PROPERTY);
  if (existingPepper && existingPepper !== importPepper) throw v1458ImportErr_('IMPORT_PEPPER_MISMATCH', 'V1458_PEPPER không khớp dữ liệu cũ.');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(V1458_DB_LOCK_WAIT_MS)) throw v1458ImportErr_('DATABASE_BUSY', 'Database đang được thao tác. Hãy thử lại.');
  var createdIds = [], createdFiles = [], folder = null, imported = false, pepperWritten = false;
  try {
    V1458_DB_LOCK_HELD = true;
    if (sheet.getLastRow() > 1) throw v1458ImportErr_('IMPORT_TARGET_NOT_EMPTY', 'Có dữ liệu mới phát sinh trong bảng đích. Đã dừng để tránh ghi đè.');
    props.setProperty(V1458_DB_PEPPER_PROPERTY, importPepper);
    pepperWritten = true;
    folder = v1458DriveFilesFolder_();
    parsed.summary.referencedFiles.forEach(function (id) {
      if (Date.now() - parsed.processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã chạm ngân sách thời gian an toàn 3,5 phút. Hệ thống dừng trước giới hạn cứng Apps Script và hoàn tác phần đã tạo; hãy chia dữ liệu thành các bộ nhỏ hơn.');
      var existing = folder.getFilesByName(id);
      if (existing.hasNext()) throw v1458ImportErr_('IMPORT_FILE_EXISTS', 'Thư mục Drive đích đã có tệp ' + id + '. Không ghi đè tệp hiện có.');
      var sourceBlob = parsed.fileBlobs[id];
      if (!sourceBlob) throw v1458ImportErr_('IMPORT_FILE_MISSING', 'Thiếu Blob nguồn của tệp đính kèm ' + id + '.');
      var cipher = sourceBlob.getDataAsString('UTF-8');
      sourceBlob = null;
      delete parsed.fileBlobs[id]; // Release each source ZIP Blob as soon as its encrypted payload is read.
      var plain = V1458Crypto.openLegacy(cipher);
      var encrypted = V1458Crypto.seal(plain, V1458_DRIVE_FILE_AAD_PREFIX + id);
      // Drop per-file plaintext references before creating/processing the next attachment.
      plain = null; cipher = null;
      var createdFile = folder.createFile(Utilities.newBlob(encrypted, 'text/plain', id));
      encrypted = null;
      if (!createdFile || typeof createdFile.setTrashed !== 'function') throw v1458ImportErr_('IMPORT_FILE_CREATE_FAILED', 'Không xác nhận được tệp Drive vừa tạo: ' + id + '.');
      createdFiles.push(createdFile);
      createdIds.push(id);
    });
    parsed.fileBlobs = {}; // All source attachment Blob handles have been consumed and released.
    if (Date.now() - parsed.processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách thời gian an toàn trước khi ghi kho dữ liệu. Đã dừng để hoàn tác các tệp vừa tạo.');

    S = v1458DbLoad_();
    var source = parsed.store;
    // Move the already-validated object graph into S instead of JSON-cloning it.
    // This avoids a second full copy of a large legacy store in the GAS heap.
    S.meta = source.meta;
    S.cols = source.cols;
    S.docs = source.docs;
    S.auth = source.auth;
    S.meta.pepper = importPepper;
    S.meta.setupKey = String(source.meta.setupKey || '');
    S.meta.legacyImportedAt = new Date().toISOString();
    S.meta.legacyImportSource = 'V1458_NODE_AES_256_GCM';
    S.meta.legacySessionsInvalidated = true;
    // Old same-origin HttpOnly cookie sessions cannot be reused by the GitHub Pages client.
    // All accounts must authenticate again after cutover.
    S.sessions = {};
    S.meta.rev = (Number(source.meta.rev) || 0) + 1;
    if (!S.meta.labelsMigrated) S.meta.labelsMigrated = false;
    parsed.store = null; source = null; // S now owns the sole reference to the imported data graph.
    colPut('auditLog', {
      id: 'AUD-IMPORT-' + Date.now(),
      time: new Date().toISOString(),
      actor: 'V1458 migration', actorAccountId: '', role: 'Hệ thống',
      action: 'Nhập dữ liệu V1458 sang Google Sheets/Drive',
      target: 'Toàn bộ kho dữ liệu và ' + createdIds.length + ' tệp đính kèm',
      reason: 'Nhập từ bản sao lưu AES-256-GCM; vô hiệu hóa các phiên đăng nhập cũ.'
    }, 'V1458 migration');
    dirty = true;
    if (Date.now() - parsed.processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS) throw v1458ImportErr_('IMPORT_TIME_BUDGET', 'Đã hết ngân sách an toàn trước khi ghi Sheets. Các tệp Drive mới và thay đổi tạm sẽ được hoàn tác.');
    v1458DbCommit_();
    imported = true;
    return {
      ok: true,
      collections: parsed.summary.collectionCount,
      records: parsed.summary.recordCount,
      documents: parsed.summary.documentCount,
      accounts: parsed.summary.accountCount,
      attachments: createdIds.length,
      previousSessionsInvalidated: parsed.summary.oldSessionCount,
      spreadsheetId: v1458DbSpreadsheet_().getId(),
      note: 'Đã nhập dữ liệu mã hóa. Tất cả tài khoản phải đăng nhập lại và liên kết TOTP; giữ nguyên bản ZIP nguồn ngoại tuyến.'
    };
  } catch (error) {
    if (!imported) {
      var rollbackErrors = [];
      createdFiles.forEach(function (file) {
        try { file.setTrashed(true); } catch (fileRollbackError) { rollbackErrors.push('Drive file: ' + String(fileRollbackError)); }
      });
      // The destination was verified empty before import. If a Sheets write failed part-way,
      // remove only data rows and retain the existing validated header row for a safe retry.
      try {
        var lastRowAfterFailure = sheet.getLastRow();
        if (lastRowAfterFailure > 1) sheet.getRange(2, 1, lastRowAfterFailure - 1, V1458_DB_HEADERS.length).clearContent();
        SpreadsheetApp.flush();
      } catch (sheetRollbackError) { rollbackErrors.push('Sheets rows: ' + String(sheetRollbackError)); }
      if (pepperWritten && !existingPepper) {
        try { props.deleteProperty(V1458_DB_PEPPER_PROPERTY); }
        catch (pepperRollbackError) { rollbackErrors.push('Script Properties: ' + String(pepperRollbackError)); }
      } else if (pepperWritten && existingPepper !== importPepper) {
        try { props.setProperty(V1458_DB_PEPPER_PROPERTY, String(existingPepper)); }
        catch (pepperRollbackError2) { rollbackErrors.push('Script Properties: ' + String(pepperRollbackError2)); }
      }
      if (rollbackErrors.length) {
        var rollbackFailure = v1458ImportErr_('IMPORT_ROLLBACK_FAILED', 'Di trú thất bại (' + String(error && error.message || error) + ') và không thể hoàn tác hoàn toàn: ' + rollbackErrors.join('; ') + '. Dừng triển khai và giữ nguyên tệp ZIP nguồn để phục hồi thủ công.');
        rollbackFailure.originalCode = error && error.code ? String(error.code) : 'IMPORT_ERROR';
        throw rollbackFailure;
      }
    }
    throw error;
  } finally {
    S = null; dirty = false; V1458_DB_BASE_RECORDS = {};
    V1458_DB_LOCK_HELD = false;
    lock.releaseLock();
  }
}

/** Issue the first TOTP enrollment code to the existing active Bí thư after identity verification. */
function v1458CapMaXacThucDauTienChoBiThu(username, identityVerified) {
  if (identityVerified !== true) throw v1458ImportErr_('IDENTITY_CHECK_REQUIRED', 'Cần xác nhận đã trực tiếp đối chiếu danh tính Bí thư trước khi cấp mã.');
  return v1458DbWithTransaction(function () {
    var id = authFindByUser(username), account = id ? colGet('accounts', id) : null;
    if (!id || !account || account.rec.role !== 'Bí thư' || account.rec.status !== 'Đang hoạt động') {
      throw v1458ImportErr_('ADMIN_ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản Bí thư đang hoạt động.');
    }
    var auth = S.auth[id];
    if (!auth) throw v1458ImportErr_('AUTH_RECORD_MISSING', 'Tài khoản Bí thư chưa có dữ liệu xác thực.');
    if (auth.totpSecret) throw v1458ImportErr_('TOTP_ALREADY_ENABLED', 'Tài khoản Bí thư đã liên kết ứng dụng xác thực.');
    var issued = issueTotpEnrollmentCode(id, 'Apps Script project owner');
    accountSecurityAudit('Cấp mã liên kết xác minh hai bước đầu tiên sau di trú', account.rec,
      'Chủ sở hữu dự án Apps Script xác nhận đã trực tiếp xác minh đúng người nhận mã.');
    return { ok: true, code: issued.code, expiresAt: issued.expiresAt, expiresInMinutes: 60,
      note: 'Chỉ giao trực tiếp cho Bí thư đã được xác minh. Mã chỉ dùng một lần.' };
  });
}
