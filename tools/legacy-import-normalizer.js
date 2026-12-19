/*
 * V1458 legacy archive normalizer.
 * Browser-only: ZIP passwords and archive contents remain on the user's device.
 * zip.js is injected by the standalone HTML tool; this file has no runtime dependency.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.V1458LegacyZipNormalizer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LIMITS = Object.freeze({
    maxSourceBytes: 250 * 1024 * 1024,
    maxExpandedBytes: 24 * 1024 * 1024,
    maxEntries: 2000,
    maxSingleFileBytes: 16 * 1024 * 1024,
    maxNormalizedZipBytes: 18 * 1024 * 1024
  });

  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    throw error;
  }

  function safeName(value) {
    let name = String(value || '').replace(/\\/g, '/');
    // ZIP tools on Windows may prefix entries with harmless ./; normalize it before validation.
    while (name.startsWith('./')) name = name.slice(2);
    const parts = name.split('/');
    if (!name || name.charAt(0) === '/' || /^[a-z]:/i.test(name) || /[\u0000-\u001f]/.test(name) ||
        parts.some((part, index) => part === '..' || part === '.' || (part === '' && index !== parts.length - 1))) {
      fail('UNSAFE_PATH', 'ZIP chứa đường dẫn rỗng, tuyệt đối, có ký tự điều khiển hoặc thoát khỏi thư mục dữ liệu.');
    }
    return name;
  }

  function classifyEntryPath(value) {
    const name = safeName(value);
    if (/^(?:server\/)?data\/store\.json$/i.test(name)) {
      return { kind: 'store', name };
    }
    const match = /^(?:server\/)?data\/files\/([0-9a-f]{32})$/i.exec(name);
    if (match) return { kind: 'attachment', id: match[1].toLowerCase(), name };
    return { kind: 'ignore', name };
  }

  function getSourceVolumes(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) fail('NO_FILES', 'Chưa chọn tệp ZIP.');
    const totalBytes = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > LIMITS.maxSourceBytes) {
      fail('SOURCE_TOO_LARGE', 'Tổng dung lượng ZIP nguồn vượt ngưỡng an toàn 250 MiB.');
    }
    if (files.length === 1 && /\.zip$/i.test(files[0].name || '')) return { files, totalBytes, split: false };

    // WinZip-style split archive: archive.z01, archive.z02, ..., archive.zip.
    const classic = files.map(file => {
      const name = String(file.name || '');
      let match = /^(.*)\.z(\d{2,})$/i.exec(name);
      if (match) return { file, base: match[1].toLowerCase(), part: Number(match[2]), final: false, style: 'z' };
      match = /^(.*)\.zip$/i.exec(name);
      if (match) return { file, base: match[1].toLowerCase(), part: null, final: true, style: 'z' };
      return null;
    });
    if (classic.every(Boolean) && classic.every(item => item.style === 'z') && classic.every(item => item.base === classic[0].base)) {
      const finals = classic.filter(item => item.final);
      const parts = classic.filter(item => !item.final).sort((a, b) => a.part - b.part);
      if (finals.length !== 1 || !parts.length || parts.some((item, index) => item.part !== index + 1)) {
        fail('SPLIT_SEQUENCE_INVALID', 'Các phần ZIP .z01, .z02… phải liên tục từ 01 và có đúng một tệp .zip cuối cùng.');
      }
      return { files: parts.map(item => item.file).concat(finals[0].file), totalBytes, split: true };
    }

    // Numbered split archive: archive.zip.001, archive.zip.002, ...
    const numbered = files.map(file => {
      const match = /^(.*\.zip)\.(\d{3,})$/i.exec(String(file.name || ''));
      return match ? { file, base: match[1].toLowerCase(), part: Number(match[2]) } : null;
    });
    if (numbered.every(Boolean) && numbered.every(item => item.base === numbered[0].base)) {
      const parts = numbered.sort((a, b) => a.part - b.part);
      if (parts.some((item, index) => item.part !== index + 1)) {
        fail('SPLIT_SEQUENCE_INVALID', 'Các phần ZIP .001, .002… phải liên tục, không được thiếu số thứ tự.');
      }
      return { files: parts.map(item => item.file), totalBytes, split: true };
    }

    fail('SPLIT_SELECTION_INVALID', 'Không nhận diện được bộ ZIP. Chọn một tệp .zip hoặc chọn đầy đủ một bộ .z01… .zip / .zip.001… cùng lúc.');
  }

  function inspectEntries(entries) {
    if (!Array.isArray(entries) || entries.length < 1) fail('EMPTY_ARCHIVE', 'ZIP không chứa mục dữ liệu.');
    if (entries.length > LIMITS.maxEntries) fail('ENTRY_LIMIT', 'ZIP có hơn 2.000 mục; dừng trước khi giải nén.');
    let expanded = 0;
    let storeCount = 0;
    const attachments = new Set();
    const selected = [];
    for (const entry of entries) {
      const info = classifyEntryPath(entry.filename || entry.name || '');
      const size = Number(entry.uncompressedSize || 0);
      if (!Number.isFinite(size) || size < 0) fail('SIZE_INVALID', 'ZIP có metadata dung lượng không hợp lệ.');
      expanded += size;
      if (expanded > LIMITS.maxExpandedBytes) fail('EXPANSION_TOO_LARGE', 'Dữ liệu sau giải nén vượt 24 MiB.');
      if (size > LIMITS.maxSingleFileBytes) fail('SINGLE_FILE_TOO_LARGE', 'Một tệp trong ZIP vượt 16 MiB.');
      if (entry.directory || /\/$/.test(info.name)) continue;
      if (info.kind === 'store') {
        storeCount++;
        selected.push({ entry, info, size });
      } else if (info.kind === 'attachment') {
        if (attachments.has(info.id)) fail('DUPLICATE_ATTACHMENT', 'ZIP có mã tệp đính kèm trùng lặp: ' + info.id + '.');
        attachments.add(info.id);
        selected.push({ entry, info, size });
      }
    }
    if (storeCount !== 1) fail('STORE_COUNT', 'ZIP phải có đúng một tệp server/data/store.json.');
    if (selected.length > LIMITS.maxEntries) fail('ENTRY_LIMIT', 'Số tệp dữ liệu cần di trú vượt 2.000 mục.');
    return { selected, entryCount: entries.length, expandedBytes: expanded, attachmentCount: attachments.size };
  }

  async function normalize(options) {
    const opts = options || {};
    const zip = opts.zip;
    if (!zip || !zip.ZipReader || !zip.BlobReader || !zip.BlobWriter || !zip.ZipWriter) {
      fail('ZIP_LIBRARY_MISSING', 'Không tải được thư viện ZIP cục bộ. Hãy tải lại trang GitHub Pages hoặc kiểm tra phiên bản triển khai.');
    }
    const source = getSourceVolumes(opts.files);
    const readers = source.files.map(file => new zip.BlobReader(file));
    const inputReader = source.split ? new zip.SplitDataReader(readers) : readers[0];
    let password = String(opts.password || '');
    const readOptions = {
      strictness: 'strict',
      checkCrc32: true,
      checkAuthenticationCode: true,
      checkOverlappingEntry: true,
      useWebWorkers: false
    };
    if (password) readOptions.password = password;

    let zipReader;
    try {
      zipReader = new zip.ZipReader(inputReader, readOptions);
      const entries = await zipReader.getEntries({ strictness: 'strict', filenameValidation: 'strict' });
      const manifest = inspectEntries(entries);
      if (typeof opts.onProgress === 'function') opts.onProgress({ phase: 'extract', current: 0, total: manifest.selected.length, message: 'Đã kiểm tra metadata. Đang xác minh CRC/mật khẩu và đọc từng tệp dữ liệu…' });

      const blobWriter = new zip.BlobWriter('application/zip');
      const output = new zip.ZipWriter(blobWriter, { zip64: false, level: 6, useWebWorkers: false });
      let actualExpanded = 0;
      for (let index = 0; index < manifest.selected.length; index++) {
        const item = manifest.selected[index];
        // Sequential extraction avoids multiplying archive memory with concurrent zip-bomb payloads.
        const blob = await item.entry.getData(new zip.BlobWriter('application/octet-stream'), readOptions);
        const actualSize = Number(blob && blob.size);
        if (!Number.isFinite(actualSize) || actualSize < 0) fail('ENTRY_READ_FAILED', 'Không xác minh được dung lượng thực của một tệp dữ liệu.');
        actualExpanded += actualSize;
        if (actualExpanded > LIMITS.maxExpandedBytes) fail('EXPANSION_TOO_LARGE', 'Dung lượng thực sau giải nén vượt 24 MiB.');
        await output.add(item.info.name, new zip.BlobReader(blob), { zip64: false, level: 6 });
        if (typeof opts.onProgress === 'function') opts.onProgress({ phase: 'extract', current: index + 1, total: manifest.selected.length, message: 'Đã xác minh ' + (index + 1) + '/' + manifest.selected.length + ' tệp.' });
      }
      const normalizedBlob = await output.close();
      if (!normalizedBlob || !Number.isFinite(normalizedBlob.size)) fail('OUTPUT_INVALID', 'Không tạo được ZIP chuẩn hóa.');
      if (normalizedBlob.size > LIMITS.maxNormalizedZipBytes) fail('NORMALIZED_TOO_LARGE', 'ZIP sau chuẩn hóa vượt 18 MiB, vượt ngưỡng an toàn hiện tại của Apps Script importer.');
      return {
        blob: normalizedBlob,
        sourceBytes: source.totalBytes,
        sourceParts: source.files.length,
        splitSource: source.split,
        sourceEntryCount: manifest.entryCount,
        selectedEntries: manifest.selected.length,
        expandedBytes: actualExpanded,
        attachmentCount: manifest.attachmentCount,
        outputBytes: normalizedBlob.size,
        outputName: 'V1458_LEGACY_IMPORT_NORMALIZED.zip'
      };
    } catch (error) {
      if (error && /password|decrypt|authentication|ERR_INVALID_PASSWORD/i.test(String(error.message || error))) {
        const wrapped = new Error('Không mở được ZIP. Hãy kiểm tra mật khẩu hoặc tình trạng hỏng của tệp. Mật khẩu không được gửi lên máy chủ.');
        wrapped.code = 'PASSWORD_OR_ARCHIVE_INVALID';
        throw wrapped;
      }
      throw error;
    } finally {
      // Drop the normalizer's own password references before releasing the reader.
      // zip.js may keep internal transient state until close() completes.
      readOptions.password = '';
      password = '';
      if (zipReader && typeof zipReader.close === 'function') {
        try { await zipReader.close(); } catch (_) {}
      }
    }
  }

  return Object.freeze({ LIMITS, safeName, classifyEntryPath, getSourceVolumes, inspectEntries, normalize });
});
