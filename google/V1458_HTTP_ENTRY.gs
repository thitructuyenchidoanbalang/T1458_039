/**
 * V1458 – production HTTP entry for Google Apps Script Web App.
 * Uses the existing V1458 action contract and authenticates private calls with a session token in JSON.
 * Client must send a simple text/plain POST to avoid browser CORS preflight.
 */
var V1458_HTTP_VERSION = '1.3.1-deployment-readiness';
var V1458_HTTP_MAX_BODY_BYTES = 15 * 1024 * 1024;
var V1458_HTTP_PROOF_WINDOW_MS = 3 * 60 * 1000;
var V1458_HTTP_NONCE_PREFIX = 'V1458_HTTP_NONCE_V1_';
var V1458_HTTP_NONCE_CLEANUP_PROPERTY = 'V1458_HTTP_REPLAY_CLEANUP_AT';
var V1458_HTTP_NONCE_CLEANUP_INTERVAL_MS = 60 * 1000;
var V1458_HTTP_NONCE_GLOBAL_MAX = 1800;
var V1458_HTTP_NONCE_PER_TOKEN_MAX = 128;
// Only handlers audited as side-effect-free may bypass the global database write lock.
var V1458_HTTP_READ_ONLY_ACTIONS = {
  status: true, publicBrand: true, getSalt: true, certPublic: true,
  assistantConfigStatus: true, ping: true, snapshot: true,
  attendanceSummary: true, sessionAttendance: true, backupList: true, fileGet: true
};

/* SECURITY LIMITATION – DO NOT CLAIM HTTPONLY:
 * Apps Script does not expose request Origin/client IP in its Web App event object,
 * and ContentService cannot set arbitrary response headers or Set-Cookie.
 * With GitHub Pages calling this GAS endpoint cross-origin, a true HttpOnly app-session
 * cookie cannot be issued by this stack. The frontend deliberately keeps the bearer token
 * in per-tab sessionStorage (never localStorage), uses HTTPS + credentials:omit, and signs
 * each action/body with a short-lived HMAC proof and nonce. Server-side idle expiry/roles
 * remain authoritative. A true HttpOnly cookie requires a same-origin HTTP backend/proxy;
 * do not emulate it with document.cookie or relabel sessionStorage. */
function v1458HttpCanonicalJson_(value, depth) {
  depth = Number(depth) || 0;
  if (depth > 64) fail('REQUEST_TOO_DEEP', 'Dữ liệu yêu cầu lồng quá sâu.');
  if (value === null || typeof value !== 'object') {
    var primitive = JSON.stringify(value);
    return primitive === undefined ? 'null' : primitive;
  }
  if (Array.isArray(value)) return '[' + value.map(function (item) { return item === undefined ? 'null' : v1458HttpCanonicalJson_(item, depth + 1); }).join(',') + ']';
  return '{' + Object.keys(value).filter(function (key) { return value[key] !== undefined; }).sort().map(function (key) {
    return JSON.stringify(key) + ':' + v1458HttpCanonicalJson_(value[key], depth + 1);
  }).join(',') + '}';
}
function v1458HttpReserveNonce_(token, nonce, now) {
  var props;
  try { props = PropertiesService.getScriptProperties(); }
  catch (error) { fail('SECURITY_CONTROL_UNAVAILABLE', 'Không truy cập được kho chống phát lại. Hệ thống từ chối yêu cầu.'); }
  var nonceKey = V1458_HTTP_NONCE_PREFIX + sha(token).slice(0, 24) + '_' + nonce.toLowerCase();
  try {
    var all = props.getProperties();
    var cleanupAt = Number(all[V1458_HTTP_NONCE_CLEANUP_PROPERTY] || 0);
    var tokenPrefix = V1458_HTTP_NONCE_PREFIX + sha(token).slice(0, 24) + '_';
    var activeCount = 0, activeForToken = 0, expiredKeys = [];
    Object.keys(all).forEach(function (key) {
      if (key.indexOf(V1458_HTTP_NONCE_PREFIX) !== 0) return;
      var acceptedAt = Number(all[key]), age = now - acceptedAt;
      if (!isFinite(acceptedAt) || acceptedAt <= 0 || age < 0 || age > V1458_HTTP_PROOF_WINDOW_MS) {
        expiredKeys.push(key);
        return;
      }
      activeCount++;
      if (key.indexOf(tokenPrefix) === 0) activeForToken++;
    });
    if (activeCount >= V1458_HTTP_NONCE_GLOBAL_MAX) fail('SECURITY_CONTROL_UNAVAILABLE', 'Kho chống phát lại đang đầy. Hệ thống từ chối yêu cầu an toàn.');
    if (activeForToken >= V1458_HTTP_NONCE_PER_TOKEN_MAX) fail('REQUEST_RATE_LIMITED', 'Tài khoản gửi quá nhiều yêu cầu trong thời gian ngắn. Vui lòng thử lại sau.');
    // Bounded cleanup runs once per minute, but counts are checked on every request.
    // A missed cleanup cannot disable replay detection or allow stale markers to accumulate forever.
    if (!isFinite(cleanupAt) || now - cleanupAt >= V1458_HTTP_NONCE_CLEANUP_INTERVAL_MS) {
      expiredKeys.forEach(function (key) { props.deleteProperty(key); });
      props.setProperty(V1458_HTTP_NONCE_CLEANUP_PROPERTY, String(now));
    }
    all = null;
    if (props.getProperty(nonceKey)) fail('REQUEST_REPLAY', 'Yêu cầu đã được gửi trước đó. Hãy thao tác lại.');
    props.setProperty(nonceKey, String(now));
  } catch (error2) {
    if (error2 && (error2.code === 'REQUEST_REPLAY' || error2.code === 'REQUEST_RATE_LIMITED' || error2.code === 'SECURITY_CONTROL_UNAVAILABLE')) throw error2;
    fail('SECURITY_CONTROL_UNAVAILABLE', 'Không ghi được mã chống phát lại bền vững. Hệ thống từ chối yêu cầu.');
  }
}

