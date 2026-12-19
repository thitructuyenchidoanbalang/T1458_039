/* RFC 6238 TOTP tests. HMAC comes from Node crypto only as a Utilities mock. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
class FixedDate extends Date { static now() { return 59000; } }
const Utilities = {
  MacAlgorithm: { HMAC_SHA_1: 'HMAC_SHA_1' },
  computeHmacSignature(algorithm, value, key) {
    assert.equal(algorithm, 'HMAC_SHA_1');
    const val = Buffer.from(Array.from(value, b => Number(b) & 255));
    const k = Buffer.from(Array.from(key, b => Number(b) & 255));
    return Array.from(crypto.createHmac('sha1', k).update(val).digest(), b => b > 127 ? b - 256 : b);
  }
};
const context = { Date: FixedDate, Math, String, Number, Array, Object, Error, RegExp, Utilities };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_DATABASE.gs'), 'utf8'), context, { filename: 'V1458_DATABASE.gs' });
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_ASSISTANT.gs'), 'utf8'), context, { filename: 'V1458_ASSISTANT.gs' });
vm.runInContext(fs.readFileSync(path.join(root, 'google/V1458_BUSINESS.gs'), 'utf8'), context, { filename: 'V1458_BUSINESS.gs' });
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238 SHA-1 test key.
assert.equal(context.totpAtStep_(secret, 1), '287082');
assert.equal(context.verifyTotp_(secret, '287082', 0), 1);
assert.equal(context.verifyTotp_(secret, '287082', 1), null, 'the same 30-second code must not be reusable');
assert.equal(context.verifyTotp_(secret, '00000', 0), null);
assert.equal(context.verifyTotp_(secret, 'ABCDEF', 0), null);
const bytes = Array.from({ length: 20 }, (_, i) => i);
assert.deepEqual(Array.from(context.base32Decode_(context.base32Encode_(bytes))), bytes);
console.log('PASS: RFC 6238 SHA-1 reference vector at Unix time 59 seconds');
console.log('PASS: TOTP one-time replay prevention');
console.log('PASS: invalid-format and invalid-code rejection');
console.log('PASS: Base32 secret encode/decode round-trip');
console.log('NOTE: HMAC uses Node crypto mock; Google Apps Script runtime verification remains required.');
