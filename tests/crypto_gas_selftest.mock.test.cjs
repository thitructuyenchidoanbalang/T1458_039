'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const key = crypto.randomBytes(32);
const props = new Map([['V1458_DATA_KEY', key.toString('base64url')]]);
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
const nobleMock = {
  gcm(k, iv, aad) {
    k = buf(k); iv = buf(iv); aad = buf(aad || []);
    return {
      encrypt(plain) {
        const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
        cipher.setAAD(aad);
        return Uint8Array.from(Buffer.concat([cipher.update(buf(plain)), cipher.final(), cipher.getAuthTag()]));
      },
      decrypt(joined) {
        const raw = buf(joined);
        if (raw.length < 16) throw new Error('short tag');
        const decipher = crypto.createDecipheriv('aes-256-gcm', k, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(raw.subarray(raw.length - 16));
        return Uint8Array.from(Buffer.concat([decipher.update(raw.subarray(0, -16)), decipher.final()]));
      }
    };
  }
};
const context = {
  console, Uint8Array, Array, Object, String, Number, JSON, Error, Math,
  PropertiesService: { getScriptProperties() { return { getProperty(k) { return props.get(k) || null; } }; } },
  Utilities,
  V1458NobleBundle: nobleMock
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_CRYPTO.gs'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_CRYPTO_TESTS.gs'), 'utf8'), context);
const result = context.v1458CryptoGasSelfTest();
assert.equal(result.ok, true);
assert.equal(result.checks.length, 7);
assert.ok(result.checks.every(x => x.result === 'PASS'));
assert.equal(result.note.includes('No spreadsheet or Drive data'), true);
console.log('PASS: Apps Script crypto self-test harness contract (Node crypto mock only)');
console.log('NOTE: actual Noble bundle and Google Apps Script runtime must still be tested via GitHub Actions and Apps Script.');