function v1458HttpVerifyProof_(request, action, databaseLockAlreadyHeld) {
  var token = String(request.token || ''), stamp = Number(request._ts), nonce = String(request._nonce || ''), proof = String(request._proof || '');
  if (!/^[0-9a-f]{64}$/i.test(token)) fail('AUTH', 'Phiên đăng nhập không hợp lệ.');
  if (!isFinite(stamp) || Math.floor(stamp) !== stamp || Math.abs(Date.now() - stamp) > V1458_HTTP_PROOF_WINDOW_MS) fail('REQUEST_EXPIRED', 'Yêu cầu đã quá hạn. Vui lòng thao tác lại.');
  if (!/^[0-9a-f]{32}$/i.test(nonce) || !/^[0-9a-f]{64}$/i.test(proof)) fail('REQUEST_PROOF_INVALID', 'Thiếu bằng chứng xác thực yêu cầu.');
  var proofPayload = {};
  Object.keys(request).forEach(function (key) {
    if (key !== '_ts' && key !== '_nonce' && key !== '_proof') proofPayload[key] = request[key];
  });
  var bodyHash = sha(v1458HttpCanonicalJson_(proofPayload, 0));
  var message = 'V1458_HTTP_V1|' + String(action) + '|' + String(stamp) + '|' + nonce.toLowerCase() + '|' + bodyHash;
  var expected = hmac(message, token);
  if (!same(expected, proof.toLowerCase())) fail('REQUEST_PROOF_INVALID', 'Bằng chứng xác thực yêu cầu không hợp lệ.');

  // Mutating requests already hold ScriptLock for the whole database transaction.
  // Read-only requests take only a short lock around the durable Script Properties
  // nonce reservation. CacheService is deliberately not used because it may evict
  // replay markers before their expiry time.
  var nonceLock = null;
  if (databaseLockAlreadyHeld !== true) {
    try {
      nonceLock = LockService.getScriptLock();
      if (!nonceLock.tryLock(3000)) fail('SECURITY_CONTROL_UNAVAILABLE', 'Không lấy được khóa kiểm tra chống phát lại. Hệ thống từ chối yêu cầu.');
    } catch (lockError) {
      if (lockError && lockError.code === 'SECURITY_CONTROL_UNAVAILABLE') throw lockError;
      fail('SECURITY_CONTROL_UNAVAILABLE', 'Không lấy được khóa kiểm tra chống phát lại. Hệ thống từ chối yêu cầu.');
    }
  }
  try { v1458HttpReserveNonce_(token, nonce, Date.now()); }
  finally { if (nonceLock) nonceLock.releaseLock(); }
}

function v1458HttpJson_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
function v1458HttpOk_(data) { return { ok: true, data: data == null ? null : data }; }
function v1458HttpFail_(code, message, data) {
  return { ok: false, code: code || 'ERROR', error: message || 'Yêu cầu không thành công.', data: data == null ? null : data };
}
/** Lightweight default probe; do not read Sheets for ordinary GET /exec visits. */
function v1458HttpHealth_() {
  return { service: 'CHI_DOAN_BA_LANG_V1458_GAS', version: V1458_HTTP_VERSION, phase: 'BUSINESS_API_PORTED' };
}

