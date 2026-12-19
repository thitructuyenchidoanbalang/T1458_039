/*
 * Local contract tests for V1458_CRYPTO.gs.
 * The Noble bundle itself is not mocked as production code: this file supplies
 * a Node crypto-backed test-only V1458NobleBundle adapter solely to verify
 * Apps Script byte conversions, V1458 envelope fields, AAD and compatibility.
 * The actual @noble/ciphers bundle is tested by tools/gas-crypto-build/test-bundle.mjs
 * in GitHub Actions after the pinned dependency is installed and bundled.
 */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const testKey = crypto.randomBytes(32);
const props = new Map([['V1458_DATA_KEY', testKey.toString('base64url')]]);
function buf(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  return Buffer.from(Array.from(value || [], x => Number(x) & 255));
}
function signed(value) { return Array.from(value, x => x > 127 ? x - 256 : x); }
const Utilities = {
  DigestAlgorithm: { SHA_256: 'SHA-256' },
  Charset: { UTF_8: 'UTF-8' },
  getUuid() { return crypto.randomUUID(); },
  newBlob(value) {
    const bytes = buf(value);
    return {
      getBytes() { return signed(bytes); },
      getDataAsString() { return bytes.toString('utf8'); }
    };
  },
  computeDigest(_algorithm, value) { return signed(crypto.createHash('sha256').update(String(value), 'utf8').digest()); },
  base64EncodeWebSafe(value) { return buf(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'); },
  base64DecodeWebSafe(value) { return signed(Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64')); }
};
const bundle = {
  gcm(key, iv, aad) {
    key = buf(key); iv = buf(iv); aad = buf(aad || []);
    return {
      encrypt(plain) {
        const c = crypto.createCipheriv('aes-256-gcm', key, iv);
        c.setAAD(aad);
        const ciphertext = Buffer.concat([c.update(buf(plain)), c.final()]);
        return Uint8Array.from(Buffer.concat([ciphertext, c.getAuthTag()]));
      },
      decrypt(cipherAndTag) {
        const raw = buf(cipherAndTag);
        if (raw.length < 16) throw new Error('bad tag');
        const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
        d.setAAD(aad);
        d.setAuthTag(raw.subarray(raw.length - 16));
        return Uint8Array.from(Buffer.concat([d.update(raw.subarray(0, -16)), d.final()]));
      }
    };
  }
};
const context = {
  console, Uint8Array, Array, Object, String, Number, JSON, Error, Math,
  V1458NobleBundle: bundle,
  PropertiesService: { getScriptProperties() { return { getProperty(k) { return props.get(k) || null; } }; } },
  Utilities
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_CRYPTO.gs'), 'utf8'), context, { filename: 'V1458_CRYPTO.gs' });

const clear = JSON.stringify({ text: 'Xin chào Ba Lằng 🌱', amount: 1458 });
const aad = 'V1458_STORE|v1|COL|members|test-001';
const encoded = context.V1458Crypto.seal(clear, aad);
const envelope = JSON.parse(encoded);
assert.equal(envelope._balangEncrypted, 'BALANG-AES-256-GCM-V1');
assert.equal(envelope.algorithm, 'aes-256-gcm');
assert.equal(Buffer.from(envelope.iv, 'base64url').length, 12);
assert.equal(Buffer.from(envelope.tag, 'base64url').length, 16);
assert.equal(context.V1458Crypto.open(encoded, aad), clear);
const diagnostic = context.V1458Crypto.diagnostics();
assert.equal(diagnostic.bundleAvailable, true);
assert.equal(diagnostic.keyConfigured, true);
assert.equal(diagnostic.keyValid, true);
assert.equal(diagnostic.ready, true);

// Hex and prefixed base64url key encodings must accept the same 32 key bytes.
props.set('V1458_DATA_KEY', testKey.toString('hex'));
assert.equal(context.V1458Crypto.open(context.V1458Crypto.seal(clear, aad), aad), clear);
props.set('V1458_DATA_KEY', 'base64url:' + testKey.toString('base64url'));
assert.equal(context.V1458Crypto.open(context.V1458Crypto.seal(clear, aad), aad), clear);
props.set('V1458_DATA_KEY', testKey.toString('base64url'));
assert.throws(() => context.V1458Crypto.open(encoded, aad + '-wrong'), e => e && e.code === 'DATA_DECRYPT_FAILED');
const modified = { ...envelope, tag: Buffer.alloc(16, 0).toString('base64url') };
assert.throws(() => context.V1458Crypto.open(JSON.stringify(modified), aad), e => e && e.code === 'DATA_DECRYPT_FAILED');

// Check that the envelope can be opened by native Node AES-256-GCM.
const d = crypto.createDecipheriv('aes-256-gcm', testKey, Buffer.from(envelope.iv, 'base64url'));
d.setAAD(Buffer.from(aad, 'utf8'));
d.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
assert.equal(Buffer.concat([d.update(Buffer.from(envelope.ciphertext, 'base64url')), d.final()]).toString('utf8'), clear);

// Check original V1458 fixed AAD marker compatibility.
const legacy = context.V1458Crypto.sealLegacy(clear);
assert.equal(context.V1458Crypto.openLegacy(legacy), clear);
assert.equal(context.V1458Crypto.isEncryptedText(legacy), true);

console.log('PASS: wrapper UTF-8 round-trip');
console.log('PASS: V1458 AES-256-GCM envelope and custom AAD');
console.log('PASS: Node AES-256-GCM interoperability');
console.log('PASS: legacy fixed-AAD encrypt/decrypt contract');
console.log('PASS: modified AAD and authentication tag are rejected');
console.log('NOTE: this local mock does not validate the Noble bundle; GitHub Actions performs that test.');
