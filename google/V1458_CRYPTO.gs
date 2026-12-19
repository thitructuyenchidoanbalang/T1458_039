/**
 * V1458 AES-256-GCM compatibility wrapper for Google Apps Script.
 *
 * This wrapper intentionally delegates AES-GCM to the pinned, bundled
 * @noble/ciphers implementation in V1458_NOBLE_BUNDLE.gs.
 * It preserves the original V1458 envelope and supports custom AAD for
 * per-record authentication in V1458_DATABASE.gs.
 *
 * Required Script Property: V1458_DATA_KEY
 * - 64 hexadecimal characters, OR
 * - 32-byte base64url key (the same bytes as BALANG_DATA_KEY).
 *
 * Do not put the key in source code, GitHub, a spreadsheet, or logs.
 */
var V1458Crypto = (function () {
  'use strict';

  var MARKER = 'BALANG-AES-256-GCM-V1';
  var ALGORITHM = 'aes-256-gcm';
  var KEY_PROPERTY = 'V1458_DATA_KEY';
  var TAG_BYTES = 16;
  var IV_BYTES = 12;

  function fail_(code, message) {
    var error = new Error(message);
    error.code = code;
    throw error;
  }

  function hasBundle_() {
    return typeof V1458NobleBundle !== 'undefined' &&
      V1458NobleBundle && typeof V1458NobleBundle.gcm === 'function';
  }

  function asUint8_(bytes) {
    var out = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) out[i] = Number(bytes[i]) & 255;
    return out;
  }

  function utf8Bytes_(value) {
    var bytes = Utilities.newBlob(String(value)).getBytes();
    return asUint8_(bytes);
  }

  function utf8String_(value) {
    var signed = [];
    for (var i = 0; i < value.length; i++) {
      var b = Number(value[i]) & 255;
      signed.push(b > 127 ? b - 256 : b);
    }
    return Utilities.newBlob(signed).getDataAsString('UTF-8');
  }

  function concat_(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  function hexToBytes_(hex) {
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) fail_('DATA_KEY_INVALID', 'Khóa V1458_DATA_KEY dạng hex phải có đúng 64 ký tự.');
    var out = new Uint8Array(32);
    for (var i = 0; i < 32; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function base64UrlToBytes_(text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) {
      fail_('DATA_KEY_INVALID', 'V1458_DATA_KEY không đúng định dạng base64url.');
    }
    var padded = text + '===='.slice((text.length % 4) ? (text.length % 4) : 4);
    try {
      return asUint8_(Utilities.base64DecodeWebSafe(padded));
    } catch (e) {
      fail_('DATA_KEY_INVALID', 'Không thể đọc V1458_DATA_KEY dạng base64url.');
    }
  }

  function bytesToBase64Url_(bytes) {
    var signed = [];
    for (var i = 0; i < bytes.length; i++) {
      var b = Number(bytes[i]) & 255;
      signed.push(b > 127 ? b - 256 : b);
    }
    return Utilities.base64EncodeWebSafe(signed).replace(/=+$/g, '');
  }

  function keyBytes_() {
    var props = PropertiesService.getScriptProperties();
    var raw = String(props.getProperty(KEY_PROPERTY) || '').trim();
    if (!raw) fail_('DATA_KEY_REQUIRED', 'Thiếu Script Property V1458_DATA_KEY. Không thể mở hoặc ghi dữ liệu đã mã hóa.');
    var key;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) key = hexToBytes_(raw);
    else {
      raw = raw.replace(/^base64url:/i, '');
      key = base64UrlToBytes_(raw);
    }
    if (key.length !== 32) fail_('DATA_KEY_INVALID', 'V1458_DATA_KEY phải giải mã thành đúng 32 byte.');
    return key;
  }

  /**
   * Utilities.getUuid() is documented as java.util.UUID.randomUUID().
   * Hashing three independent UUIDs supplies a 12-byte nonce without Math.random.
   * The 12-byte nonce length matches the original V1458 AES-GCM format.
   */
  function randomIv_() {
    var seed = Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Utilities.getUuid();
    var digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      seed,
      Utilities.Charset.UTF_8
    );
    var bytes = asUint8_(digest);
    if (bytes.length < IV_BYTES) fail_('RANDOM_GENERATION_FAILED', 'Không tạo được IV AES-GCM an toàn.');
    return bytes.slice(0, IV_BYTES);
  }

  function parseEnvelope_(serialized) {
    var item;
    try { item = JSON.parse(String(serialized)); }
    catch (e) { fail_('DATA_ENVELOPE_INVALID', 'Bản mã V1458 không phải JSON hợp lệ.'); }
    if (!item || item._balangEncrypted !== MARKER || item.algorithm !== ALGORITHM ||
        typeof item.iv !== 'string' || typeof item.tag !== 'string' || typeof item.ciphertext !== 'string') {
      fail_('DATA_ENVELOPE_INVALID', 'Bản mã không đúng định dạng AES-256-GCM V1458.');
    }
    var iv = base64UrlToBytes_(item.iv);
    var tag = base64UrlToBytes_(item.tag);
    var ciphertext = item.ciphertext ? base64UrlToBytes_(item.ciphertext) : new Uint8Array(0);
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      fail_('DATA_ENVELOPE_INVALID', 'IV hoặc authentication tag của bản mã không đúng độ dài.');
    }
    return { iv: iv, tag: tag, ciphertext: ciphertext };
  }

  function sealWithAad_(plaintext, aad) {
    if (!hasBundle_()) fail_('CRYPTO_BUNDLE_REQUIRED', 'Chưa có V1458_NOBLE_BUNDLE.gs. Hãy chạy quy trình Build V1458 AES-GCM trên GitHub.');
    var key = keyBytes_();
    var iv = randomIv_();
    var additionalData = utf8Bytes_(aad);
    var clearBytes = utf8Bytes_(plaintext);
    var encryptedAndTag;
    try {
      encryptedAndTag = V1458NobleBundle.gcm(key, iv, additionalData).encrypt(clearBytes);
    } catch (e) {
      fail_('DATA_ENCRYPT_FAILED', 'AES-256-GCM không thể mã hóa dữ liệu.');
    }
    if (!encryptedAndTag || encryptedAndTag.length < TAG_BYTES) {
      fail_('DATA_ENCRYPT_FAILED', 'AES-256-GCM trả về dữ liệu không hợp lệ.');
    }
    var ciphertext = encryptedAndTag.slice(0, encryptedAndTag.length - TAG_BYTES);
    var tag = encryptedAndTag.slice(encryptedAndTag.length - TAG_BYTES);
    return JSON.stringify({
      _balangEncrypted: MARKER,
      algorithm: ALGORITHM,
      iv: bytesToBase64Url_(iv),
      tag: bytesToBase64Url_(tag),
      ciphertext: bytesToBase64Url_(ciphertext)
    });
  }

  function openWithAad_(serialized, aad) {
    if (!hasBundle_()) fail_('CRYPTO_BUNDLE_REQUIRED', 'Chưa có V1458_NOBLE_BUNDLE.gs. Không thể giải mã dữ liệu đã mã hóa.');
    var key = keyBytes_();
    var envelope = parseEnvelope_(serialized);
    var combined = concat_(envelope.ciphertext, envelope.tag);
    try {
      var clear = V1458NobleBundle.gcm(key, envelope.iv, utf8Bytes_(aad)).decrypt(combined);
      return utf8String_(clear);
    } catch (e) {
      fail_('DATA_DECRYPT_FAILED', 'Không thể xác thực/giải mã dữ liệu. Khóa, AAD hoặc ciphertext không đúng; hệ thống từ chối ghi đè.');
    }
  }

  return {
    seal: function (plaintext, aad) { return sealWithAad_(String(plaintext), String(aad)); },
    open: function (serialized, aad) { return openWithAad_(String(serialized), String(aad)); },
    sealLegacy: function (plaintext) { return sealWithAad_(String(plaintext), MARKER); },
    openLegacy: function (serialized) { return openWithAad_(String(serialized), MARKER); },
    isEncryptedText: function (value) {
      try {
        var item = JSON.parse(String(value));
        return !!item && item._balangEncrypted === MARKER && item.algorithm === ALGORITHM;
      } catch (e) { return false; }
    },
    diagnostics: function () {
      var configured = !!PropertiesService.getScriptProperties().getProperty(KEY_PROPERTY);
      var valid = false;
      var keyError = '';
      if (configured) {
        try { keyBytes_(); valid = true; }
        catch (e) { keyError = e && e.code ? String(e.code) : 'DATA_KEY_INVALID'; }
      }
      return {
        bundleAvailable: hasBundle_(),
        keyConfigured: configured,
        keyValid: valid,
        keyErrorCode: keyError || null,
        ready: hasBundle_() && valid,
        format: MARKER,
        algorithm: ALGORITHM
      };
    }
  };
})();

/** Safe diagnostics: never returns the key or any derived key bytes. */
function v1458CryptoDiagnostics() {
  return V1458Crypto.diagnostics();
}

/** Opt-in crypto self-test; uses only a fixed public NIST test vector. */
function v1458CryptoSelfTest() {
  if (typeof V1458NobleBundle === 'undefined' || !V1458NobleBundle || typeof V1458NobleBundle.gcm !== 'function') {
    throw new Error('Thiếu V1458_NOBLE_BUNDLE.gs.');
  }
  var key = new Uint8Array(32);
  var iv = new Uint8Array(12);
  var plaintext = new Uint8Array(16);
  var expected = 'cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919';
  var result = V1458NobleBundle.gcm(key, iv, new Uint8Array(0)).encrypt(plaintext);
  var actual = '';
  for (var i = 0; i < result.length; i++) actual += ('0' + result[i].toString(16)).slice(-2);
  if (actual !== expected) throw new Error('NIST AES-256-GCM test vector thất bại.');
  return { ok: true, test: 'NIST AES-256-GCM-256 zero-key/zero-IV vector', result: 'PASS' };
}