/**
 * Deployment-only read-only probe. It returns readiness booleans only: never
 * spreadsheet IDs, row counts, account details, keys or secrets. The NIST vector
 * proves the compiled Noble bundle actually executes inside Apps Script.
 */
function v1458HttpDeployReadiness_() {
  var checks = { bundleAvailable: false, cryptoSelfTest: false, dataKeyReady: false, pepperReady: false, storeSheetReady: false };
  try {
    var cryptoStatus = V1458Crypto.diagnostics();
    checks.bundleAvailable = !!(cryptoStatus && cryptoStatus.bundleAvailable);
    checks.dataKeyReady = !!(cryptoStatus && cryptoStatus.keyValid);
    if (checks.bundleAvailable && typeof v1458CryptoSelfTest === 'function') {
      var cryptoTest = v1458CryptoSelfTest();
      checks.cryptoSelfTest = !!(cryptoTest && cryptoTest.ok === true);
    }
  } catch (cryptoError) {
    checks.cryptoSelfTest = false;
  }
  try {
    var props = PropertiesService.getScriptProperties();
    checks.pepperReady = !!props.getProperty(V1458_DB_PEPPER_PROPERTY);
    var spreadsheetId = String(props.getProperty(V1458_DB_SHEET_ID_PROPERTY) || '');
    if (spreadsheetId) {
      var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
      var sheet = spreadsheet.getSheetByName(V1458_DB_SHEET_NAME);
      if (sheet && sheet.getLastColumn() >= V1458_DB_HEADERS.length && sheet.getLastRow() >= 1) {
        var headers = sheet.getRange(1, 1, 1, V1458_DB_HEADERS.length).getValues()[0].map(String);
        checks.storeSheetReady = V1458_DB_HEADERS.every(function (header, index) { return headers[index] === header; });
      }
    }
  } catch (databaseError) {
    checks.storeSheetReady = false;
  }
  var ready = checks.bundleAvailable && checks.cryptoSelfTest && checks.dataKeyReady && checks.pepperReady && checks.storeSheetReady;
  return {
    service: 'CHI_DOAN_BA_LANG_V1458_GAS', version: V1458_HTTP_VERSION,
    phase: ready ? 'PRODUCTION_READY' : 'SETUP_REQUIRED', ready: ready, checks: checks
  };
}
function doGet(e) {
  var action = e && e.parameter ? String(e.parameter.action || 'health') : 'health';
  try {
    if (action === 'health') return v1458HttpJson_(v1458HttpOk_(v1458HttpHealth_()));
    if (action === 'deployReadiness') return v1458HttpJson_(v1458HttpOk_(v1458HttpDeployReadiness_()));
    if (action === 'databaseHealth' || action === 'cryptoDiagnostics') {
      return v1458HttpJson_(v1458HttpFail_('EDITOR_ONLY', 'Chẩn đoán chi tiết chỉ chạy trực tiếp trong Apps Script bởi người quản lý dự án.'));
    }
    return v1458HttpJson_(v1458HttpFail_('NOT_FOUND', 'Không tìm thấy hành động GET.'));
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return v1458HttpJson_(v1458HttpFail_(err.code || 'INTERNAL_ERROR', err.message || 'Lỗi máy chủ.'));
  }
}
function doPost(e) {
  var raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!raw) return v1458HttpJson_(v1458HttpFail_('EMPTY_BODY', 'Thiếu nội dung yêu cầu.'));
  var declaredLength = Number(e && (e.contentLength || (e.postData && e.postData.length)) || 0);
  if (declaredLength > V1458_HTTP_MAX_BODY_BYTES) return v1458HttpJson_(v1458HttpFail_('TOO_BIG', 'Yêu cầu vượt giới hạn 15 MiB. Tệp lớn phải được tải theo từng phần.'));
  var actualLength;
  try { actualLength = Utilities.newBlob(raw, 'text/plain').getBytes().length; }
  catch (lengthError) { return v1458HttpJson_(v1458HttpFail_('BODY_SIZE_CHECK_FAILED', 'Không xác minh được kích thước yêu cầu.')); }
  if (actualLength > V1458_HTTP_MAX_BODY_BYTES) return v1458HttpJson_(v1458HttpFail_('TOO_BIG', 'Yêu cầu vượt giới hạn 15 MiB. Tệp lớn phải được tải theo từng phần.'));
  var request;
  try { request = JSON.parse(raw); }
  catch (parseError) { return v1458HttpJson_(v1458HttpFail_('BAD_JSON', 'Dữ liệu JSON không hợp lệ.')); }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return v1458HttpJson_(v1458HttpFail_('BAD_REQUEST', 'Yêu cầu phải là một đối tượng JSON.'));
  }
  if (Object.getPrototypeOf(request) !== Object.prototype && Object.getPrototypeOf(request) !== null) {
    return v1458HttpJson_(v1458HttpFail_('BAD_REQUEST', 'Kiểu đối tượng yêu cầu không hợp lệ.'));
  }
  var action = typeof request.action === 'string' ? request.action.trim() : '';
  if (!action || action.length > 80) return v1458HttpJson_(v1458HttpFail_('BAD_ACTION', 'Tên hành động không hợp lệ.'));
  if (action === 'health') return v1458HttpJson_(v1458HttpOk_(v1458HttpHealth_()));
  if (action === 'databaseHealth' || action === 'cryptoDiagnostics') {
    return v1458HttpJson_(v1458HttpFail_('EDITOR_ONLY', 'Chẩn đoán chi tiết chỉ chạy trực tiếp trong Apps Script bởi người quản lý dự án.'));
  }
  if (action === 'databaseSelfTest' || action === 'v1458DbSelfTest' || action === 'provisionNewInstallation') {
    return v1458HttpJson_(v1458HttpFail_('EDITOR_ONLY', 'Hành động này chỉ được chạy trực tiếp trong Apps Script bởi người quản lý dự án.'));
  }
  try {
    if (action === 'assistantAsk') {
      /* Authenticate/update idle timer under the database lock, then call Gemini after releasing it. */
      var assistantContext = v1458DbWithTransaction(function () { v1458HttpVerifyProof_(request, action, true); return authCtx(request.token, 'activity'); });
      var assistantData = v1458AssistantGenerate_(request, assistantContext);
      return v1458HttpJson_(v1458HttpOk_(assistantData));
    }
    var data;
    if (V1458_HTTP_READ_ONLY_ACTIONS[action] === true) {
      // Validate the proof/nonce before reading the database; only the nonce check
      // takes a short ScriptLock, not the full Sheets snapshot or handler execution.
      if (!(typeof PUBLIC === 'object' && PUBLIC && PUBLIC[action])) v1458HttpVerifyProof_(request, action, false);
      data = v1458DbWithReadSnapshot(function () { return v1458Route_(request, { readOnly: true }); });
    } else {
      data = v1458DbWithTransaction(function () {
        if (!(typeof PUBLIC === 'object' && PUBLIC && PUBLIC[action])) v1458HttpVerifyProof_(request, action, true);
        return v1458Route_(request, { readOnly: false });
      });
    }
    return v1458HttpJson_(v1458HttpOk_(data));
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return v1458HttpJson_(v1458HttpFail_(err.code || 'INTERNAL_ERROR', err.message || 'Lỗi máy chủ.', err.data));
  }
}

