/**
 * V1458 – CRYPTO TESTS FOR REAL GOOGLE APPS SCRIPT RUNTIME
 *
 * Run manually only in a dedicated TEST Apps Script project after adding:
 *   1) V1458_NOBLE_BUNDLE.gs (artifact from successful GitHub Actions build)
 *   2) V1458_CRYPTO.gs
 *   3) V1458_CRYPTO_TESTS.gs
 *
 * Requires Script Property V1458_DATA_KEY containing the existing V1458
 * BALANG_DATA_KEY value. Never logs or returns the key or plaintext.
 * Does not read/write Google Sheets or Drive.
 */
function v1458CryptoGasSelfTest() {
  var diagnostics = v1458CryptoDiagnostics();
  if (!diagnostics.ready) {
    throw new Error(
      'CRYPTO_NOT_READY: bundle=' + diagnostics.bundleAvailable +
      ', keyConfigured=' + diagnostics.keyConfigured +
      ', keyValid=' + diagnostics.keyValid +
      ', keyErrorCode=' + (diagnostics.keyErrorCode || 'none')
    );
  }

  var checks = [];
  function pass_(name) { checks.push({ name: name, result: 'PASS' }); }
  function expectFailure_(fn, name) {
    var failed = false;
    try { fn(); } catch (e) { failed = true; }
    if (!failed) throw new Error('CRYPTO_SELF_TEST_FAILED: ' + name + ' should have been rejected.');
    pass_(name);
  }

  // NIST known-answer test with a fixed public vector (zero key/nonce/plaintext).
  var nist = v1458CryptoSelfTest();
  if (!nist || nist.ok !== true) throw new Error('CRYPTO_SELF_TEST_FAILED: NIST vector did not pass.');
  pass_('NIST AES-256-GCM known-answer vector');

  // Round-trip through the real wrapper and the configured Script Property key.
  var testId = Utilities.getUuid();
  var aad = 'V1458_GAS_SELF_TEST|v1|' + testId;
  var plaintext = JSON.stringify({
    purpose: 'V1458 temporary cryptographic self-test only',
    unicode: 'Chi đoàn Ba Lằng – tiếng Việt – 🌱',
    marker: testId
  });
  var encrypted = V1458Crypto.seal(plaintext, aad);
  var opened = V1458Crypto.open(encrypted, aad);
  if (opened !== plaintext) throw new Error('CRYPTO_SELF_TEST_FAILED: wrapper round-trip mismatch.');
  pass_('Configured-key UTF-8 round-trip');

  // The existing legacy V1458 store envelope uses the fixed marker as AAD.
  var legacyPlain = JSON.stringify({
    meta: { rev: 0, labelsMigrated: false },
    cols: {}, docs: {}, auth: {}, sessions: {}
  });
  var legacyEncrypted = V1458Crypto.sealLegacy(legacyPlain);
  if (V1458Crypto.openLegacy(legacyEncrypted) !== legacyPlain) {
    throw new Error('CRYPTO_SELF_TEST_FAILED: legacy envelope compatibility mismatch.');
  }
  pass_('Legacy V1458 AES-256-GCM envelope round-trip');

  // Wrong AAD must fail authentication.
  expectFailure_(function () {
    V1458Crypto.open(encrypted, aad + '|changed');
  }, 'Modified AAD rejection');

  // Alter one character in the ciphertext. The wrapper must fail closed.
  var envelope = JSON.parse(encrypted);
  if (!envelope.ciphertext || envelope.ciphertext.length < 2) {
    throw new Error('CRYPTO_SELF_TEST_FAILED: test ciphertext unexpectedly empty.');
  }
  var first = envelope.ciphertext.charAt(0);
  envelope.ciphertext = (first === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1);
  var tamperedCiphertext = JSON.stringify(envelope);
  expectFailure_(function () {
    V1458Crypto.open(tamperedCiphertext, aad);
  }, 'Modified ciphertext rejection');

  // Alter the authentication tag. The wrapper must fail closed.
  var tagEnvelope = JSON.parse(encrypted);
  first = tagEnvelope.tag.charAt(0);
  tagEnvelope.tag = (first === 'A' ? 'B' : 'A') + tagEnvelope.tag.slice(1);
  var tamperedTag = JSON.stringify(tagEnvelope);
  expectFailure_(function () {
    V1458Crypto.open(tamperedTag, aad);
  }, 'Modified authentication-tag rejection');

  // Ensure independently sealed records do not reuse the same IV in this sample.
  var ivs = {};
  for (var i = 0; i < 32; i++) {
    var item = JSON.parse(V1458Crypto.seal('iv-check-' + i, aad + '|' + i));
    if (ivs[item.iv]) throw new Error('CRYPTO_SELF_TEST_FAILED: duplicate IV observed in 32 samples.');
    ivs[item.iv] = true;
  }
  pass_('32 independently generated IVs were distinct');

  return {
    ok: true,
    algorithm: 'AES-256-GCM',
    envelope: 'BALANG-AES-256-GCM-V1',
    checks: checks,
    note: 'No spreadsheet or Drive data was read or changed. No key or test plaintext is returned.'
  };
}
