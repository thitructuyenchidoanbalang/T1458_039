/* Contract tests for ZIP64/password/split archive normalization; real zip.js smoke test is browser-only. */
'use strict';
const assert = require('node:assert/strict');
const normalizer = require('../tools/legacy-import-normalizer.js');

const f = (name, size = 100) => ({ name, size });
const splitA = normalizer.getSourceVolumes([f('old.z02'), f('old.zip'), f('old.z01')]);
assert.equal(splitA.split, true);
assert.deepEqual(splitA.files.map(x => x.name), ['old.z01', 'old.z02', 'old.zip']);
const splitB = normalizer.getSourceVolumes([f('old.zip.002'), f('old.zip.001')]);
assert.deepEqual(splitB.files.map(x => x.name), ['old.zip.001', 'old.zip.002']);
assert.throws(() => normalizer.getSourceVolumes([f('old.z01'), f('old.z03'), f('old.zip')]), e => e.code === 'SPLIT_SEQUENCE_INVALID');
assert.throws(() => normalizer.safeName('../../outside'), e => e.code === 'UNSAFE_PATH');
assert.throws(() => normalizer.safeName('/absolute/path'), e => e.code === 'UNSAFE_PATH');
assert.equal(normalizer.classifyEntryPath('server/data/store.json').kind, 'store');
assert.equal(normalizer.classifyEntryPath('data/store.json').kind, 'store');
assert.equal(normalizer.classifyEntryPath('server/data/files/0123456789abcdef0123456789abcdef').kind, 'attachment');
assert.equal(normalizer.classifyEntryPath('export/server/data/store.json').kind, 'ignore');
assert.equal(normalizer.classifyEntryPath('export/server/data/files/0123456789abcdef0123456789abcdef').kind, 'ignore');
assert.throws(() => normalizer.safeName('server/./data/store.json'), e => e.code === 'UNSAFE_PATH');
assert.throws(() => normalizer.safeName('server/data/\u0000store.json'), e => e.code === 'UNSAFE_PATH');

const entries = [
  { filename: 'server/data/store.json', uncompressedSize: 900, directory: false },
  { filename: 'server/data/files/0123456789abcdef0123456789abcdef', uncompressedSize: 300, directory: false },
  { filename: 'notes.txt', uncompressedSize: 25, directory: false }
];
const manifest = normalizer.inspectEntries(entries);
assert.equal(manifest.entryCount, 3);
assert.equal(manifest.expandedBytes, 1225);
assert.equal(manifest.selected.length, 2);
assert.equal(manifest.attachmentCount, 1);
assert.throws(() => normalizer.inspectEntries([{ filename: '../store.json', uncompressedSize: 1 }]), e => e.code === 'UNSAFE_PATH');
assert.throws(() => normalizer.inspectEntries([
  { filename: 'server/data/store.json', uncompressedSize: 1 },
  { filename: 'data/store.json', uncompressedSize: 1 }
]), e => e.code === 'STORE_COUNT');
assert.throws(() => normalizer.inspectEntries([
  { filename: 'server/data/store.json', uncompressedSize: 1 },
  { filename: 'server/data/files/0123456789abcdef0123456789abcdef', uncompressedSize: 1 },
  { filename: 'data/files/0123456789abcdef0123456789abcdef', uncompressedSize: 1 }
]), e => e.code === 'DUPLICATE_ATTACHMENT');
assert.throws(() => normalizer.inspectEntries(Array.from({ length: 2001 }, (_, i) => ({ filename: 'other-' + i, uncompressedSize: 0 }))), e => e.code === 'ENTRY_LIMIT');
assert.equal(normalizer.inspectEntries([
  { filename: 'server/data/store.json', uncompressedSize: 1 },
  ...Array.from({ length: 1999 }, (_, i) => ({ filename: 'ignored-' + i, uncompressedSize: 0 }))
]).entryCount, 2000, 'exactly 2,000 source entries are accepted');
assert.equal(normalizer.LIMITS.maxNormalizedZipBytes, 18 * 1024 * 1024);
assert.equal(normalizer.LIMITS.maxExpandedBytes, 24 * 1024 * 1024);
assert.equal(normalizer.LIMITS.maxEntries, 2000);
assert.equal(normalizer.LIMITS.maxSingleFileBytes, 16 * 1024 * 1024);

class FakeBlob { constructor(size, type = 'application/octet-stream') { this.size = size; this.type = type; } }
class FakeBlobReader { constructor(blob) { this.blob = blob; } }
class FakeBlobWriter { constructor(type) { this.type = type; } }
class FakeSplitDataReader { constructor(readers) { this.readers = readers; } }
let capturedReaderOptions;
let capturedPasswordDuringOpen;
let capturedWriterOptions;
let added = [];
const fakeZip = {
  BlobReader: FakeBlobReader,
  BlobWriter: FakeBlobWriter,
  SplitDataReader: FakeSplitDataReader,
  ZipReader: class {
    constructor(reader, options) { this.reader = reader; capturedReaderOptions = options; capturedPasswordDuringOpen = options.password; }
    async getEntries(options) {
      assert.equal(options.strictness, 'strict');
      return [
        { filename: 'server/data/store.json', uncompressedSize: 700, getData: async () => new FakeBlob(700) },
        { filename: 'server/data/files/0123456789abcdef0123456789abcdef', uncompressedSize: 200, getData: async () => new FakeBlob(200) }
      ];
    }
    async close() {}
  },
  ZipWriter: class {
    constructor(writer, options) { this.writer = writer; capturedWriterOptions = options; }
    async add(name, reader) { added.push({ name, blob: reader.blob }); }
    async close() { return new FakeBlob(2500, 'application/zip'); }
  }
};
(async () => {
  const result = await normalizer.normalize({
    zip: fakeZip,
    files: [f('backup.zip', 1500)],
    password: 'private-test-password'
  });
  assert.equal(capturedPasswordDuringOpen, 'private-test-password', 'ZIP password is supplied only while opening the archive');
  assert.equal(capturedReaderOptions.checkCrc32, true);
  assert.equal(capturedReaderOptions.checkAuthenticationCode, true);
  assert.equal(capturedReaderOptions.strictness, 'strict');
  assert.equal(capturedWriterOptions.zip64, false);
  assert.deepEqual(added.map(x => x.name), [
    'server/data/store.json',
    'server/data/files/0123456789abcdef0123456789abcdef'
  ]);
  assert.equal(result.outputBytes, 2500);
  assert.equal(result.attachmentCount, 1);
  assert.equal(result.splitSource, false);
  assert.equal(capturedReaderOptions.password, '', 'ZIP reader options must have their password reference cleared after normalization completes');

  added = [];
  const splitResult = await normalizer.normalize({ zip: fakeZip, files: [f('set.z01', 600), f('set.zip', 700)] });
  assert.equal(splitResult.splitSource, true);
  assert.equal(splitResult.sourceParts, 2);
  console.log('PASS: legacy ZIP normalizer validates exact allowed paths, rejects traversal/control paths, duplicate IDs, size and entry ceilings');
  console.log('PASS: password, CRC32 and AES authentication checks are required before extracting entries');
  console.log('PASS: standard and split ZIP inputs are read in volume order and normalized to a ZIP32 archive');
})().catch(error => { console.error(error); process.exitCode = 1; });