/** End-to-end CRUD test; run only from the Apps Script editor on a test spreadsheet. */
function v1458DbSelfTest() {
  var id = '__V1458_DB_TEST__' + Utilities.getUuid().replace(/-/g, ''), report = [];
  try {
    v1458DbWithTransaction(function () {
      var v1 = colPut('members', { id: id, name: 'V1458 DB TEST', marker: 'created' }, 'self-test');
      var first = colGet('members', id);
      if (!first || first.ver !== v1 || first.rec.marker !== 'created') throw v1458DbError_('SELF_TEST_FAILED', 'Kiểm tra tạo/đọc thất bại.');
      report.push('create/read: PASS');
    });
    v1458DbWithTransaction(function () {
      var current = colGet('members', id), v2 = colPut('members', { id: id, name: 'V1458 DB TEST', marker: 'updated' }, 'self-test');
      var check = colGet('members', id);
      if (!current || v2 !== current.ver + 1 || check.rec.marker !== 'updated') throw v1458DbError_('SELF_TEST_FAILED', 'Kiểm tra sửa/phiên bản thất bại.');
      report.push('update/version: PASS');
    });
    v1458DbWithTransaction(function () {
      if (!colDel('members', id) || colGet('members', id)) throw v1458DbError_('SELF_TEST_FAILED', 'Kiểm tra xóa thất bại.');
      report.push('delete: PASS');
    });
    return { ok: true, checks: report };
  } catch (err) {
    try { v1458DbWithTransaction(function () { colDel('members', id); }); } catch (cleanupError) {}
    throw err;
  }
}
