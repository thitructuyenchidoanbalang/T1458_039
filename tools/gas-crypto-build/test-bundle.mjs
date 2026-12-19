import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const bundlePath = path.join(root, 'google', 'V1458_NOBLE_BUNDLE.gs');
const wrapperPath = path.join(root, 'google', 'V1458_CRYPTO.gs');
assert.ok(fs.existsSync(bundlePath), 'Missing google/V1458_NOBLE_BUNDLE.gs. Run build first.');

const testKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const properties = new Map([['V1458_DATA_KEY', testKey.toString('base64url')]]);
function signedBytes(buf) { return Array.from(buf, b => b > 127 ? b - 256 : b); }
function asBuffer(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  return Buffer.from(Array.from(value, b => Number(b) & 255));
}
const Utilities = {
  DigestAlgorithm: { SHA_256: 'SHA-256' },
  Charset: { UTF_8: 'UTF-8' },
  getUuid() { return crypto.randomUUID(); },
  newBlob(value) {
    const bytes = asBuffer(value);
    return {
      getBytes() { return signedBytes(bytes); },
      getDataAsString(encoding = 'UTF-8') { return bytes.toString(encoding.toLowerCase().replace('-', '')); }
    };
  },
  computeDigest(_algorithm, value) { return signedBytes(crypto.createHash('sha256').update(String(value), 'utf8').digest()); },
  base64EncodeWebSafe(value) { return asBuffer(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'); },
  base64DecodeWebSafe(value) { return signedBytes(Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64')); }
};
const context = {
  console,
  Uint8Array,
  Array,
  Object,
  String,
  Number,
  JSON,
  Error,
  Math,
  PropertiesService: { getScriptProperties() { return { getProperty(k) { return properties.get(k) ?? null; } }; } },
  Utilities
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), context, { filename: 'V1458_NOBLE_BUNDLE.gs' });
vm.runInContext(fs.readFileSync(wrapperPath, 'utf8'), context, { filename: 'V1458_CRYPTO.gs' });

// NIST AES-256-GCM known-answer test: key=0^256, IV=0^96, plaintext=0^128, no AAD.
const zeroKey = new Uint8Array(32);
const zeroIv = new Uint8Array(12);
const zeroPlain = new Uint8Array(16);
const nist = context.V1458NobleBundle.gcm(zeroKey, zeroIv, new Uint8Array(0)).encrypt(zeroPlain);
assert.equal(Buffer.from(nist).toString('hex'), 'cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919');

// V1458 wrapper round-trip, exact envelope shape, custom AAD and Node interoperability.
const plaintext = JSON.stringify({ greeting: 'Xin chào Ba Lằng 🌱', n: 1458 });
const aad = 'V1458_STORE|v1|COL|members|member-001';
const envelopeText = context.V1458Crypto.seal(plaintext, aad);
const envelope = JSON.parse(envelopeText);
assert.equal(envelope._balangEncrypted, 'BALANG-AES-256-GCM-V1');
assert.equal(envelope.algorithm, 'aes-256-gcm');
assert.equal(Buffer.from(envelope.iv, 'base64url').length, 12);
assert.equal(Buffer.from(envelope.tag, 'base64url').length, 16);
assert.equal(context.V1458Crypto.open(envelopeText, aad), plaintext);

const cipher = crypto.createDecipheriv('aes-256-gcm', testKey, Buffer.from(envelope.iv, 'base64url'));
cipher.setAAD(Buffer.from(aad, 'utf8'));
cipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
const nodePlain = Buffer.concat([
  cipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
  cipher.final()
]).toString('utf8');
assert.equal(nodePlain, plaintext, 'Noble-produced envelope must open in Node AES-256-GCM.');

// The original V1458 store.json uses the fixed marker as AAD. Test reverse interoperability.
const legacyPlain = JSON.stringify({ meta: { rev: 7 }, cols: {}, docs: {}, auth: {}, sessions: {} });
const legacyIv = crypto.randomBytes(12);
const legacyCipher = crypto.createCipheriv('aes-256-gcm', testKey, legacyIv);
legacyCipher.setAAD(Buffer.from('BALANG-AES-256-GCM-V1', 'utf8'));
const legacyCiphertext = Buffer.concat([legacyCipher.update(legacyPlain, 'utf8'), legacyCipher.final()]);
const legacyEnvelope = JSON.stringify({
  _balangEncrypted: 'BALANG-AES-256-GCM-V1', algorithm: 'aes-256-gcm',
  iv: legacyIv.toString('base64url'), tag: legacyCipher.getAuthTag().toString('base64url'),
  ciphertext: legacyCiphertext.toString('base64url')
});
assert.equal(context.V1458Crypto.openLegacy(legacyEnvelope), legacyPlain);

// Wrapper-produced legacy format must also be readable by Node with the exact old AAD.
const producedLegacy = JSON.parse(context.V1458Crypto.sealLegacy(legacyPlain));
const nodeLegacyDecipher = crypto.createDecipheriv('aes-256-gcm', testKey, Buffer.from(producedLegacy.iv, 'base64url'));
nodeLegacyDecipher.setAAD(Buffer.from('BALANG-AES-256-GCM-V1', 'utf8'));
nodeLegacyDecipher.setAuthTag(Buffer.from(producedLegacy.tag, 'base64url'));
const openedLegacy = Buffer.concat([
  nodeLegacyDecipher.update(Buffer.from(producedLegacy.ciphertext, 'base64url')),
  nodeLegacyDecipher.final()
]).toString('utf8');
assert.equal(openedLegacy, legacyPlain);

// Authenticated-data and ciphertext tampering must be rejected.
assert.throws(() => context.V1458Crypto.open(envelopeText, aad + '|tampered'), e => e && e.code === 'DATA_DECRYPT_FAILED');
const altered = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -2) + (envelope.ciphertext.endsWith('A') ? 'B' : 'A') };
assert.throws(() => context.V1458Crypto.open(JSON.stringify(altered), aad), e => e && e.code === 'DATA_DECRYPT_FAILED');
const wrongTag = { ...envelope, tag: Buffer.alloc(16, 7).toString('base64url') };
assert.throws(() => context.V1458Crypto.open(JSON.stringify(wrongTag), aad), e => e && e.code === 'DATA_DECRYPT_FAILED');

console.log('PASS: NIST AES-256-GCM known-answer test');
console.log('PASS: V1458 envelope fields and 12-byte IV / 16-byte tag');
console.log('PASS: UTF-8 round-trip and custom AAD');
console.log('PASS: Node.js AES-256-GCM can decrypt Noble wrapper output');
console.log('PASS: Noble wrapper can decrypt legacy V1458 store.json envelope');
console.log('PASS: Noble wrapper output preserves legacy V1458 AES-GCM format');
console.log('PASS: tampered AAD, ciphertext and tag are rejected');
const report = [
  '# V1458 AES-GCM bundle test report',
  '',
  'Status: **PASS**',
  '',
  '- `@noble/ciphers` bundle: loaded from `google/V1458_NOBLE_BUNDLE.gs`.',
  '- NIST AES-256-GCM known-answer vector: PASS.',
  '- V1458 JSON envelope and 12-byte IV / 16-byte tag: PASS.',
  '- UTF-8 and custom AAD round-trip: PASS.',
  '- Noble-to-Node AES-256-GCM interoperability: PASS.',
  '- Legacy V1458 fixed-AAD decrypt/reencrypt compatibility: PASS.',
  '- Modified AAD, ciphertext and authentication tag rejection: PASS.',
  '',
  'Generated by `tools/gas-crypto-build/test-bundle.mjs` after a successful test run.'
].join('\n');
fs.writeFileSync(path.join(here, 'CRYPTO_BUILD_REPORT.md'), report + '\n', 'utf8');
