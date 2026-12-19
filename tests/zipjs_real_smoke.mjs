/* Real zip.js integration smoke test. Run only after npm ci has installed the pinned package. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
// zip.js is installed by `npm ci` inside tools/gas-crypto-build, not at the repository root.
import * as zip from '../tools/gas-crypto-build/node_modules/@zip.js/zip.js/index.js';

const require = createRequire(import.meta.url);
const normalizer = require('../tools/legacy-import-normalizer.js');
const version = JSON.parse(require('node:fs').readFileSync(
  new URL('../tools/gas-crypto-build/node_modules/@zip.js/zip.js/package.json', import.meta.url), 'utf8'
)).version;
assert.equal(version, '2.25.1', 'the smoke test must exercise the pinned zip.js package');

const storeText = JSON.stringify({ migrationSmoke: 'V1458', status: 'not-production-data' });
async function makeArchive(password = '') {
  const writer = new zip.ZipWriter(new zip.BlobWriter('application/zip'), {
    zip64: false,
    level: 0,
    useWebWorkers: false
  });
  await writer.add('server/data/store.json', new zip.TextReader(storeText), password
    ? { password, encryptionStrength: 3 }
    : {});
  return await writer.close();
}

async function normalizeAndRead(archiveBlob, password = '') {
  const input = new File([archiveBlob], 'legacy-smoke.zip', { type: 'application/zip' });
  const result = await normalizer.normalize({ zip, files: [input], password });
  assert.ok(result.blob.size > 0 && result.blob.size <= normalizer.LIMITS.maxNormalizedZipBytes);
  const reader = new zip.ZipReader(new zip.BlobReader(result.blob), { strictness: 'strict', checkCrc32: true });
  try {
    const entries = await reader.getEntries({ strictness: 'strict', filenameValidation: 'strict' });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].filename, 'server/data/store.json');
    const content = await entries[0].getData(new zip.TextWriter());
    assert.equal(content, storeText);
  } finally {
    await reader.close();
  }
}

await normalizeAndRead(await makeArchive());
console.log('PASS: real @zip.js/zip.js 2.25.1 creates, normalizes and re-reads a ZIP32 archive with CRC validation');

const password = 'V1458-smoke-only-password';
const encrypted = await makeArchive(password);
await normalizeAndRead(encrypted, password);
console.log('PASS: real zip.js AES-256 encrypted archive normalizes with the correct password and authentication-code verification');

await assert.rejects(
  () => normalizeAndRead(encrypted, 'incorrect-password'),
  error => error && (error.code === 'PASSWORD_OR_ARCHIVE_INVALID' || /password|authentication|decrypt/i.test(String(error.message)))
);
console.log('PASS: real zip.js rejects an incorrect password without producing a normalized archive');
