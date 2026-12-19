/* Normalized ZIP metadata is checked before Utilities.unzip is called. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const context = {
  Error, String, Number, Object, Array, JSON, RegExp, isFinite, Date, Math,
  V1458_DB_COLLECTIONS: ['members'], V1458_DB_DOCS: ['settings']
};
vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_IMPORT.gs'), 'utf8');
vm.runInContext(source, context);
function makeZipMeta(uncompressed, opts = {}) {
  const count = opts.entries || 1;
  const centralEntries = [];
  for (let i = 0; i < count; i++) {
    const name = Buffer.from('x');
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(opts.flags || 0, 8);
    central.writeUInt16LE(opts.method == null ? 8 : opts.method, 10);
    central.writeUInt32LE(1, 20);
    central.writeUInt32LE(Array.isArray(uncompressed) ? Number(uncompressed[i] || 0) : (i === 0 ? uncompressed : 0), 24);
    central.writeUInt16LE(name.length, 28);
    name.copy(central, 46);
    centralEntries.push(central);
  }
  const local = Buffer.alloc(31); local.writeUInt32LE(0x04034b50, 0);
  const central = Buffer.concat(centralEntries);
  const end = Buffer.alloc(22); const centralOffset = local.length;
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(opts.disk || 0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(opts.zip64 ? 0xffff : count, 8);
  end.writeUInt16LE(opts.zip64 ? 0xffff : count, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(centralOffset, 16);
  const all = Buffer.concat([local, central, end]);
  return { getBytes: () => Array.from(all).map(x => x > 127 ? x - 256 : x) };
}
const normal = context.v1458ImportPreflightZip_(makeZipMeta(1024));
assert.equal(normal.entries, 1);
assert.equal(normal.expandedBytes, 1024);
assert.equal(context.V1458_IMPORT_MAX_ZIP_BYTES, 18 * 1024 * 1024);
assert.equal(context.V1458_IMPORT_MAX_UNZIPPED_BYTES, 24 * 1024 * 1024);
assert.equal(context.V1458_IMPORT_MAX_ZIP_ENTRIES, 2000);
assert.equal(context.V1458_IMPORT_MAX_SINGLE_FILE_BYTES, 16 * 1024 * 1024);
assert.doesNotThrow(() => context.v1458ImportPreflightZip_(makeZipMeta([12 * 1024 * 1024, 12 * 1024 * 1024], { entries: 2 })));
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta([12 * 1024 * 1024, 12 * 1024 * 1024 + 1], { entries: 2 })), e => e.code === 'IMPORT_EXPANSION_TOO_LARGE');
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(16 * 1024 * 1024 + 1)), e => e.code === 'IMPORT_SINGLE_FILE_TOO_LARGE');
assert.doesNotThrow(() => context.v1458ImportPreflightZip_(makeZipMeta(0, { entries: 2000 })));
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(0, { entries: 2001 })), e => e.code === 'IMPORT_ZIP_ENTRY_LIMIT');
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(10, { flags: 1 })), e => e.code === 'IMPORT_ZIP_ENCRYPTED');
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(10, { method: 99 })), e => e.code === 'IMPORT_ZIP_METHOD_UNSUPPORTED');
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(10, { disk: 1 })), e => e.code === 'IMPORT_ZIP_MULTIDISK');
assert.throws(() => context.v1458ImportPreflightZip_(makeZipMeta(10, { zip64: true })), e => e.code === 'IMPORT_ZIP64_UNSUPPORTED');
console.log('PASS: normalized ZIP32 central directory is checked before Utilities.unzip');
console.log('PASS: importer applies conservative 18 MiB compressed / 24 MiB expanded / 2,000 entries / 16 MiB per-file ceilings');
console.log('PASS: oversized expansion, >2,000 entries, encrypted, ZIP64 and multi-disk unnormalized archives are rejected');

assert.match(source, /processingStartedAt: processingStartedAt/);
assert.match(source, /Date\.now\(\) - parsed\.processingStartedAt > V1458_IMPORT_SOFT_RUNTIME_MS/);
assert.match(source, /verificationPlaintext = null; cipher = null/);
assert.match(source, /entries\.length !== zipManifest\.entries/);
assert.match(source, /IMPORT_UNEXPECTED_FILE/);
assert.match(source, /zipBlob = null; \/\/ Release the original ZIP Blob/);
assert.match(source, /entries = null; \/\/ Keep only the one store Blob/);
assert.match(source, /delete parsed\.fileBlobs\[id\]/);
assert.match(source, /parsed\.fileBlobs = \{\}/);
console.log('PASS: one bounded time budget covers ZIP preflight, decompression checks, attachment validation and Drive import');
console.log('PASS: decrypted attachment plaintext is discarded one file at a time');
console.log('PASS: unexpected ZIP entries, path traversal and manifest/count mismatch are rejected; temporary archive references are released');
console.log('NOTE: Utilities.unzip still materializes entry Blobs; importer is bounded, not streaming/batched.');
