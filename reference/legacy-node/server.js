#!/usr/bin/env node
/* Máy chủ dùng chung cho website Chi đoàn Ba Lăng (V1450). Cần Node.js >= 22 và @simplewebauthn/server.
   - Cùng "hợp đồng" API với src/js/backend/76-backend-client.js (không sử dụng backend/*.gs của Google Apps Script vì chưa đồng bộ).
   - Dữ liệu: một tệp JSON (data/store.json) ghi nguyên tử + sao lưu tự động hằng ngày (data/backups/, giữ 30 bản).
   - Phân quyền kiểm tra Ở MÁY CHỦ (không tin giao diện): xem policy ở mục "Phân quyền".
   Chạy:  node server.js            (xem README.md để biết cách cài đặt, HTTPS, sao lưu, khôi phục)
   Lệnh:  node server.js backup | restore <tệp> | newkey */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const CORS_ORIGIN = String(process.env.BALANG_ALLOWED_ORIGIN || process.env.WEBAUTHN_ORIGIN || ('http://localhost:' + PORT)).trim().replace(/\/$/, '');
const SESSION_COOKIE_NAME = process.env.NODE_ENV === 'production' ? '__Host-balang_session' : 'balang_session';
const SESSION_COOKIE_SAMESITE = 'Strict'; /* phiên đăng nhập luôn same-site; không cho cấu hình yếu hơn */
const SESSION_COOKIE_SECURE = process.env.NODE_ENV === 'production' || process.env.BALANG_COOKIE_SECURE === '1';
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATIC = path.resolve(process.env.STATIC_DIR || path.join(__dirname, '..'));
const VERSION = 'V1458-node-passkey-ui';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';   /* chỉ tin X-Forwarded-For khi chạy sau proxy mình kiểm soát */
const SESSION_MS = 12 * 3600 * 1000, SESSION_IDLE_MS = 30 * 60 * 1000, PASSKEY_CHALLENGE_MS = 5 * 60 * 1000;
const SLOT_MS = 120000, MAX_BODY = 25 * 1024 * 1024, KEEP_BACKUPS = 30;
const LOGIN_LOCK_STAGES = [{ attempts: 5, durationMs: 5 * 60 * 1000 }, { attempts: 3, durationMs: 10 * 60 * 1000 }, { attempts: 2, durationMs: 0 }];

/* WebAuthn/Passkey: verify only on the server; challenges are single-use and short-lived. */
let webAuthnModulePromise = null;
const pendingWebAuthn = new Map();
async function webAuthnModule() { if (!webAuthnModulePromise) webAuthnModulePromise = import('@simplewebauthn/server'); return webAuthnModulePromise; }
function webAuthnConfig() {
  const production = process.env.NODE_ENV === 'production';
  const rpID = String(process.env.WEBAUTHN_RP_ID || (production ? '' : 'localhost')).trim().toLowerCase();
  const origin = String(process.env.WEBAUTHN_ORIGIN || (production ? '' : 'http://localhost:' + PORT)).trim();
  if (!rpID || !origin) fail('SECURITY_CONFIG', 'Thiếu WEBAUTHN_RP_ID hoặc WEBAUTHN_ORIGIN. Hãy cấu hình tên miền HTTPS trước khi bật Passkey.');
  let parsed; try { parsed = new URL(origin); } catch (_) { fail('SECURITY_CONFIG', 'WEBAUTHN_ORIGIN không hợp lệ.'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || (production && parsed.protocol !== 'https:')) fail('SECURITY_CONFIG', 'Passkey trên môi trường thật bắt buộc dùng HTTPS.');
  if (parsed.hostname !== rpID && !parsed.hostname.endsWith('.' + rpID)) fail('SECURITY_CONFIG', 'WEBAUTHN_RP_ID không khớp với tên miền WEBAUTHN_ORIGIN.');
  if (parsed.origin !== origin) fail('SECURITY_CONFIG', 'WEBAUTHN_ORIGIN chỉ được chứa origin dạng https://ten-mien, không có đường dẫn.');
  return { rpID, origin: parsed.origin, rpName: 'Chi đoàn thôn Ba Lăng' };
}
function rememberWebAuthnChallenge(record) {
  const t = now(); for (const [k, v] of pendingWebAuthn) if (!v || v.expiresAt <= t) pendingWebAuthn.delete(k);
  /* Giới hạn bộ nhớ challenge trong trường hợp có nhiều yêu cầu đăng nhập đồng thời. */
  if (pendingWebAuthn.size >= 10000) { const remove = pendingWebAuthn.size - 7999; let n = 0; for (const k of pendingWebAuthn.keys()) { pendingWebAuthn.delete(k); if (++n >= remove) break; } }
  const id = hex(24); pendingWebAuthn.set(id, Object.assign({ expiresAt: t + PASSKEY_CHALLENGE_MS }, record)); return id;
}
function takeWebAuthnChallenge(id, kind) {
  const item = pendingWebAuthn.get(String(id || '')); pendingWebAuthn.delete(String(id || ''));
  if (!item || item.kind !== kind || item.expiresAt <= now()) fail('PASSKEY_CHALLENGE', 'Yêu cầu xác minh đã hết hạn. Vui lòng thực hiện lại.');
  return item;
}

/* ===================== Danh mục dữ liệu ===================== */
const COLS = ['members','activities','sessions','tasks','news','notifications','tradition','attendance','awards','bch','surveys','media','accounts','audit','auditLog','backups','kpi','periods',
  'libraryItems','libraryQuestions','libraryExams','libraryAttempts','libraryApprovalDelegates','libraryMigrationV128','certificates','feedbackItems','historicalBch','honours','honourPages',
  'requests','selfEvaluations','surveyResponses','financeCampaigns','financeLedger','bookEntries','bookEntryLinks','bookEntryHistory','bookAllocationRequests','bookApprovalHistory','bookPermissions',
  'organizationUnits','organizationTerms','memberHistory','transferRequests','memberDocuments','evaluationAssignments','evaluationWorkflowLogs','evaluationReviewHistory',
  'notificationReads','mapPoints','NEW01','NEW02','NEW03','NEW03Templates','NEW04','NEW05','NEW06','NEW06Transactions','NEW07','NEW08','NEW09',
  /* V1426: bộ sưu tập phụ mà ứng dụng đang dùng */
  'NEW03Versions','NEW04ConfigHistory','NEW08Evaluations','NEW09Confirmations','NEW01HandoverHistory','extAudit','memberMovements','memberEvaluations','memberDues','accountRoleHistory'];
const DOCS = ['settings','evaluationCriteria','kpiConfig','kpiRule','userGrants','financeActiveCampaign','financeUpdatedAt','publicSlogan','organizationProfile'];
const DOCS_ALL_READ = ['settings','publicSlogan','organizationProfile','evaluationCriteria'];
const BCH = { 'Bí thư': 1, 'Phó Bí thư': 1, 'Ủy viên BCH': 1 };
const ADMIN_ONLY = ['audit','auditLog','backups','financeCampaigns','financeLedger','accountRoleHistory'];   /* chỉ Bí thư đọc (giao diện cũng chỉ cho Bí thư xem thu/chi) */
const APPEND_ONLY = ['audit','auditLog'];
const SERVER_ONLY = ['accountRoleHistory']; /* chỉ API chuyên biệt được ghi lịch sử đổi vai trò */                          /* ai cũng thêm được, không sửa/xóa */
const BCH_ONLY = ['memberMovements','extAudit','NEW01HandoverHistory','NEW03Versions','NEW04ConfigHistory','NEW08Evaluations','NEW09Confirmations'];
const PUBLIC_READ = ['activities','sessions','awards','honours','honourPages','tradition','media','surveys','libraryItems','libraryExams','bch','historicalBch','periods','organizationUnits','organizationTerms','news','notifications','mapPoints'];
const OWN = { members: ['id'], accounts: ['id'], attendance: ['memberId'], selfEvaluations: ['memberId'], kpi: ['memberId'], feedbackItems: ['askerId','memberId'],
  requests: ['memberId','requesterId'], certificates: ['memberId'], surveyResponses: ['memberId'], libraryAttempts: ['memberId'], memberHistory: ['memberId'],
  memberDocuments: ['memberId'], tasks: ['assigneeId','memberId'], transferRequests: ['memberId'], notificationReads: ['accountId'], memberEvaluations: ['memberId'], memberDues: ['memberId'] };
const DV_CREATE = ['selfEvaluations','feedbackItems','requests','surveyResponses','libraryAttempts','notificationReads'];
const DV_SELFPATCH = ['activities','sessions','tasks'];                       /* đoàn viên chỉ được sửa phần của chính mình */
const REG_MODE = 'Đoàn viên, thanh niên đăng ký tham gia', ASSIGNED_MODE = 'Đoàn viên, thanh niên được phân công';
const PROFILE_KEYS = ['name','birth','gender','address','parents','group','kind','status','joined','joinDate','admissionPlace','admissionDecision','phone','email','facebook','education','occupation','notes','extra','personalNote','cccd','school'];
const ATT_REQUEST_STATUSES = ['Có mặt đúng giờ','Có mặt muộn','Vắng có phép','Vắng không phép','Được miễn tham gia','Không thuộc diện điểm danh'];
const LABEL_MAP = { 'Vắng có lý do': 'Vắng có phép', 'Vắng không lý do': 'Vắng không phép', 'Đã đăng ký nhưng không tham gia': 'Vắng không phép',
  'Tất cả đoàn viên phải đi': 'Toàn thể đoàn viên, thanh niên', 'Chỉ một số đoàn viên phải đi': 'Đoàn viên, thanh niên được phân công' };
const TEXT_KEYS = ['body','title','message','detail','description','note','target'];

/* ===================== Kho dữ liệu (tệp JSON) ===================== */
let S = null, dirty = false, persistTimer = null;
const now = () => Date.now(), iso = () => new Date().toISOString();
const hex = n => crypto.randomBytes(n).toString('hex');
const sha = s => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
function fail(code, msg, data) { const e = new Error(msg); e.code = code; if (data !== undefined) e.data = data; throw e; }
function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }
function isHex(s, n) { return typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s); }
function same(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function emptyStore() { return { meta: { pepper: hex(32), setupKey: '', rev: 0, createdAt: iso(), labelsMigrated: false }, cols: {}, docs: {}, auth: {}, sessions: {} }; }
function storeFile() { return path.join(DATA, 'store.json'); }
const DATA_ENC_MARKER = 'BALANG-AES-256-GCM-V1';
let cachedDataKeyText = '', cachedDataKeyValue = null;
function dataKey() {
  const raw = String(process.env.BALANG_DATA_KEY || '').trim();
  if (!raw) return null;
  if (raw !== cachedDataKeyText) {
    let key;
    if (/^[a-fA-F0-9]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
    else { try { key = Buffer.from(raw.replace(/^base64url:/i, ''), 'base64url'); } catch (_) { key = Buffer.alloc(0); } }
    if (!key || key.length !== 32) fail('DATA_KEY_INVALID', 'BALANG_DATA_KEY phải là khóa AES 256-bit (32 byte), định dạng base64url hoặc 64 ký tự hex.');
    cachedDataKeyText = raw; cachedDataKeyValue = key;
  }
  return cachedDataKeyValue;
}
function isEncryptedText(value) {
  try { const x = JSON.parse(String(value)); return !!x && x._balangEncrypted === DATA_ENC_MARKER && x.algorithm === 'aes-256-gcm'; } catch (_) { return false; }
}
function encryptText(value) {
  const key = dataKey(); if (!key) return String(value);
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(DATA_ENC_MARKER, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ _balangEncrypted: DATA_ENC_MARKER, algorithm: 'aes-256-gcm', iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ciphertext: encrypted.toString('base64url') });
}
function decryptText(value) {
  const raw = String(value);
  if (!isEncryptedText(raw)) return raw;
  const key = dataKey(); if (!key) fail('DATA_KEY_REQUIRED', 'Dữ liệu đã được mã hóa. Cần khôi phục đúng BALANG_DATA_KEY từ kho bí mật để đọc dữ liệu.');
  try {
    const x = JSON.parse(raw), iv = Buffer.from(x.iv, 'base64url'), tag = Buffer.from(x.tag, 'base64url'), ciphertext = Buffer.from(x.ciphertext, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Sai cấu trúc AES-GCM');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(Buffer.from(DATA_ENC_MARKER, 'utf8')); decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (_) { fail('DATA_DECRYPT_FAILED', 'Không thể giải mã dữ liệu. Khóa BALANG_DATA_KEY không đúng hoặc dữ liệu đã bị thay đổi. Máy chủ từ chối ghi đè dữ liệu.'); }
}
function atomicWrite(file, value) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, value, { mode: 0o600 }); fs.renameSync(tmp, file); try { fs.chmodSync(file, 0o600); } catch (_) {} }
function migrateEncryptedDirectory(dir) {
  if (!dataKey() || !fs.existsSync(dir)) return 0;
  let changed = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name); let st; try { st = fs.lstatSync(file); } catch (_) { continue; }
    if (!st.isFile()) continue;
    const raw = fs.readFileSync(file, 'utf8'); if (isEncryptedText(raw)) continue;
    atomicWrite(file, encryptText(raw)); changed++;
  }
  return changed;
}
function migrateExistingBackups() {
  if (!dataKey()) return;
  const dir = path.join(DATA, 'backups'); if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!/^store-.*\.json$/.test(name)) continue;
    const file = path.join(dir, name), raw = fs.readFileSync(file, 'utf8');
    if (!isEncryptedText(raw)) atomicWrite(file, encryptText(raw));
  }
  migrateEncryptedDirectory(path.join(dir, 'files'));
}
function load() {
  fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true }); fs.mkdirSync(path.join(DATA, 'files'), { recursive: true });
  try {
    const raw = fs.readFileSync(storeFile(), 'utf8'), wasEncrypted = isEncryptedText(raw);
    try { S = JSON.parse(decryptText(raw)); } catch (e) { throw new Error('Không thể đọc/giải mã ' + storeFile() + ': ' + e.message + '. Không tự tạo kho dữ liệu mới để tránh ghi đè dữ liệu cũ.'); }
    if (dataKey() && !wasEncrypted) {
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14), backup = path.join(DATA, 'backups', 'store-' + stamp + '-pre-encryption.json');
      if (!fs.existsSync(backup)) atomicWrite(backup, encryptText(raw));
      dirty = true; /* chuyển đổi sẽ được ghi mã hóa khi khởi động hoàn tất */
    }
  } catch (e) { if (e.code !== 'ENOENT') throw new Error('Không đọc được ' + storeFile() + ': ' + e.message + '. Hãy khôi phục từ data/backups và kiểm tra BALANG_DATA_KEY.'); S = emptyStore(); dirty = true; }
  S.meta = S.meta || {}; if (!S.meta.pepper) S.meta.pepper = hex(32); S.cols = S.cols || {}; S.docs = S.docs || {}; S.auth = S.auth || {}; S.sessions = S.sessions || {}; S.meta.rev = S.meta.rev || 0;
}
function persistNow() {
  clearTimeout(persistTimer); persistTimer = null; if (!dirty) return;
  const tmp = storeFile() + '.tmp', raw = encryptText(JSON.stringify(S)); fs.writeFileSync(tmp, raw, { mode: 0o600 }); fs.renameSync(tmp, storeFile()); try { fs.chmodSync(storeFile(), 0o600); } catch (_) {} dirty = false;
}
function persistSoon() { dirty = true; if (!persistTimer) persistTimer = setTimeout(persistNow, 250); }
function touch() { S.meta.rev++; persistSoon(); }
function backupNow(tag) {
  persistNow(); const d = new Date(), p = n => String(n).padStart(2, '0');
  const name = 'store-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + (tag ? '-' + tag : '') + '.json';
  fs.copyFileSync(storeFile(), path.join(DATA, 'backups', name)); fs.chmodSync(path.join(DATA, 'backups', name), 0o600);
  /* ảnh và giấy chứng nhận nằm ở data/files (mỗi tệp có mã riêng và không bao giờ bị sửa): chép kèm vào backups/files để chỉ cần giữ thư mục backups/ */
  try { const src = path.join(DATA, 'files'), dst = path.join(DATA, 'backups', 'files'); if (fs.existsSync(src)) { fs.mkdirSync(dst, { recursive: true }); fs.readdirSync(src).forEach(f => { const d = path.join(dst, f); if (!fs.existsSync(d)) { fs.copyFileSync(path.join(src, f), d); try { fs.chmodSync(d, 0o600); } catch (_) {} } }); } } catch (e) { console.error('Sao lưu tệp lỗi:', e.message); }
  const all = fs.readdirSync(path.join(DATA, 'backups')).filter(f => /^store-.*\.json$/.test(f)).sort();
  all.slice(0, Math.max(0, all.length - KEEP_BACKUPS)).forEach(f => fs.unlinkSync(path.join(DATA, 'backups', f)));
  return name;
}
function dailyBackupIfNeeded() {
  const d = new Date(), p = n => String(n).padStart(2, '0'), day = 'store-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
  if (!fs.existsSync(storeFile())) return;
  if (!fs.readdirSync(path.join(DATA, 'backups')).some(f => f.startsWith(day))) backupNow('auto');
}
/* ---- bộ sưu tập ---- */
function col(c) { return S.cols[c] || (S.cols[c] = {}); }
function colGet(c, id) { const e = col(c)[String(id)]; return e ? { id: String(id), rec: e.rec, ver: e.ver } : null; }
function colList(c) { return Object.keys(col(c)).map(id => ({ id, rec: col(c)[id].rec, ver: col(c)[id].ver })); }
function colPut(c, rec, who) { const cur = col(c)[String(rec.id)], ver = cur ? cur.ver + 1 : 1; col(c)[String(rec.id)] = { rec, ver, updatedAt: iso(), updatedBy: who || '' }; touch(); return ver; }
function colDel(c, id) { const had = !!col(c)[String(id)]; delete col(c)[String(id)]; if (had) touch(); return had; }
function docGet(k) { const d = S.docs[k]; return d ? d.v : undefined; }
function docPut(k, v, who) { S.docs[k] = { v, updatedAt: iso(), updatedBy: who || '' }; touch(); }
/* ---- tệp lớn (ảnh): tách khỏi bản ghi, lưu ở data/files ---- */
function offload(v) {
  if (typeof v === 'string') {
    if (v.length > 20000 && v.startsWith('data:')) { const id = hex(16); fs.writeFileSync(path.join(DATA, 'files', id), encryptText(v), { mode: 0o600 }); return 'drive:' + id; }
    return v;
  }
  if (Array.isArray(v)) return v.map(offload);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = offload(v[k]); return o; }
  return v;
}
function fileData(id) { if (!/^[0-9a-f]{32}$/.test(id)) fail('BAD_INPUT', 'Mã tệp không hợp lệ'); try { return decryptText(fs.readFileSync(path.join(DATA, 'files', id), 'utf8')); } catch (e) { if (e && ['DATA_DECRYPT_FAILED','DATA_KEY_REQUIRED','DATA_KEY_INVALID'].includes(e.code)) throw e; fail('NOT_FOUND', 'Không tìm thấy tệp'); } }
/* ---- chuyển nhãn cũ → mới (một lần khi khởi động; an toàn chạy lại) ---- */
function walkMigrate(v, depth) {
  let n = 0; if (depth > 10 || v == null || typeof v !== 'object') return 0;
  for (const k of Object.keys(v)) {
    const x = v[k];
    if (typeof x === 'string') {
      if (Object.prototype.hasOwnProperty.call(LABEL_MAP, x)) { v[k] = LABEL_MAP[x]; n++; }
      else if (TEXT_KEYS.includes(k)) { let y = x; for (const a of Object.keys(LABEL_MAP)) if (y.includes(a)) y = y.split(a).join(LABEL_MAP[a]); if (y !== x) { v[k] = y; n++; } }
    } else if (x && typeof x === 'object') n += walkMigrate(x, depth + 1);
  }
  return n;
}
function migrateLabels() {
  let n = 0;
  for (const c of Object.keys(S.cols)) for (const id of Object.keys(S.cols[c])) { const e = S.cols[c][id], k = walkMigrate(e.rec, 0); if (k) { e.ver++; n += k; } }
  for (const k of Object.keys(S.docs)) n += walkMigrate(S.docs[k], 0);
  S.meta.labelsMigrated = true; if (n) { touch(); console.log('Đã chuyển ' + n + ' nhãn cũ sang nhãn mới.'); }
}

/* ===================== Xác thực ===================== */
const pepper = () => S.meta.pepper;
const hmac = (msg, key) => crypto.createHmac('sha256', key).update(String(msg), 'utf8').digest('hex');
const verifier = (derived, id) => hmac(derived + '|' + id, pepper());
const recoveryHash = (code, id) => hmac('rec|' + String(code).replace(/[^0-9A-Za-z]/g, '').toUpperCase() + '|' + id, pepper());
function newRecovery() { return hex(13).toUpperCase().slice(0, 25).match(/.{5}/g).join('-'); }
function authFindByUser(u) { u = norm(u); for (const id of Object.keys(S.auth)) if (S.auth[id].username === u) return id; return null; }
function authPut(id, username, salt, derived, mustChange, recovery) {
  const a = S.auth[id] || (S.auth[id] = { fail: 0, lockUntil: 0 });
  a.username = norm(username); a.salt = salt; a.verifier = verifier(derived, id); a.fail = 0; a.lockUntil = 0; a.lockStage = 0; a.autoLocked = false; a.loginStates = {}; a.mustChange = mustChange ? 1 : 0;
  if (recovery) a.recovery = recoveryHash(recovery, id); a.updatedAt = iso(); persistSoon();
}
const uname = a => a.username || a.name;
const safeAccount = a => ({ id: a.id, name: a.name, username: uname(a), role: a.role, status: a.status, memberId: a.memberId || '' });
function newSession(accountId) {
  const tok = hex(32), t = now();
  for (const h of Object.keys(S.sessions)) if (!S.sessions[h] || S.sessions[h].exp < t || t - Number(S.sessions[h].lastActivity || S.sessions[h].createdAt || 0) >= SESSION_IDLE_MS) delete S.sessions[h];
  S.sessions[sha(tok)] = { accountId, createdAt: t, lastActivity: t, exp: t + SESSION_MS, strongAuth: true }; persistSoon(); return tok;
}
function dropSessions(accountId, keepHash) { for (const h of Object.keys(S.sessions)) if (S.sessions[h].accountId === accountId && h !== keepHash) delete S.sessions[h]; persistSoon(); }
function authCtx(token, action) {
  if (!token) fail('AUTH', 'Chưa đăng nhập');
  const h = sha(token), s = S.sessions[h];
  if (!s) fail('AUTH', 'Phiên không hợp lệ');
  const t = now(), lastActivity = Number(s.lastActivity || s.createdAt || 0);
  if (s.exp < t) { delete S.sessions[h]; persistSoon(); fail('AUTH', 'Phiên đã hết hạn'); }
  if (!s.strongAuth) { delete S.sessions[h]; persistSoon(); fail('AUTH', 'Phiên cũ chưa xác minh Passkey. Vui lòng đăng nhập lại.'); }
  if (!lastActivity || t - lastActivity >= SESSION_IDLE_MS) { delete S.sessions[h]; persistSoon(); fail('AUTH_IDLE', 'Phiên đã tự hết hạn sau 30 phút không hoạt động. Vui lòng đăng nhập lại.'); }
  /* Chỉ endpoint activity do frontend gửi sau thao tác người dùng mới gia hạn; ping, đồng bộ nền và API nghiệp vụ không gia hạn phiên. */
  if (action === 'activity') { s.lastActivity = t; persistSoon(); }
  const acc = colGet('accounts', s.accountId);
  if (!acc || acc.rec.status !== 'Đang hoạt động') fail('AUTH', 'Tài khoản không còn hoạt động');
  const m = acc.rec.memberId ? colGet('members', acc.rec.memberId) : null;
  return { account: acc.rec, role: acc.rec.role, memberId: acc.rec.memberId || '', memberName: m ? String(m.rec.name || '') : '', hash: h };
}
function loginResult(acc, mustChange, extra) { return Object.assign({ token: newSession(acc.id), account: safeAccount(acc), mustChange: !!mustChange }, extra || {}); }
function countBt() { return colList('accounts').filter(x => x.rec.role === 'Bí thư' && x.rec.status === 'Đang hoạt động').length; }

/* ===================== Phân quyền (kiểm tra ở máy chủ) ===================== */
const has = (a, x) => a.indexOf(x) >= 0;
function readMode(role, c) {
  /* Trạng thái đã đọc là dữ liệu riêng của từng tài khoản, kể cả Bí thư/BCH. */
  if (c === 'notificationReads') return 'own';
  if (role === 'Bí thư') return 'all';
  if (has(ADMIN_ONLY, c)) return 'none';
  if (BCH[role]) return 'all';
  if (has(BCH_ONLY, c)) return 'none';
  if (OWN[c]) return 'own';
  return has(PUBLIC_READ, c) ? 'all' : 'none';
}
function writeMode(role, c) {
  if (has(SERVER_ONLY, c)) return '';
  /* Biên nhận đã đọc chỉ được thêm mới; không sửa hoặc xóa và không dùng chung giữa tài khoản. */
  if (c === 'notificationReads') return 'append';
  if (has(APPEND_ONLY, c)) return 'append';
  if (role === 'Bí thư') return 'all';
  if (BCH[role]) return c === 'accounts' ? '' : 'all';
  if (has(DV_CREATE, c)) return 'own';
  if (has(DV_SELFPATCH, c)) return 'selfpatch';
  return '';
}
function ownerOf(ctx, c, rec) {
  const f = OWN[c] || ['memberId'], m = String(ctx.memberId || '');
  for (const k of f) { const exp = (k === 'accountId' || (k === 'id' && c === 'accounts')) ? String(ctx.account.id) : m; if (exp && String(rec[k] || '') === exp) return true; }
  if (c === 'tasks' && ctx.memberName && rec.assignee && norm(rec.assignee) === norm(ctx.memberName)) return true;   /* nhiệm vụ giao theo tên */
  return false;
}
function noticeNorm(value) {
  return String(value == null ? '' : value).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
}
function noticeIds(rec, key, fallbackKey) {
  let values = Array.isArray(rec && rec[key]) ? rec[key] : [];
  if (!Array.isArray(rec && rec[key]) && fallbackKey && typeof (rec && rec[fallbackKey]) === 'string') values = rec[fallbackKey].split(',');
  return [...new Set(values.map(v => String(v == null ? '' : v).trim()).filter(Boolean))];
}
/* Đích thông báo phải là snapshot bất biến do máy chủ tạo. Không tra lại danh sách hoạt động khi đọc. */
function notificationVisible(ctx, rec) {
  if (!rec || typeof rec !== 'object' || Number(rec.recipientSnapshotVersion) !== 1) return false;
  const ids = Array.isArray(rec.recipientAccountIds) ? rec.recipientAccountIds.map(String) : [];
  return !!ctx.account && ids.includes(String(ctx.account.id));
}
function activeAccounts() {
  return colList('accounts').filter(x => x.rec && x.rec.status === 'Đang hoạt động' && ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'].includes(String(x.rec.role || '')));
}
function targetKey(value) { return noticeNorm(value).replace(/[,:;()\[\]{}]/g, ' ').replace(/\s+/g, ' ').trim(); }
function accountIdsForMembers(memberIds) {
  const wanted = new Set((memberIds || []).map(String));
  return activeAccounts().filter(x => wanted.has(String(x.rec.memberId || ''))).map(x => x.id);
}
function resolveTargetAccounts(target, memberIds) {
  const key = targetKey(target), accts = activeAccounts();
  const roles = {
    'toan chi doan': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'ca chi doan': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'cong khai': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'tat ca': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'all': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'everyone': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'toan the doan vien thanh nien': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'toan the doan vien, thanh nien': ['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'],
    'bch': ['Bí thư','Phó Bí thư','Ủy viên BCH'],
    'ban chap hanh': ['Bí thư','Phó Bí thư','Ủy viên BCH'],
    'bi thu': ['Bí thư'],
    'pho bi thu': ['Phó Bí thư'],
    'uy vien bch': ['Ủy viên BCH'],
    'uy vien ban chap hanh': ['Ủy viên BCH'],
    'doan vien': ['Đoàn viên'],
    'doan vien khong thuoc bch': ['Đoàn viên'],
    'cac doan vien': ['Đoàn viên']
  };
  if (roles[key]) return accts.filter(x => roles[key].includes(String(x.rec.role || ''))).map(x => x.id);
  if (['chon mot so nguoi','mot so nguoi','nguoi duoc chon','doan vien thanh nien duoc phan cong','doan vien, thanh nien duoc phan cong','doan vien thanh nien dang ky tham gia','doan vien, thanh nien dang ky tham gia'].includes(key)) return accountIdsForMembers(memberIds || []);
  return [];
}
function activityRecipientAccountIds(activity, modeOverride) {
  if (!activity || typeof activity !== 'object') return [];
  let mode = String(modeOverride || activity.notifyTarget || '').toUpperCase();
  const requiredMode = noticeNorm(activity.requiredMode || '');
  if (!mode) mode = requiredMode === noticeNorm(REG_MODE) ? 'REG' : (requiredMode === noticeNorm(ASSIGNED_MODE) ? 'REQ' : 'ALL');
  if (mode === 'ALL') return resolveTargetAccounts('Toàn Chi đoàn');
  if (mode === 'REQ') return accountIdsForMembers(Array.isArray(activity.requiredMembers) ? activity.requiredMembers : []);
  if (mode === 'PICK') return accountIdsForMembers(Array.isArray(activity.notifyIds) ? activity.notifyIds : []);
  if (mode === 'REG') {
    const ids = Object.keys(activity.attendees || {}).filter(mid => /^đăng ký/i.test(String(activity.attendees[mid] || '')));
    return accountIdsForMembers(ids);
  }
  return [];
}
function freezeNotification(rec, recipientAccountIds, source) {
  const unique = [...new Set((recipientAccountIds || []).map(String).filter(Boolean))];
  rec.recipientAccountIds = unique;
  rec.recipientSnapshotVersion = 1;
  rec.recipientCount = unique.length;
  rec.deliveryFrozenAt = rec.deliveryFrozenAt || iso();
  rec.deliverySource = source || rec.deliverySource || 'server';
  rec.deliveryStatus = unique.length ? 'ready' : 'no_recipients';
  return rec;
}
function createSystemNotification(payload, recipientAccountIds, who) {
  const systemKey = String(payload.systemKey || '');
  if (systemKey && colList('notifications').some(x => String(x.rec.systemKey || '') === systemKey)) return null;
  const rec = Object.assign({ id: 'TB-' + hex(6).toUpperCase(), date: iso().slice(0,10), createdAt: iso(), sender: 'Hệ thống', read: false, systemGenerated: true }, payload);
  freezeNotification(rec, recipientAccountIds, 'server');
  colPut('notifications', rec, 'server:' + String(who || 'system'));
  return rec;
}
function legacyActivityRecipients(rec) {
  /* V1433 chưa lưu snapshot người nhận. Không được suy ra người nhận cũ từ danh sách hoạt động hiện tại vì danh sách có thể đã đổi. */
  const explicit = noticeIds(rec, 'recipientIds', 'recipients');
  return explicit.length ? accountIdsForMembers(explicit) : [];
}
/* Nâng cấp một lần các bản tin V1433. Không rõ đích hoặc hoạt động đã mất => không có người nhận. */
function migrateNotificationRecipients() {
  let migrated = 0;
  colList('notifications').forEach(row => {
    const rec = row.rec || {};
    if (Number(rec.recipientSnapshotVersion) === 1 && Array.isArray(rec.recipientAccountIds)) return;
    let ids = [];
    if (rec.eventType === 'request-notice' || rec.eventType === 'profile-request') ids = resolveTargetAccounts('Bí thư');
    else if (rec.eventType === 'request-result' && rec.requestId) { const req = colGet('requests', String(rec.requestId)); ids = req ? accountIdsForMembers([req.rec.memberId]) : resolveTargetAccounts(rec.target || rec.audience || '', noticeIds(rec, 'recipientIds', 'recipients')); }
    else if (rec.eventType === 'request-assigned' && rec.requestId) { const req = colGet('requests', String(rec.requestId)); ids = req && req.rec.assignedToAccountId ? [String(req.rec.assignedToAccountId)] : []; }
    else if (rec.activityId) ids = legacyActivityRecipients(rec);
    else ids = resolveTargetAccounts(rec.target || rec.audience || '', noticeIds(rec, 'recipientIds', 'recipients'));
    freezeNotification(rec, ids, 'migration-v1434');
    rec.deliveryMigratedFrom = 'V1433';
    colPut('notifications', rec, 'server:migration-v1434');
    migrated++;
  });
  if (migrated) console.log('V1434: đã cố định danh sách người nhận cho ' + migrated + ' thông báo cũ.');
}

function visible(ctx, c, rec) {
  const role = ctx.role, mode = readMode(role, c);
  if (mode === 'none') return false;
  if (c === 'notifications') return notificationVisible(ctx, rec);
  if (c === 'requests') {
    if (role === 'Bí thư') return true;
    if (BCH[role]) return String(rec.assignedToAccountId || '') === String(ctx.account.id) || ownerOf(ctx, c, rec);
    return ownerOf(ctx, c, rec);
  }
  if (mode === 'own') return ownerOf(ctx, c, rec);
  if (c === 'mapPoints' && !BCH[role] && !['Đã công khai', 'Đã xác minh'].includes(String(rec.status || ''))) return false;
  if (role === 'Đoàn viên' && c === 'news' && /nháp/i.test(String(rec.status || ''))) return false;
  return true;
}
function grantMode(ctx, permission) {
  if (!ctx || ctx.role === 'Bí thư') return 'edit';
  const all = docGet('userGrants') || {}, personal = all[String(ctx.account.id)] || {}, role = all['role:' + String(ctx.role)] || {};
  const value = Object.prototype.hasOwnProperty.call(personal, permission) ? personal[permission] : role[permission];
  if (value === true || value === 'edit') return 'edit'; if (value === 'comment') return 'comment'; if (value === 'view') return 'view'; return 'none';
}
const J = v => JSON.stringify(v === undefined ? null : v);
/* ---- V1429+: BCH ngoài Bí thư chỉ ghi được khi được cấp khóa *_edit tương ứng (trước đây chỉ members/attendance/requests được kiểm tra) ---- */
const SEC_ONLY = ['financeCampaigns','financeLedger','bookPermissions','periods'];   /* chỉ Bí thư được ghi */
const ANY_EDIT = ['activities_edit','tasks_edit','news_edit','awards_edit','attendance_edit','requests_approve','members_edit','surveys_edit','kpi_edit','honours_edit','tradition_edit'];
const NEED = {   /* bộ sưu tập -> khóa (chỉ cần MỘT khóa) để ghi; del = khóa để xóa nếu khác */
  activities: { edit: ['activities_edit'], del: ['activities_delete'] },
  sessions: { edit: ['activities_edit','attendance_edit'] },
  tasks: { edit: ['tasks_edit'], del: ['tasks_delete'] },
  news: { edit: ['news_edit'], del: ['news_delete'] },
  tradition: { edit: ['tradition_edit','honours_edit'], del: ['tradition_delete','honours_edit'] },
  honours: { edit: ['honours_edit','tradition_edit'] }, honourPages: { edit: ['honours_edit','tradition_edit'] },
  awards: { edit: ['awards_edit'] }, certificates: { edit: ['awards_edit'] },
  bch: { edit: ['bch_edit'] }, historicalBch: { edit: ['bch_edit'] },
  surveys: { edit: ['surveys_edit'] }, media: { edit: ['media_edit'] },
  kpi: { edit: ['kpi_edit'] }, memberEvaluations: { edit: ['kpi_edit'] }, evaluationAssignments: { edit: ['kpi_edit'] },
  evaluationWorkflowLogs: { edit: ['kpi_edit'] }, evaluationReviewHistory: { edit: ['kpi_edit'] },
  notifications: { edit: ['notifications_edit'], del: ['notifications_delete'] },
  organizationUnits: { edit: ['members_edit','member_transfer_approve'] }, organizationTerms: { edit: ['members_edit','member_transfer_approve'] },
  memberHistory: { edit: ['members_edit','member_transfer_approve','requests_approve'] }, memberDocuments: { edit: ['members_edit','member_transfer_approve'] },
  transferRequests: { edit: ['members_edit','member_transfer_approve'] }, memberDues: { edit: ['members_edit'] }, memberMovements: { edit: ['members_edit','member_transfer_approve'] },
  bookEntries: { edit: ANY_EDIT }, bookEntryLinks: { edit: ANY_EDIT }, bookEntryHistory: { edit: ANY_EDIT }, bookApprovalHistory: { edit: ANY_EDIT }
};
['libraryItems','libraryQuestions','libraryExams','libraryApprovalDelegates','libraryMigrationV128'].forEach(k => { NEED[k] = { edit: ['library_edit','library_exam_manage','media_edit'] }; });
['NEW01','NEW02','NEW03','NEW03Templates','NEW04','NEW05','NEW06','NEW06Transactions','NEW07','NEW08','NEW09','NEW03Versions','NEW04ConfigHistory','NEW08Evaluations','NEW09Confirmations','NEW01HandoverHistory']
  .forEach(k => { NEED[k] = { edit: ['extended_edit','extended_approve'] }; });
function gateReason(ctx, c, del) {
  if (!BCH[ctx.role] || ctx.role === 'Bí thư') return '';
  if (has(SEC_ONLY, c)) return 'secretary_only';
  const n = NEED[c]; if (!n) return '';
  const keys = (del && n.del) ? n.del : n.edit;
  return keys.some(k => grantMode(ctx, k) === 'edit') ? '' : 'forbidden_need_' + keys[0];
}
/* Dữ liệu nhạy cảm và snapshot người nhận không gửi nguyên danh sách tài khoản xuống trình duyệt. */
function redact(ctx, c, rec) {
  if (!rec || typeof rec !== 'object') return rec;
  if (c === 'notifications') {
    const o = Object.assign({}, rec);
    delete o.recipientAccountIds; delete o.recipientAccounts; delete o.recipientIds; delete o.recipients;
    delete o.recipientSnapshot; delete o.recipientSnapshotAccountIds;
    delete o.createdByAccountId; delete o.updatedByAccountId;
    o.__recipientAuthorized = true; /* máy chủ đã lọc chính xác trước khi trả bản ghi */
    return o;
  }
  if (ctx.role === 'Bí thư') return rec;
  if (c === 'mapPoints' && !BCH[ctx.role]) {
    const o = Object.assign({}, rec);
    ['createdBy','updatedBy','createdByAccountId','updatedByAccountId','internalNotes','privateAddress'].forEach(k => { delete o[k]; });
    return o;
  }
  if (c === 'members' && Object.prototype.hasOwnProperty.call(rec, 'cccd') && !ownerOf(ctx, c, rec)) { const o = Object.assign({}, rec); delete o.cccd; return o; }
  if (c === 'requests' && rec.changes && typeof rec.changes === 'object' && Object.prototype.hasOwnProperty.call(rec.changes, 'cccd') && !ownerOf(ctx, c, rec)) {
    const o = Object.assign({}, rec); o.changes = Object.assign({}, rec.changes); delete o.changes.cccd; return o;
  }
  return rec;
}

/* Phòng thủ chiều sâu chống XSS: dữ liệu ứng dụng là văn bản thuần, nên thay < > thô bằng dạng toàn chiều rộng trước khi lưu */
function defang(v, d) {
  d = d || 0; if (d > 12) return v;
  if (typeof v === 'string') return (v.charCodeAt(0) === 100 && /^data:/.test(v)) ? v : v.replace(/</g, '\uFF1C').replace(/>/g, '\uFF1E');
  if (Array.isArray(v)) return v.map(x => defang(x, d + 1));
  if (v && typeof v === 'object') { const o = {}; Object.keys(v).forEach(k => { o[k] = defang(v[k], d + 1); }); return o; }
  return v;
}

/* Đoàn viên chỉ được thay phần của CHÍNH MÌNH trong hoạt động (đăng ký/bận) và nhiệm vụ (nộp báo cáo). */
function selfPatchReason(ctx, c, cur, next) {
  const mid = String(ctx.memberId || ''); if (!cur || !mid) return 'forbidden';
  const a = cur.rec, b = next, keys = new Set(Object.keys(a).concat(Object.keys(b)));
  if (c === 'activities') {
    const maps = ['attendees', 'responseNotes', 'absenceRequests'];
    for (const k of keys) {
      if (k === 'id' || k === 'updatedAt' || k === '__v') continue;
      if (k === 'requiredMembers' && (a.requiredMode === REG_MODE || b.requiredMode === REG_MODE)) continue;   /* máy chủ tự tính lại */
      if (maps.includes(k)) {
        const ma = a[k] || {}, mb = b[k] || {};
        for (const kk of new Set(Object.keys(ma).concat(Object.keys(mb)))) { if (kk === mid) continue; if (J(ma[kk]) !== J(mb[kk])) return 'activity_other_member'; }
        continue;
      }
      if (J(a[k]) !== J(b[k])) return 'activity_field_forbidden';
    }
    const mine = b.attendees && b.attendees[mid], was = a.attendees && a.attendees[mid];
    const myNote = b.responseNotes && b.responseNotes[mid], oldNote = a.responseNotes && a.responseNotes[mid];
    const responseChanged = J(mine) !== J(was), noteChanged = J(myNote) !== J(oldNote);
    if (mine !== undefined && !['Đăng ký tham gia', 'Bận không tham gia', 'Chưa xác nhận'].includes(String(mine))) return 'activity_bad_value';
    if (responseChanged || noteChanged) {
      if (String(a.status || '') === 'Đã kết thúc' || a.endedAt) return 'activity_ended';
      if (String(b.requiredMode || '') === ASSIGNED_MODE && !(b.requiredMembers || []).some(x => String(x) === mid)) return 'activity_not_assigned';
      if (mine === 'Bận không tham gia' && !String(myNote || '').trim()) return 'activity_busy_reason_required';
      if (mine !== 'Bận không tham gia' && String(myNote || '').trim()) return 'activity_reason_unexpected';
    }
    if (responseChanged && b.registrationEndAt && String(b.status || '') !== 'Đang mở đăng ký') {
      const t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.registrationEndAt) ? new Date(b.registrationEndAt + ':00+07:00').getTime() : new Date(b.registrationEndAt).getTime();
      if (isFinite(t) && now() > t) return 'registration_closed';
    }
    return '';
  }
  if (c === 'sessions') {
    const allowed = new Set(['id','attendees','responseNotes','updatedAt','__v']);
    for (const k of keys) {
      if (k === 'attendees' || k === 'responseNotes') {
        const before = a[k] || {}, after = b[k] || {};
        for (const memberKey of new Set(Object.keys(before).concat(Object.keys(after)))) {
          if (memberKey !== mid && J(before[memberKey]) !== J(after[memberKey])) return 'session_other_member';
        }
      } else if (!allowed.has(k) && J(a[k]) !== J(b[k])) return 'session_field_forbidden';
    }
    const activity = colGet('activities', String(a.activityId || ''));
    if (!activity) return 'session_activity_missing';
    if (sessionClosed(a, activity.rec)) return 'session_closed';
    if (!sessionAllowsResponse(a, activity.rec, mid)) return 'session_registration_not_open';
    const response = b.attendees && b.attendees[mid];
    const note = String((b.responseNotes || {})[mid] || '').trim();
    if (response !== undefined && !['Đăng ký tham gia','Bận không tham gia','Chưa xác nhận'].includes(String(response))) return 'session_response_invalid';
    if (response === 'Bận không tham gia' && !note) return 'session_busy_reason_required';
    if (response !== 'Bận không tham gia' && note) return 'session_reason_unexpected';
    const closeAt = a.registrationEndAt || activity.rec.registrationEndAt || '';
    if (closeAt) {
      const end = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(closeAt) ? new Date(closeAt + ':00+07:00').getTime() : Date.parse(closeAt);
      if (Number.isFinite(end) && now() > end) return 'session_registration_closed';
    }
    return '';
  }
  if (c === 'tasks') {
    if (!ownerOf(ctx, 'tasks', a)) return 'task_not_assigned';
    if (a.completedSubmittedAt || a.submittedAt) return 'task_already_submitted';
    const allow = ['completion','proofFile','completedSubmittedAt','submittedAt','submittedBy','submittedMemberId','completedAt','status','submissionTiming','submissionDueAt','updatedAt','id','__v'];
    for (const k of keys) if (!allow.includes(k) && J(a[k]) !== J(b[k])) return 'task_field_forbidden';
    if (J(a.status) !== J(b.status) && b.status !== 'Chờ xác nhận') return 'task_status_forbidden';
    if (b.submittedMemberId && String(b.submittedMemberId) !== mid) return 'task_owner';
    return '';
  }
  return 'forbidden';
}
function recomputeRegistered(rec) {
  if (rec && rec.requiredMode === REG_MODE) rec.requiredMembers = Object.keys(rec.attendees || {}).filter(id => rec.attendees[id] === 'Đăng ký tham gia').sort();
}
function noticeForRequest(rec, who) {
  const labels = rec.type === 'Cập nhật hồ sơ' ? Object.keys(rec.changes || {}).concat(rec.photoData ? ['ảnh đại diện'] : []).join(', ') : '';
  const title = rec.type === 'Cập nhật hồ sơ' ? 'Đề nghị cập nhật hồ sơ: ' + rec.memberName : rec.type === 'Điều chỉnh điểm danh' ? 'Đề nghị điều chỉnh điểm danh: ' + rec.memberName : 'Yêu cầu mới (' + (rec.type || 'khác') + '): ' + rec.memberName;
  const t = iso();
  const sessionLabel = rec.sessionName ? ' tại buổi ' + String(rec.sessionName) : '';
  const activityLabel = rec.activityName ? ' của hoạt động ' + String(rec.activityName) : '';
  return createSystemNotification({ id: 'REQ-IN-' + rec.id, title, body: rec.memberName + ' gửi ' + (rec.type || 'yêu cầu') + sessionLabel + activityLabel + (labels ? ' (' + labels + ')' : '') + (rec.reason ? '. Lý do: ' + String(rec.reason).slice(0, 200) : '') + '. Mở mục “Yêu cầu & xin phép” để tiếp nhận và phân công xử lý.',
    target: 'Bí thư', audience: 'Bí thư', date: t.slice(0, 10), createdAt: t, sender: rec.memberName, eventType: 'request-notice', requestId: rec.id, systemKey: 'REQUEST-IN:' + rec.id }, resolveTargetAccounts('Bí thư'), who);
}
function noticeForAssignment(rec, accountId, who) {
  const a = colGet('accounts', accountId); if (!a) return null;
  return createSystemNotification({ id: 'REQ-ASG-' + rec.id + '-' + accountId, title: 'Bạn được phân công xử lý yêu cầu', body: 'Bí thư đã giao yêu cầu của ' + String(rec.memberName || 'đoàn viên') + ' (' + String(rec.type || 'yêu cầu') + ') cho bạn. Vui lòng mở mục “Yêu cầu & xin phép” để xử lý.', target: 'Chọn một số người', audience: 'Chọn một số người', sender: 'Bí thư', eventType: 'request-assigned', requestId: rec.id, systemKey: 'REQUEST-ASG:' + rec.id + ':' + accountId }, [accountId], who);
}
function noticeForRequestResult(rec, who) {
  const ids = accountIdsForMembers([String(rec.memberId || '')]); if (!ids.length) return null;
  return createSystemNotification({ id: 'REQ-OUT-' + rec.id, title: 'Kết quả yêu cầu ' + String(rec.type || '') + ': ' + String(rec.status || ''), body: rec.reviewNote ? 'Ghi chú của BCH: ' + String(rec.reviewNote).slice(0, 500) : 'Bí thư/BCH đã xử lý yêu cầu của bạn.', target: 'Chọn một số người', audience: 'Chọn một số người', sender: rec.reviewer || 'Chi đoàn', eventType: 'request-result', requestId: rec.id, systemKey: 'REQUEST-RESULT:' + rec.id }, ids, who);
}
function noticeForActivity(rec, who, reminder) {
  const ids = activityRecipientAccountIds(rec);
  if (!ids.length) return null;
  const title = reminder ? 'Nhắc hoạt động sắp diễn ra: ' + String(rec.name || 'Hoạt động') : 'Mời tham gia hoạt động: ' + String(rec.name || 'Hoạt động mới');
  return createSystemNotification({ id: (reminder ? 'ACT-REM-' : 'ACT-NEW-') + rec.id, activityId: rec.id, title,
    body: String(rec.date || '') + ' · ' + String(rec.time || rec.startTime || '') + ' · ' + String(rec.place || '') + '. Vui lòng mở mục Hoạt động để xem chi tiết và phản hồi.',
    target: 'Chọn một số người', audience: 'Chọn một số người', sender: 'Hệ thống', eventType: reminder ? 'activity-reminder' : 'activity-invite', systemKey: (reminder ? 'ACTIVITY-24H:' : 'ACTIVITY-CREATED:') + rec.id + ':' + String(rec.date || '') + ':' + String(rec.time || rec.startTime || '') }, ids, who);
}
function noticeForRegistration(activity, memberId, who) {
  const ids = accountIdsForMembers([String(memberId)]); if (!ids.length) return null;
  return createSystemNotification({ id: 'ACT-REG-' + activity.id + '-' + memberId, activityId: activity.id, title: 'Đã ghi nhận đăng ký hoạt động: ' + String(activity.name || ''), body: 'Hệ thống đã ghi nhận bạn đăng ký tham gia hoạt động. Vui lòng xem thời gian và địa điểm trong mục Hoạt động.', target: 'Chọn một số người', audience: 'Chọn một số người', sender: 'Hệ thống', eventType: 'activity-registration', systemKey: 'ACTIVITY-REGISTRATION:' + activity.id + ':' + memberId }, ids, who);
}
function noticeForTask(task, who, reminderKind) {
  let memberId = String(task.assigneeId || task.memberId || '');
  if (!memberId) {
    const name = norm(task.assignee || task.assigneeName || task.member || '');
    const matches = colList('members').filter(x => norm(x.rec.name || '') === name);
    if (matches.length === 1) memberId = matches[0].id;
  }
  const ids = accountIdsForMembers(memberId ? [memberId] : []); if (!ids.length) return null;
  const title = reminderKind === 'overdue' ? 'Nhiệm vụ quá hạn: ' : reminderKind === 'soon' ? 'Nhiệm vụ sắp đến hạn: ' : 'Bạn được giao nhiệm vụ: ';
  const due = task.dueAt || task.due || task.deadline || task.submissionDueAt || '';
  return createSystemNotification({ id: 'TASK-' + reminderKind + '-' + task.id, taskId: task.id, title: title + String(task.name || task.title || 'Nhiệm vụ'), body: 'Hạn hoàn thành: ' + String(due) + '. Vui lòng mở mục Nhiệm vụ để xem và thực hiện.', target: 'Chọn một số người', audience: 'Chọn một số người', sender: 'Hệ thống', eventType: 'task-' + reminderKind, systemKey: 'TASK-' + reminderKind.toUpperCase() + ':' + task.id + ':' + memberId + ':' + String(reminderKind === 'overdue' ? new Date().toISOString().slice(0,10) : due) }, ids, who);
}
function memberIdFromValue(value) {
  const raw = String(value == null ? '' : value).trim(); if (!raw) return '';
  const exact = colGet('members', raw); if (exact) return raw;
  const account = colGet('accounts', raw); if (account && account.rec.memberId && colGet('members', account.rec.memberId)) return String(account.rec.memberId);
  const matches = colList('members').filter(x => norm(x.rec.name || '') === norm(raw));
  return matches.length === 1 ? matches[0].id : '';
}
function noticeToMembers(payload, memberIds, who) {
  const ids = accountIdsForMembers(memberIds || []); if (!ids.length) return null;
  return createSystemNotification(Object.assign({ target: 'Chọn một số người', audience: 'Chọn một số người' }, payload), ids, who);
}
function noticeToRole(payload, target, who) {
  const ids = resolveTargetAccounts(target);
  if (!ids.length) return null;
  return createSystemNotification(Object.assign({ target, audience: target }, payload), ids, who);
}
function notifyDataChange(collection, oldRec, rec, who) {
  const isNew = !oldRec;
  if (collection === 'tasks') {
    const changedAssignee = isNew || String(oldRec.assigneeId || oldRec.memberId || oldRec.assignee || oldRec.assigneeName || '') !== String(rec.assigneeId || rec.memberId || rec.assignee || rec.assigneeName || '');
    if (changedAssignee) noticeForTask(rec, who, 'assigned');
    return;
  }
  if (collection === 'attendance' && (isNew || String(oldRec.status || '') !== String(rec.status || ''))) {
    const mid = memberIdFromValue(rec.memberId || rec.member || rec.memberName);
    if (mid) noticeToMembers({ id: 'ATT-NOTICE-' + rec.id, title: 'Cập nhật điểm danh', body: 'Trạng thái điểm danh của bạn: ' + String(rec.status || 'đã cập nhật') + (rec.checkedAt ? ' · ' + String(rec.checkedAt) : '') + '. Vui lòng mở mục Điểm danh để xem chi tiết.', sender: 'Hệ thống', eventType: 'attendance-update', systemKey: 'ATTENDANCE:' + String(rec.id || (rec.activityId + ':' + mid)) + ':' + String(rec.status || '') }, [mid], who);
    return;
  }
  if (collection === 'selfEvaluations' && isNew) {
    noticeToRole({ id: 'EVAL-IN-' + rec.id, title: 'Có phiếu tự đánh giá mới', body: String(rec.memberName || rec.memberId || 'Đoàn viên') + ' đã gửi phiếu tự đánh giá' + (rec.period ? ' kỳ ' + String(rec.period) : '') + '. Vui lòng tiếp nhận và phân công đánh giá.', eventType: 'evaluation-submitted', systemKey: 'EVALUATION-IN:' + rec.id, sender: 'Hệ thống' }, 'BCH', who);
    return;
  }
  if (collection === 'awards' && isNew) {
    const mid = memberIdFromValue(rec.memberId || rec.member || rec.memberName || rec.person);
    if (mid) noticeToMembers({ id: 'AWARD-' + rec.id, title: 'Bạn được ghi nhận khen thưởng', body: String(rec.title || rec.name || 'Thành tích') + (rec.date ? ' · ' + String(rec.date) : '') + '. Vui lòng mở mục Khen thưởng để xem chi tiết.', eventType: 'award-added', systemKey: 'AWARD:' + rec.id, sender: 'Hệ thống' }, [mid], who);
    return;
  }
  if (collection === 'news' && (isNew || (oldRec.status !== 'Đã xuất bản' && rec.status === 'Đã xuất bản')) && (!rec.status || rec.status === 'Đã xuất bản')) {
    const target = rec.audience || 'Toàn Chi đoàn';
    noticeToRole({ id: 'NEWS-' + rec.id, title: 'Tin tức mới: ' + String(rec.title || 'Bài viết mới'), body: String(rec.summary || rec.body || 'Đã có bài viết mới được đăng.') , eventType: 'news-published', systemKey: 'NEWS:' + rec.id + ':' + String(rec.updatedAt || rec.createdAt || ''), sender: 'Hệ thống' }, target, who);
    return;
  }
  if (collection === 'surveys' && isNew && (!rec.status || /công khai|đang mở|xuất bản/i.test(String(rec.status)))) {
    const target = rec.audience || 'Toàn Chi đoàn';
    noticeToRole({ id: 'SURVEY-' + rec.id, title: 'Khảo sát mới: ' + String(rec.title || 'Khảo sát'), body: String(rec.description || 'Chi đoàn vừa đăng một khảo sát mới. Vui lòng mở mục Khảo sát & biểu quyết để tham gia.'), eventType: 'survey-published', systemKey: 'SURVEY:' + rec.id, sender: 'Hệ thống' }, target, who);
    return;
  }
  if (collection === 'feedbackItems' && isNew) {
    const target = rec.targetRole || 'Bí thư';
    const ids = rec.targetAccountId ? [String(rec.targetAccountId)] : resolveTargetAccounts(target);
    if (ids.length) createSystemNotification({ id: 'FEEDBACK-IN-' + rec.id, title: 'Có ý kiến đóng góp mới', body: String(rec.asker || rec.askerName || 'Đoàn viên') + ' gửi ý kiến: ' + String(rec.title || 'Ý kiến mới') + '. Vui lòng mở mục Góp ý để xem.', target, audience: target, eventType: 'feedback-submitted', systemKey: 'FEEDBACK-IN:' + rec.id }, ids, who);
    return;
  }
  if (collection === 'feedbackItems' && oldRec && String(oldRec.reply || '') !== String(rec.reply || '') && rec.reply) {
    const mid = memberIdFromValue(rec.askerId || rec.asker);
    if (mid) noticeToMembers({ id: 'FEEDBACK-OUT-' + rec.id, title: 'Bạn đã nhận được phản hồi', body: 'Ý kiến “' + String(rec.title || '') + '” đã được phản hồi: ' + String(rec.reply).slice(0,500), eventType: 'feedback-reply', systemKey: 'FEEDBACK-OUT:' + rec.id + ':' + String(rec.repliedAt || rec.updatedAt || rec.reply), sender: 'Chi đoàn' }, [mid], who);
  }
  if (['honours','honors','honourPages'].includes(collection) && isNew) {
    const mid = memberIdFromValue(rec.memberId || rec.member || rec.memberName || rec.person);
    if (mid) noticeToMembers({ id: 'HONOUR-' + rec.id, title: 'Bạn có tên trong nội dung vinh danh', body: String(rec.title || rec.name || rec.reason || rec.description || 'Nội dung vinh danh'), eventType: 'honour-added', systemKey: 'HONOUR:' + rec.id, sender: 'Hệ thống' }, [mid], who);
  }
}
function serverDateTime(dateValue, timeValue) {
  const d = String(dateValue || '').trim(), t = String(timeValue || '23:59').trim();
  if (!d) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return Date.parse(d + 'T' + (/^\d{2}:\d{2}$/.test(t) ? t : '23:59') + ':00+07:00');
  return parseBangkokDateTime(d);
}
function parseBangkokDateTime(value) {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return Date.parse(s + ':00+07:00');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return Date.parse(s + '+07:00');
  return Date.parse(s);
}
function runScheduledNotifications() {
  const t = now(), windowMs = 24 * 3600 * 1000;
  colList('tasks').forEach(row => {
    const task = row.rec || {}, status = noticeNorm(task.status || '');
    if (!task.id || /hoan thanh|da hoan thanh|da huy|huy|tam dung/.test(status)) return;
    const dueRaw = task.dueAt || task.due || task.deadline || task.submissionDueAt || '';
    let due = /^\d{4}-\d{2}-\d{2}$/.test(String(dueRaw)) ? serverDateTime(dueRaw, task.dueTime || '23:59') : parseBangkokDateTime(dueRaw);
    if (!Number.isFinite(due)) return;
    if (due > t && due - t <= windowMs) noticeForTask(Object.assign({}, task, { id: task.id }), 'scheduler', 'soon');
    else if (due <= t) noticeForTask(Object.assign({}, task, { id: task.id }), 'scheduler', 'overdue');
  });
  colList('activities').forEach(row => {
    const act = row.rec || {}, status = noticeNorm(act.status || ''), start = serverDateTime(act.date || act.startAt, act.time || act.startTime || '00:00');
    if (!act.id || !Number.isFinite(start) || /ket thuc|da huy|hoan|tam dung/.test(status) || start <= t || start - t > windowMs) return;
    const key = 'ACTIVITY-24H:' + act.id + ':' + start;
    if (colList('notifications').some(x => String(x.rec.systemKey || '') === key)) return;
    const ids = activityRecipientAccountIds(act); if (!ids.length) return; /* danh sách rỗng không bao giờ phát rộng */
    createSystemNotification({ id: 'ACT-REM-' + act.id + '-' + start, activityId: act.id, title: 'Nhắc hoạt động sắp diễn ra: ' + String(act.name || 'Hoạt động'), body: 'Hoạt động dự kiến diễn ra trong 24 giờ tới: ' + String(act.date || '') + ' · ' + String(act.time || act.startTime || '') + ' · ' + String(act.place || '') + '. Vui lòng xem mục Hoạt động.', target: 'Chọn một số người', audience: 'Chọn một số người', eventType: 'activity-reminder', systemKey: key }, ids, 'scheduler');
  });
}


/* ===================== Các hành động API ===================== */
function apiStatus() { return { needsSetup: Object.keys(S.auth).length === 0, loginPaused: !!(S.meta.loginPause && S.meta.loginPause.enabled === true), passkeyRequired: true, version: VERSION }; }
/* Chỉ công khai logo và tên website; không trả về toàn bộ DOC settings có thể chứa cấu hình nội bộ. */
function apiPublicBrand() {
  const settings = docGet('settings') || {};
  let rawLogo = typeof settings.logoData === 'string' ? settings.logoData : '';
  /* Ảnh lớn được offload thành drive:<id>; endpoint công khai chỉ giải mã đúng ảnh logo này, không mở fileGet tổng quát. */
  if (/^drive:[0-9a-f]{32}$/i.test(rawLogo)) {
    try { rawLogo = fileData(rawLogo.slice(6)); } catch (_) { rawLogo = ''; }
  }
  const logoData = rawLogo.length <= 1200000 && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(rawLogo) ? rawLogo : '';
  const brandName = String(settings.brandName || 'CHI ĐOÀN THÔN BA LĂNG').trim().slice(0, 90) || 'CHI ĐOÀN THÔN BA LĂNG';
  return { brandName, logoData };
}
function apiGetSalt(r) { const id = authFindByUser(r.username); return id ? { salt: S.auth[id].salt, iterations: Number(S.auth[id].iterations) || 150000 } : { salt: hmac('fake|' + norm(r.username), pepper()).slice(0, 32), iterations: 150000 }; }
function issuePasskeyEnrollmentCode(accountId, issuedBy) {
  const a = S.auth[accountId]; if (!a) fail('NOT_FOUND', 'Tài khoản chưa có thông tin đăng nhập.');
  const code = hex(12).toUpperCase().match(/.{4}/g).join('-'), codeHash = hmac('passkey-enroll|' + code + '|' + accountId, pepper()), expiresAt = now() + 60 * 60 * 1000;
  a.passkeyEnrollments = (Array.isArray(a.passkeyEnrollments) ? a.passkeyEnrollments : []).filter(x => Number(x.expiresAt) > now()).slice(-2);
  a.passkeyEnrollments.push({ hash: codeHash, createdAt: now(), expiresAt, issuedBy: String(issuedBy || 'system') });
  persistSoon(); return { code, expiresAt };
}
function findPasskeyEnrollment(a, accountId, code) {
  const h = hmac('passkey-enroll|' + String(code || '').replace(/[^0-9A-Za-z-]/g, '').toUpperCase() + '|' + accountId, pepper());
  const list = Array.isArray(a.passkeyEnrollments) ? a.passkeyEnrollments : [];
  return list.find(x => Number(x.expiresAt) > now() && same(x.hash || '', h)) || null;
}
function passkeysFor(a) { return Array.isArray(a.passkeys) ? a.passkeys : []; }
function verifyPasswordForLogin(r, ip) {
  const id = authFindByUser(r.username), bad = 'Sai tên đăng nhập hoặc mật khẩu.';
  if (!id) fail('LOGIN', bad);
  const a = S.auth[id], t = now(), accountRow = colGet('accounts', id);
  if (!accountRow) fail('LOGIN', bad);
  if (accountRow.rec.status !== 'Đang hoạt động') fail('ACCOUNT_BLOCKED', 'Tài khoản của bạn đã bị khóa hoặc không còn hoạt động.', { reason: 'account_status', automatic: !!a.autoLocked });
  const state = loginStateFor(a);
  if (Number(a.passkeyLockUntil) > t) fail('PASSKEY_LOCKED', 'Tạm khóa xác minh Passkey do có nhiều yêu cầu không hợp lệ. Vui lòng thử lại sau.');
  if (Number(state.lockUntil) > t) fail('LOCKED', 'Tài khoản của bạn đã nhập sai mật khẩu quá số lần cho phép. Vui lòng thử lại sau khi hết thời gian tạm khóa.', temporaryLockData(state, t));
  if (Number(state.lockUntil) && Number(state.lockUntil) <= t) { state.lockUntil = 0; persistSoon(); }
  const ok = isHex(r.derived, 64) && same(a.verifier, verifier(r.derived, id));
  if (!ok) {
    if (Number(state.lockStage) >= 3) fail('LOGIN', bad);
    const stage = Math.max(0, Math.min(2, Number(state.lockStage) || 0)), policy = LOGIN_LOCK_STAGES[stage];
    state.fail = (Number(state.fail) || 0) + 1; state.lastAt = t;
    if (state.fail >= policy.attempts) {
      state.fail = 0;
      if (stage < 2) {
        state.lockStage = stage + 1; state.lockUntil = t + policy.durationMs; persistSoon();
        fail('LOCKED', stage === 0 ? 'Bạn đã nhập sai mật khẩu 5 lần liên tiếp. Hệ thống tạm khóa đăng nhập trong 5 phút.' : 'Bạn đã nhập sai mật khẩu thêm 3 lần. Hệ thống tạm khóa đăng nhập trong 10 phút.', temporaryLockData(state, t));
      }
      /* Không để một tài khoản Bí thư duy nhất tự khóa vĩnh viễn làm mất toàn bộ quyền quản trị. */
      if (accountRow.rec.role === 'Bí thư' && countBt() <= 1) {
        state.lockStage = 2; state.lockUntil = t + LOGIN_LOCK_STAGES[1].durationMs; state.fail = 0; a.autoLocked = false;
        accountSecurityAudit('Giới hạn đăng nhập tài khoản Bí thư cuối cùng', accountRow.rec, 'Sau chuỗi sai 5–3–2, áp dụng khóa tạm 10 phút lặp lại thay vì khóa tài khoản duy nhất có quyền Bí thư, nhằm tránh mất quyền quản trị toàn hệ thống.');
        persistSoon(); fail('LOCKED', 'Tài khoản Bí thư duy nhất không bị khóa vĩnh viễn để bảo đảm duy trì quyền quản trị. Đăng nhập tạm khóa 10 phút; nếu tiếp tục nhập sai, thời gian chờ 10 phút sẽ được áp dụng lại.', temporaryLockData(state, t));
      }
      state.lockStage = 3; state.lockUntil = 0; a.autoLocked = true;
      const lockedAccount = Object.assign({}, accountRow.rec, { status: 'Đã khóa', autoLockedAt: iso(), lockReason: 'Tự động khóa sau chuỗi nhập sai mật khẩu: 5 lần, 3 lần và 2 lần.' });
      colPut('accounts', lockedAccount, 'server:login-security'); dropSessions(id);
      accountSecurityAudit('Tự động khóa tài khoản do nhập sai mật khẩu', lockedAccount, lockedAccount.lockReason); persistSoon();
      fail('ACCOUNT_BLOCKED', 'Tài khoản đã bị tự động khóa do nhập sai mật khẩu nhiều lần. Vui lòng liên hệ Bí thư để được mở khóa.', { reason: 'failed_password_attempts', automatic: true });
    }
    persistSoon(); fail('LOGIN', bad, { remainingAttempts: policy.attempts - state.fail, lockStage: stage });
  }
  if (S.meta.loginPause && S.meta.loginPause.enabled === true && accountRow.rec.role !== 'Bí thư') fail('LOGIN_PAUSED', 'Hệ thống đang tạm ngừng đăng nhập. Chỉ tài khoản Bí thư được phép đăng nhập trong thời gian này.');
  return { id, auth: a, account: accountRow.rec, accountRow, state, ip: ip || '' };
}
async function makePasskeyRegistrationOptions(accountId) {
  const lib = await webAuthnModule(), cfg = webAuthnConfig(), a = S.auth[accountId], account = colGet('accounts', accountId);
  if (!a || !account) fail('NOT_FOUND', 'Không tìm thấy tài khoản.');
  if (!a.webAuthnUserID) { a.webAuthnUserID = crypto.randomBytes(32).toString('base64url'); persistSoon(); }
  if (passkeysFor(a).length >= 5) fail('PASSKEY_LIMIT', 'Mỗi tài khoản được đăng ký tối đa 5 Passkey.');
  const options = await lib.generateRegistrationOptions({
    rpName: cfg.rpName, rpID: cfg.rpID, userID: Buffer.from(a.webAuthnUserID, 'base64url'),
    userName: String(a.username || account.rec.username || account.rec.name || accountId),
    userDisplayName: String(account.rec.name || account.rec.username || accountId), attestationType: 'none',
    excludeCredentials: passkeysFor(a).map(x => ({ id: x.id, transports: x.transports || [] })),
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' }
  });
  return { options, cfg };
}
async function apiSetup(r) {
  if (Object.keys(S.auth).length) fail('SETUP_DONE', 'Hệ thống đã được thiết lập');
  const key = process.env.SETUP_KEY || S.meta.setupKey;
  if (!key || !same(String(r.setupKey || '').trim().toUpperCase(), String(key).toUpperCase())) fail('SETUP_KEY', 'Mã thiết lập không đúng');
  const u = String(r.username || '').trim();
  if (!u || !isHex(r.salt, 32) || !isHex(r.derived, 64)) fail('BAD_INPUT', 'Dữ liệu thiết lập không hợp lệ');
  const acc = { id: 'TK' + now(), name: String(r.displayName || '').trim() || u, username: u, role: 'Bí thư', status: 'Đang hoạt động', passwordSet: true };
  colPut('accounts', acc, 'setup'); const rec = newRecovery(); authPut(acc.id, u, r.salt, r.derived, false, rec); S.auth[acc.id].iterations = 600000;
  const enrollment = issuePasskeyEnrollmentCode(acc.id, 'first-setup');
  S.meta.setupKey = ''; persistSoon();
  return { account: safeAccount(acc), recoveryCode: rec, enrollmentCode: enrollment.code, passkeyEnrollmentExpiresAt: enrollment.expiresAt, needsPasskeyEnrollment: true };
}
/* Giới hạn mã khôi phục theo IP; không trộn với bộ đếm đăng nhập theo tài khoản. */
const failBy = new Map();
function ipLocked(id, ip) { const f = failBy.get(id + '|' + ip), t = now(); if (f && f.until > t) fail('LOCKED', 'Thao tác xác minh đang tạm bị giới hạn. Thử lại sau ' + Math.ceil((f.until - t) / 1000) + ' giây.'); }
function ipFail(id, ip) { const k = id + '|' + ip, t = now(), f = failBy.get(k) || { n: 0, until: 0 }; f.n++; if (f.n >= 5) { f.until = t + 5 * 60 * 1000; f.n = 0; } failBy.set(k, f); if (failBy.size > 5000) failBy.clear(); }
function loginStateFor(a) {
  if (a.loginStates && typeof a.loginStates === 'object') { const legacy = Object.values(a.loginStates); if (legacy.length) { a.fail = Math.max(Number(a.fail) || 0, ...legacy.map(x => Number(x && x.fail) || 0)); a.lockStage = Math.max(Number(a.lockStage) || 0, ...legacy.map(x => Number(x && x.lockStage) || 0)); a.lockUntil = Math.max(Number(a.lockUntil) || 0, ...legacy.map(x => Number(x && x.lockUntil) || 0)); } delete a.loginStates; persistSoon(); }
  a.fail = Math.max(0, Number(a.fail) || 0); a.lockUntil = Math.max(0, Number(a.lockUntil) || 0); a.lockStage = Math.max(0, Number(a.lockStage) || 0); return a;
}
function resetLoginSequence(a) { if (!a) return; a.fail = 0; a.lockUntil = 0; a.lockStage = 0; a.autoLocked = false; delete a.loginStates; }
function accountSecurityAudit(action, account, reason, actor) {
  const at = iso(), id = 'AUD-AUTH-' + now() + '-' + hex(3);
  const actorId = actor && actor.id ? String(actor.id) : '';
  const actorName = actor ? String(actor.name || actor.username || 'Quản trị viên') : 'Hệ thống';
  const actorRole = actor && actor.role ? String(actor.role) : 'Hệ thống';
  colPut('auditLog', { id, time: at, actor: actorName, actorAccountId: actorId, role: actorRole, action, target: String(account && (account.name || account.username) || 'Tài khoản') + ' (' + String(account && (account.username || account.id) || '') + ')', reason: String(reason || '') }, actorName);
}
function temporaryLockData(state, serverNow) { const stage = Math.max(1, Math.min(2, Number(state.lockStage) || 1)); return { type: 'temporary', lockStage: stage, lockUntil: Number(state.lockUntil) || serverNow, serverNow, cooldownMs: stage === 1 ? LOGIN_LOCK_STAGES[0].durationMs : LOGIN_LOCK_STAGES[1].durationMs, attemptsBeforeLock: stage === 1 ? 5 : 3 }; }
async function apiLogin(r, _ctx, ip) {
  const verified = verifyPasswordForLogin(r, ip), a = verified.auth, keys = passkeysFor(a);
  if (!keys.length) fail('PASSKEY_REQUIRED', 'Tài khoản chưa được đăng ký Passkey. Vui lòng dùng mã kích hoạt do Bí thư cấp để xác minh thiết bị và hoàn tất đăng ký.');
  const lib = await webAuthnModule(), cfg = webAuthnConfig();
  const options = await lib.generateAuthenticationOptions({ rpID: cfg.rpID, allowCredentials: keys.map(x => ({ id: x.id, transports: x.transports || [] })), userVerification: 'required' });
  const challengeId = rememberWebAuthnChallenge({ kind: 'login', accountId: verified.id, challenge: options.challenge, ip: String(ip || '') });
  return { requiresPasskey: true, challengeId, options };
}
async function apiPasskeyLoginFinish(r) {
  const pending = takeWebAuthnChallenge(r.challengeId, 'login'), a = S.auth[pending.accountId], account = colGet('accounts', pending.accountId);
  if (!a || !account || account.rec.status !== 'Đang hoạt động') fail('ACCOUNT_BLOCKED', 'Tài khoản không còn hoạt động.');
  const response = r.credential || {}, passkey = passkeysFor(a).find(x => x.id === String(response.id || ''));
  if (!passkey) fail('PASSKEY_FAILED', 'Passkey không thuộc tài khoản này.');
  try {
    const lib = await webAuthnModule(), cfg = webAuthnConfig();
    const verification = await lib.verifyAuthenticationResponse({ response, expectedChallenge: pending.challenge, expectedOrigin: cfg.origin, expectedRPID: cfg.rpID,
      requireUserVerification: true, credential: { id: passkey.id, publicKey: Buffer.from(passkey.publicKey, 'base64url'), counter: Number(passkey.counter) || 0, transports: passkey.transports || [] } });
    if (!verification.verified) throw new Error('Passkey chưa được xác minh.');
    passkey.counter = Number(verification.authenticationInfo.newCounter) || 0; passkey.lastUsedAt = iso();
    a.passkeyFail = 0; a.passkeyLockUntil = 0; resetLoginSequence(a); failBy.delete(pending.accountId + '|' + String(pending.ip || '')); persistSoon();
    accountSecurityAudit('Đăng nhập thành công bằng Passkey', account.rec, 'Đã xác minh mật khẩu và Passkey có yêu cầu xác minh người dùng.');
    return loginResult(account.rec, a.mustChange === 1);
  } catch (e) {
    a.passkeyFail = (Number(a.passkeyFail) || 0) + 1;
    if (a.passkeyFail >= 5) { a.passkeyFail = 0; a.passkeyLockUntil = now() + 5 * 60 * 1000; }
    persistSoon(); fail('PASSKEY_FAILED', 'Không xác minh được Passkey. Hãy thử lại hoặc liên hệ Bí thư nếu đã mất thiết bị.');
  }
}
async function apiPasskeyEnrollBegin(r, _ctx, ip) {
  const verified = verifyPasswordForLogin(r, ip), a = verified.auth;
  ipLocked(verified.id, ip || '');
  const codeRow = findPasskeyEnrollment(a, verified.id, r.enrollmentCode);
  if (!codeRow) { ipFail(verified.id, ip || ''); fail('PASSKEY_ENROLL_CODE', 'Mã kích hoạt Passkey không đúng hoặc đã hết hạn.'); }
  const created = await makePasskeyRegistrationOptions(verified.id);
  const challengeId = rememberWebAuthnChallenge({ kind: 'enroll', accountId: verified.id, challenge: created.options.challenge, enrollmentHash: codeRow.hash, ip: String(ip || '') });
  return { challengeId, options: created.options };
}
async function apiPasskeyEnrollFinish(r) {
  const pending = takeWebAuthnChallenge(r.challengeId, 'enroll'), a = S.auth[pending.accountId], account = colGet('accounts', pending.accountId);
  if (!a || !account || account.rec.status !== 'Đang hoạt động') fail('ACCOUNT_BLOCKED', 'Tài khoản không còn hoạt động.');
  const codeRow = (Array.isArray(a.passkeyEnrollments) ? a.passkeyEnrollments : []).find(x => x.hash === pending.enrollmentHash && Number(x.expiresAt) > now());
  if (!codeRow) fail('PASSKEY_ENROLL_CODE', 'Mã kích hoạt đã được sử dụng hoặc hết hạn. Hãy xin Bí thư cấp mã mới.');
  try {
    const lib = await webAuthnModule(), cfg = webAuthnConfig();
    const verification = await lib.verifyRegistrationResponse({ response: r.credential, expectedChallenge: pending.challenge, expectedOrigin: cfg.origin, expectedRPID: cfg.rpID, requireUserVerification: true });
    if (!verification.verified || !verification.registrationInfo) throw new Error('Thông tin đăng ký Passkey không hợp lệ.');
    const info = verification.registrationInfo, credential = info.credential;
    const credentialId = String(credential.id || '');
    for (const otherId of Object.keys(S.auth)) if (passkeysFor(S.auth[otherId]).some(x => x.id === credentialId)) fail('PASSKEY_DUPLICATE', 'Passkey này đã được liên kết với một tài khoản khác.');
    a.passkeys = passkeysFor(a);
    if (a.passkeys.length >= 5) fail('PASSKEY_LIMIT', 'Mỗi tài khoản được đăng ký tối đa 5 Passkey.');
    a.passkeys.push({ id: credentialId, publicKey: Buffer.from(credential.publicKey).toString('base64url'), counter: Number(credential.counter) || 0,
      transports: Array.isArray(credential.transports) ? credential.transports : [], deviceType: info.credentialDeviceType || 'unknown', backedUp: info.credentialBackedUp === true, createdAt: iso(), lastUsedAt: '' });
    a.passkeyEnrollments = a.passkeyEnrollments.filter(x => x.hash !== pending.enrollmentHash);
    a.passkeyFail = 0; a.passkeyLockUntil = 0; resetLoginSequence(a); persistSoon(); failBy.delete(pending.accountId + '|' + String(pending.ip || ''));
    accountSecurityAudit('Đăng ký Passkey thành công', account.rec, 'Đã hoàn tất đăng ký bằng mã kích hoạt một lần và xác minh người dùng trên thiết bị.');
    return Object.assign(loginResult(account.rec, a.mustChange === 1), { passkeyRegistered: true });
  } catch (e) {
    if (e && e.code && e.code !== 'ERR') throw e;
    fail('PASSKEY_ENROLL_FAILED', 'Không thể xác minh Passkey. Vui lòng thử lại trên trình duyệt hỗ trợ và kết nối HTTPS.');
  }
}
function apiPasskeyEnrollIssue(r, ctx) {
  if (!ctx || ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ Bí thư được cấp mã kích hoạt Passkey.');
  if (r.identityVerified !== true) fail('IDENTITY_CHECK_REQUIRED', 'Bí thư phải xác nhận đã trực tiếp đối chiếu đúng người nhận mã kích hoạt.');
  const id = String(r.accountId || '').trim(), target = colGet('accounts', id), auth = S.auth[id];
  if (!target || !auth) fail('NOT_FOUND', 'Tài khoản chưa được thiết lập mật khẩu đăng nhập.');
  if (target.rec.status !== 'Đang hoạt động') fail('ACCOUNT_BLOCKED', 'Chỉ cấp Passkey cho tài khoản đang hoạt động.');
  const revoke = r.revokeExisting === true;
  if (revoke) {
    if (id === String(ctx.account.id)) fail('SELF_PASSKEY_RESET', 'Không thể tự thu hồi Passkey của tài khoản Bí thư đang sử dụng. Hãy dùng lệnh khôi phục tại máy chủ.');
    auth.passkeys = [];
    auth.passkeyEnrollments = []; /* Vô hiệu hóa mọi mã đăng ký cũ còn hạn và challenge đăng ký dựa trên các mã đó. */
    auth.passkeyFail = 0;
    auth.passkeyLockUntil = 0;
    dropSessions(id);
  }
  const result = issuePasskeyEnrollmentCode(id, ctx.account.name || ctx.account.id);
  accountSecurityAudit(revoke ? 'Thu hồi Passkey và cấp mã đăng ký mới' : 'Cấp mã đăng ký Passkey', target.rec, 'Bí thư xác nhận đã trực tiếp đối chiếu đúng người nhận. ' + (revoke ? 'Đã thu hồi tất cả Passkey cũ, mã đăng ký cũ và phiên đang đăng nhập.' : 'Cấp mã một lần, hết hạn sau 60 phút.'), ctx.account);
  return { code: result.code, expiresAt: result.expiresAt, revokedExisting: revoke, passkeyCount: passkeysFor(auth).length };
}
function apiLoginGateManage(r, ctx) {
  if (!ctx || ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ tài khoản Bí thư được bật hoặc tắt chế độ bảo trì đăng nhập.');
  const enabled = r.enabled === true;
  const note = String(r.note || '').trim().slice(0, 300);
  const at = iso();
  S.meta.loginPause = { enabled, updatedAt: at, updatedByAccountId: String(ctx.account.id), updatedBy: String(ctx.account.name || ctx.account.username || 'Bí thư'), note };
  touch();
  const auditId = 'AUD-LOGIN-PAUSE-' + now() + '-' + hex(3);
  colPut('auditLog', { id: auditId, time: at, actor: String(ctx.account.name || 'Bí thư'), actorAccountId: String(ctx.account.id), role: 'Bí thư',
    action: enabled ? 'Bật tạm ngừng đăng nhập' : 'Mở lại đăng nhập', target: 'Toàn hệ thống', reason: note || (enabled ? 'Tạm dừng đăng nhập tài khoản không phải Bí thư.' : 'Khôi phục đăng nhập bình thường.') }, ctx.account.name);
  return { loginPaused: enabled, updatedAt: at, updatedBy: S.meta.loginPause.updatedBy, note };
}
function apiLogout(r, ctx) { delete S.sessions[ctx.hash]; persistSoon(); return {}; }
function apiLogoutOthers(r, ctx) { let n = 0; for (const h of Object.keys(S.sessions)) if (S.sessions[h].accountId === ctx.account.id && h !== ctx.hash) { delete S.sessions[h]; n++; } persistSoon(); return { removed: n, retainedCurrent: true }; }
function apiChangePassword(r, ctx) {
  const a = S.auth[ctx.account.id];
  if (!a || !isHex(r.oldDerived, 64) || !same(a.verifier, verifier(r.oldDerived, ctx.account.id))) fail('LOGIN', 'Mật khẩu hiện tại chưa đúng.');
  if (!isHex(r.salt, 32) || !isHex(r.derived, 64)) fail('BAD_INPUT', 'Dữ liệu không hợp lệ');
  authPut(ctx.account.id, uname(ctx.account), r.salt, r.derived, false, null); S.auth[ctx.account.id].iterations = 600000; dropSessions(ctx.account.id, ctx.hash); return {};
}
function apiAdminSetPassword(r, ctx) {
  if (ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ Bí thư được đặt mật khẩu cho tài khoản khác.');
  const t = colGet('accounts', r.accountId); if (!t) fail('NOT_FOUND', 'Không tìm thấy tài khoản');
  if (!isHex(r.salt, 32) || !isHex(r.derived, 64)) fail('BAD_INPUT', 'Dữ liệu không hợp lệ');
  const dup = authFindByUser(uname(t.rec)); if (dup && dup !== t.rec.id) fail('DUP', 'Tên đăng nhập đã có người dùng');
  authPut(t.rec.id, uname(t.rec), r.salt, r.derived, true, null); S.auth[t.rec.id].iterations = 600000; dropSessions(t.rec.id); t.rec.passwordSet = true; colPut('accounts', t.rec, ctx.account.name); return {};
}
function apiChangeAccountRole(r, ctx) {
  if (!ctx || ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ Bí thư được thay đổi vai trò tài khoản.');
  const accountId = String(r.accountId || '').trim(), nextRole = String(r.newRole || '').trim();
  if (!accountId) fail('BAD_INPUT', 'Thiếu mã tài khoản cần thay đổi.');
  if (!['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên'].includes(nextRole)) fail('BAD_INPUT', 'Vai trò mới không hợp lệ.');
  if (accountId === String(ctx.account.id)) fail('SELF_ROLE_CHANGE', 'Không thể tự thay đổi vai trò của tài khoản đang đăng nhập. Hãy chuyển quyền cho tài khoản Bí thư khác trước.');
  const target = colGet('accounts', accountId);
  if (!target) fail('NOT_FOUND', 'Không tìm thấy tài khoản cần thay đổi.');
  const oldRole = String(target.rec.role || '');
  if (!['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên','Quản trị viên'].includes(oldRole)) fail('ACCOUNT_ROLE_INVALID', 'Tài khoản đang có vai trò không hợp lệ; cần kiểm tra dữ liệu trước khi đổi.');
  if (oldRole === nextRole) return { unchanged: true, account: safeAccount(target.rec), oldRole, newRole: nextRole };
  if (oldRole === 'Bí thư' && nextRole !== 'Bí thư' && countBt() <= 1) fail('LAST_ADMIN', 'Không thể hạ vai trò Bí thư cuối cùng của hệ thống. Hãy bổ nhiệm Bí thư khác trước.');

  const reason = String(r.reason || '').trim().slice(0, 500);
  if (reason.length < 3) fail('BAD_INPUT', 'Vui lòng ghi rõ lý do thay đổi vai trò (ít nhất 3 ký tự).');
  const term = String(r.term || '').trim().slice(0, 100);
  const effectiveDate = String(r.effectiveDate || new Date(now() + 7 * 3600000).toISOString().slice(0, 10)).trim();
  const effectiveTime = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ? Date.parse(effectiveDate + 'T00:00:00+07:00') : NaN;
  if (!Number.isFinite(effectiveTime) || new Date(effectiveTime + 7 * 3600000).toISOString().slice(0, 10) !== effectiveDate) fail('BAD_INPUT', 'Ngày áp dụng không hợp lệ.');
  const todayBangkok = new Date(now() + 7 * 3600000).toISOString().slice(0, 10);
  if (effectiveDate > todayBangkok) fail('FUTURE_DATE', 'Chức năng hiện đổi vai trò ngay khi xác nhận, chưa hỗ trợ hẹn lịch. Hãy thực hiện vào ngày nhiệm kỳ kết thúc hoặc chọn ngày hiện tại/ngày đã qua.');

  /* Tài khoản, mã đăng nhập và liên kết hồ sơ là định danh ổn định: chỉ thay đúng thuộc tính role. */
  const changedAt = iso(), linkedMemberId = String(target.rec.memberId || ''), linkedMember = linkedMemberId ? colGet('members', linkedMemberId) : null;
  const grantsDoc = docGet('userGrants') || {}, previousGrants = grantsDoc[accountId] && typeof grantsDoc[accountId] === 'object' ? JSON.parse(JSON.stringify(grantsDoc[accountId])) : {};
  const historyId = 'ARH-' + now() + '-' + hex(4);
  const history = {
    id: historyId, accountId, accountName: String(target.rec.name || target.rec.personName || target.rec.username || ''),
    username: String(target.rec.username || target.rec.name || ''), memberId: linkedMemberId, memberName: linkedMember ? String(linkedMember.rec.name || '') : '',
    previousRole: oldRole, newRole: nextRole, effectiveDate, term, reason, changedAt,
    changedByAccountId: String(ctx.account.id), changedByName: String(ctx.account.name || ctx.account.username || 'Bí thư'),
    previousPersonalGrants: previousGrants, grantsCleared: Object.keys(previousGrants).length > 0
  };

  /* Lịch sử được lưu riêng, không cho phép đồng bộ thông thường sửa/xóa. */
  colPut('accountRoleHistory', history, ctx.account.name);
  if (linkedMember) {
    const mhId = 'MH-ROLE-' + now() + '-' + hex(3);
    colPut('memberHistory', { id: mhId, memberId: linkedMemberId, memberName: String(linkedMember.rec.name || ''),
      type: 'Thay đổi vai trò tài khoản', action: 'Thay đổi vai trò tài khoản', date: effectiveDate,
      description: 'Vai trò tài khoản thay đổi từ ' + oldRole + ' sang ' + nextRole + '. Lý do: ' + reason + (term ? '. Nhiệm kỳ: ' + term : ''),
      createdBy: String(ctx.account.name || 'Bí thư'), createdByAccountId: String(ctx.account.id), createdAt: changedAt, accountId }, ctx.account.name);
  }

  const updatedAccount = Object.assign({}, target.rec, { role: nextRole, roleChangedAt: changedAt, roleChangedByAccountId: String(ctx.account.id), roleChangedReason: reason });
  colPut('accounts', updatedAccount, ctx.account.name);

  /* Quyền cấp riêng cho vai trò cũ được lưu trong lịch sử nhưng không tiếp tục có hiệu lực.
     Vai trò mới dùng quyền mặc định của vai trò; Bí thư có thể cấp lại quyền riêng sau khi rà soát. */
  if (Object.prototype.hasOwnProperty.call(grantsDoc, accountId)) {
    const nextGrants = JSON.parse(JSON.stringify(grantsDoc)); delete nextGrants[accountId]; docPut('userGrants', nextGrants, ctx.account.name);
  }

  /* Thu hồi mọi phiên đang mở để token cũ không giữ quyền của vai trò trước. */
  dropSessions(accountId);
  const auditId = 'AUD-ROLE-' + now() + '-' + hex(3);
  colPut('auditLog', { id: auditId, time: changedAt, actor: String(ctx.account.name || 'Bí thư'), actorAccountId: String(ctx.account.id), role: 'Bí thư',
    action: 'Thay đổi vai trò tài khoản', target: history.accountName + ' (' + accountId + '): ' + oldRole + ' → ' + nextRole, reason, term, effectiveDate }, ctx.account.name);
  return { unchanged: false, account: safeAccount(updatedAccount), historyId, oldRole, newRole: nextRole, changedAt, effectiveDate, sessionsRevoked: true, personalGrantsCleared: Object.keys(previousGrants).length > 0 };
}

function apiRecover(r, _ctx, ip) {
  const id = authFindByUser(r.username), bad = 'Tên đăng nhập hoặc mã khôi phục không đúng.';
  if (!id || !S.auth[id].recovery) fail('LOGIN', bad);
  const a = S.auth[id]; if (a.lockUntil > now()) fail('LOCKED', 'Thử lại sau ít phút.');
  ipLocked(id, ip || '');
  if (!same(recoveryHash(r.recoveryCode || '', id), a.recovery)) { ipFail(id, ip || ''); fail('LOGIN', bad); }
  if (!isHex(r.salt, 32) || !isHex(r.derived, 64)) fail('BAD_INPUT', 'Dữ liệu không hợp lệ');
  const acc = colGet('accounts', id); if (!acc) fail('LOGIN', bad);
  if (acc.rec.status !== 'Đang hoạt động') fail('ACCOUNT_BLOCKED', 'Tài khoản của bạn đã bị khóa hoặc không còn hoạt động.');
  if (S.meta.loginPause && S.meta.loginPause.enabled === true && acc.rec.role !== 'Bí thư') fail('LOGIN_PAUSED', 'Hệ thống đang tạm ngừng đăng nhập. Chỉ tài khoản Bí thư được phép đăng nhập trong thời gian này.');
  const rec = newRecovery(); authPut(id, uname(acc.rec), r.salt, r.derived, false, rec); S.auth[id].iterations = 600000; dropSessions(id); accountSecurityAudit('Đặt lại mật khẩu bằng mã khôi phục', acc.rec, 'Phiên đăng nhập cũ đã bị thu hồi; đăng nhập tiếp theo vẫn bắt buộc xác minh Passkey.'); return { passwordReset: true, recoveryCode: rec, passkeyRequired: true };
}
function apiPing(r, ctx) { return { rev: S.meta.rev, serverTime: iso() }; }
function apiActivity(r, ctx) { return { serverTime: iso(), idleExpiresAt: Number(S.sessions[ctx.hash].lastActivity) + SESSION_IDLE_MS }; }
function apiSnapshot(r, ctx) {
  const data = {}, docs = {};
  COLS.forEach(c => { if (readMode(ctx.role, c) === 'none') return; data[c] = colList(c).filter(x => visible(ctx, c, x.rec)).map(x => Object.assign({}, redact(ctx, c, x.rec), { __v: x.ver })); });
  DOCS.forEach(k => {
    if (k === 'userGrants' && ctx.role !== 'Bí thư' && BCH[ctx.role]) {
      const all = docGet(k) || {}, g = {}; g[String(ctx.account.id)] = all[String(ctx.account.id)] || {}; if (all['role:' + ctx.role]) g['role:' + ctx.role] = all['role:' + ctx.role]; docs[k] = g; return;
    }
    if (ctx.role === 'Bí thư' || (BCH[ctx.role] && k !== 'userGrants') || has(DOCS_ALL_READ, k)) { const v = docGet(k); if (v !== undefined) docs[k] = v; }
  });
  /* Danh sách quản trị là luồng riêng, không trộn vào hộp thư người nhận. Chỉ người có quyền quản lý TB mới được xem. */
  let managedNotifications = null;
  if (ctx.role === 'Bí thư' || grantMode(ctx, 'notifications_edit') === 'edit') {
    managedNotifications = colList('notifications').filter(row => ctx.role === 'Bí thư' || String((row.rec || {}).createdByAccountId || '') === String(ctx.account.id)).map(row => {
      const rec = Object.assign({}, row.rec || {});
      delete rec.recipientAccountIds; delete rec.recipientAccounts; delete rec.recipientIds; delete rec.recipients;
      delete rec.recipientSnapshot; delete rec.recipientSnapshotAccountIds;
      delete rec.createdByAccountId; delete rec.updatedByAccountId;
      rec.__v = row.ver;
      return rec;
    }).sort((a, b) => (Date.parse(b.createdAt || b.date || '') || 0) - (Date.parse(a.createdAt || a.date || '') || 0));
  }
  return { cols: COLS.filter(c => readMode(ctx.role, c) !== 'none' || has(APPEND_ONLY, c)), docKeys: DOCS, data, docs, managedNotifications, me: safeAccount(ctx.account), serverTime: iso(), rev: S.meta.rev };
}
function apiManageNotification(r, ctx) {
  const id = String(r.id || ''), cur = id && colGet('notifications', id);
  if (!cur) fail('NOT_FOUND', 'Không tìm thấy thông báo trong danh sách quản lý.');
  const isSecretary = ctx.role === 'Bí thư';
  const isOwnerManager = grantMode(ctx, 'notifications_edit') === 'edit' && String(cur.rec.createdByAccountId || '') === String(ctx.account.id);
  if (!isSecretary && !isOwnerManager) fail('FORBIDDEN', 'Bạn chỉ được quản lý thông báo do chính tài khoản mình tạo.');
  if (Number(r.base) !== cur.ver) fail('CONFLICT', 'Thông báo đã được cập nhật bởi tài khoản khác. Hãy tải lại danh sách.');
  if (cur.rec && cur.rec.systemGenerated === true) fail('FORBIDDEN', 'Thông báo tự động do hệ thống quản lý, không chỉnh sửa thủ công.');
  const title = String(r.title || '').trim(), body = String(r.body || '').trim();
  if (!title || !body || title.length > 180 || body.length > 8000) fail('BAD_INPUT', 'Tiêu đề hoặc nội dung thông báo không hợp lệ.');
  const date = String(r.date || cur.rec.date || cur.rec.createdAt || iso());
  if (!Number.isFinite(Date.parse(date))) fail('BAD_INPUT', 'Thời điểm thông báo không hợp lệ.');
  const rec = offload(defang(Object.assign({}, cur.rec, { title, body, date, updatedAt: iso(), updatedByAccountId: ctx.account.id, updatedBy: ctx.account.name })));
  /* Không nhận target, activityId, recipient IDs, trạng thái đọc hay metadata từ client. */
  colPut('notifications', rec, ctx.account.name);
  return { id, updated: true, version: colGet('notifications', id).ver };
}
const certToken = id => 'C1.' + id + '.' + hmac('cert|' + id, pepper()).slice(0, 20);
function certificateDocument(value) {
  if (!value || typeof value !== 'string') return null;
  let data = value;
  if (data.startsWith('drive:')) {
    try { data = fileData(data.slice(6)); } catch (_) { return null; }
  }
  const m = /^data:(application\/pdf|image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(data);
  if (!m) return null;
  let bytes;
  try { bytes = Buffer.from(m[2], 'base64'); } catch (_) { return null; }
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) return null;
  const mime = m[1].toLowerCase();
  const valid = mime === 'application/pdf' ? bytes.subarray(0, 5).toString('ascii') === '%PDF-' :
    mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) :
    mime === 'image/jpeg' ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff :
    mime === 'image/webp' ? bytes.length >= 12 && bytes.subarray(0,4).toString('ascii') === 'RIFF' && bytes.subarray(8,12).toString('ascii') === 'WEBP' : false;
  return valid ? { mime, data } : null;
}
const SESSION_MODES = ['Theo hoạt động','Toàn thể đoàn viên, thanh niên', ASSIGNED_MODE, REG_MODE];
function sessionMode(session, activity) {
  const mode = String(session && session.requiredMode || 'Theo hoạt động');
  return mode === 'Theo hoạt động' ? String(activity && activity.requiredMode || 'Toàn thể đoàn viên, thanh niên') : mode;
}
function sessionEligible(session, activity, memberId) {
  if (!session || !activity || !memberId) return false;
  const mid = String(memberId), member = colGet('members', mid);
  if (!member) return false;
  const memberStatus = noticeNorm(member.rec.status || ''), memberKind = noticeNorm(member.rec.kind || '');
  const inactive = ['truong thanh doan','khong con sinh hoat','chuyen sinh hoat'];
  if (inactive.some(x => memberStatus === x || memberStatus.includes(x)) || memberKind === 'da truong thanh doan') return false;
  const inherits = String(session.requiredMode || 'Theo hoạt động') === 'Theo hoạt động';
  const mode = sessionMode(session, activity);
  if (mode === 'Toàn thể đoàn viên, thanh niên') return true;
  if (mode === ASSIGNED_MODE) {
    const list = inherits ? (activity.requiredMembers || []) : (session.requiredMembers || []);
    return Array.isArray(list) && list.some(x => String(x) === mid);
  }
  if (mode === REG_MODE) {
    const responses = inherits ? (activity.attendees || {}) : (session.attendees || {});
    return String(responses[mid] || '') === 'Đăng ký tham gia';
  }
  return false;
}
function sessionAllowsResponse(session, activity, memberId) {
  const mode = sessionMode(session, activity), mid = String(memberId || '');
  if (!mid || !colGet('members', mid)) return false;
  const member = colGet('members', mid).rec || {};
  const memberStatus = noticeNorm(member.status || ''), memberKind = noticeNorm(member.kind || '');
  const inactive = ['truong thanh doan','khong con sinh hoat','chuyen sinh hoat'];
  if (inactive.some(x => memberStatus === x || memberStatus.includes(x)) || memberKind === 'da truong thanh doan') return false;
  if (mode === REG_MODE || mode === 'Toàn thể đoàn viên, thanh niên') return true;
  if (mode === ASSIGNED_MODE) return sessionEligible(session, activity, mid);
  return false;
}
function sessionClosed(session, activity) {
  const status = String(session && session.status || '').trim();
  const parentStatus = String(activity && activity.status || '').trim();
  return ['Đã hủy','Đã kết thúc','Đã khóa'].includes(status) || ['Đã hủy','Đã kết thúc'].includes(parentStatus) || !!(session && session.cancelledAt) || !!(activity && activity.endedAt);
}
function validateSessionRecord(rec, cur) {
  if (!rec || !String(rec.activityId || '').trim()) return 'session_activity_required';
  const activity = colGet('activities', String(rec.activityId));
  if (!activity) return 'session_activity_missing';
  if (cur && String(cur.rec.activityId || '') !== String(rec.activityId)) return 'session_activity_immutable';
  if (!String(rec.title || '').trim() || String(rec.title).length > 160) return 'session_title_invalid';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(rec.date || '')) || !Number.isFinite(Date.parse(String(rec.date) + 'T00:00:00Z'))) return 'session_date_invalid';
  const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!timePattern.test(String(rec.start || '')) || !timePattern.test(String(rec.end || '')) || String(rec.end) <= String(rec.start)) return 'session_time_invalid';
  if (rec.requiredMode && !SESSION_MODES.includes(String(rec.requiredMode))) return 'session_required_mode_invalid';
  const ids = Array.isArray(rec.requiredMembers) ? rec.requiredMembers.map(String) : [];
  if (ids.length > 500 || new Set(ids).size !== ids.length || ids.some(id => !colGet('members', id))) return 'session_members_invalid';
  if (rec.status && !['Dự kiến','Đang diễn ra','Đã kết thúc','Đã hủy','Đã khóa'].includes(String(rec.status))) return 'session_status_invalid';
  if (rec.registrationEndAt && !Number.isFinite(Date.parse(String(rec.registrationEndAt)))) return 'session_registration_end_invalid';
  return '';
}
function defaultSessionForActivity(activity, source) {
  const date = String(activity.date || '').slice(0,10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const start = String(activity.time || '08:00').slice(0,5), end = String(activity.endTime || activity.time || '09:00').slice(0,5);
  const safeEnd = end > start ? end : (start === '23:59' ? '23:59' : String(Math.min(23, Number(start.slice(0,2)) + 1)).padStart(2,'0') + ':' + start.slice(3,5));
  const id = 'SES_' + sha(String(activity.id)).slice(0,16);
  return { id, activityId: String(activity.id), title: 'Buổi 1', date, start, end: safeEnd, place: activity.place || '', openBefore: 30, openAfter: 60, requiredMode: 'Theo hoạt động', requiredMembers: [], attendees: {}, responseNotes: {}, status: 'Dự kiến', createdFrom: source || 'activity-default', syncActivitySchedule: true };
}
function ensureActivitySessions(activity, who) {
  if (!activity || !activity.id) return null;
  let sessions = colList('sessions').filter(x => String(x.rec.activityId) === String(activity.id));
  if (sessions.length === 1 && sessions[0].rec.createdFrom === 'activity-default' && sessions[0].rec.syncActivitySchedule !== false) {
    const old = sessions[0], start = String(activity.time || '08:00').slice(0,5), rawEnd = String(activity.endTime || activity.time || '09:00').slice(0,5);
    const end = rawEnd > start ? rawEnd : String(Math.min(23, Number(start.slice(0,2)) + 1)).padStart(2,'0') + ':' + start.slice(3,5);
    const next = Object.assign({}, old.rec, { date: String(activity.date || old.rec.date || '').slice(0,10), start, end, place: activity.place || old.rec.place || '' });
    if (next.date && (next.date !== old.rec.date || next.start !== old.rec.start || next.end !== old.rec.end || next.place !== old.rec.place)) colPut('sessions', next, who || 'server:activity-schedule-sync');
  }
  if (!sessions.length) {
    let session = defaultSessionForActivity(activity, 'activity-default');
    if (!session) {
      const legacy = colList('attendance').find(x => String(x.rec.activityId) === String(activity.id));
      const legacyDate = String(legacy && (legacy.rec.checkedAt || legacy.rec.time) || '').slice(0,10);
      if (legacyDate) session = Object.assign(defaultSessionForActivity(Object.assign({}, activity, { date: legacyDate }), 'legacy-attendance'), { title: 'Buổi 1 (chuyển từ dữ liệu cũ)' });
    }
    if (session) { colPut('sessions', session, who || 'server:migration-v1436'); sessions = [colGet('sessions', session.id)]; }
  }
  if (sessions.length) {
    const ordered = sessions.slice().sort((a,b) => String(a.rec.date || '').localeCompare(String(b.rec.date || '')) || String(a.rec.start || '').localeCompare(String(b.rec.start || '')));
    const first = ordered[0];
    colList('attendance').forEach(row => {
      if (String(row.rec.activityId) !== String(activity.id) || row.rec.sessionId || row.rec.legacySessionNeedsReview) return;
      /* V1435 manual attendance only carried activityId. Auto-link only if exactly one session exists;
         when several sessions exist, assigning to the earliest would falsify history. */
      if (ordered.length === 1) {
        const rec = Object.assign({}, row.rec, { sessionId: first.id, sessionMigrationStatus: 'Đã gắn vào buổi duy nhất' });
        colPut('attendance', rec, who || 'server:migration-v1436');
      } else {
        const rec = Object.assign({}, row.rec, { legacySessionNeedsReview: true, sessionMigrationStatus: 'Cần Bí thư xác định buổi' });
        colPut('attendance', rec, who || 'server:migration-v1436-review');
      }
    });
    return first.id;
  }
  return null;
}
function migrateActivitySessions() {
  let created = 0, linked = 0;
  colList('activities').forEach(row => {
    const before = colList('sessions').filter(x => String(x.rec.activityId) === String(row.id)).length;
    const firstId = ensureActivitySessions(row.rec, 'server:migration-v1436');
    const after = colList('sessions').filter(x => String(x.rec.activityId) === String(row.id)).length;
    if (!before && after) created++;
    if (firstId) linked++;
  });
  if (created || linked) console.log('V1437: đã chuẩn hóa ' + created + ' hoạt động thành buổi và liên kết dữ liệu điểm danh cũ.');
}
/* Di trú QR giấy chứng nhận cũ sang token C1 có chữ ký máy chủ.
   Không tin cậy token v1 do trình duyệt tự tạo; giữ nguyên hồ sơ/tệp và trạng thái thu hồi. */
function migrateCertificateTokens() {
  let migrated = 0, issued = 0, pending = 0, revoked = 0;
  colList('certificates').forEach(row => {
    const old = row.rec || {}, rec = Object.assign({}, old), safeId = /^[A-Za-z0-9_-]{1,80}$/.test(String(row.id));
    if (!safeId) return; /* không đổi ID lịch sử nếu ID không thể biểu diễn an toàn trong token */
    const token = certToken(row.id), doc = certificateDocument(rec.certificateFile || '');
    const wasRevoked = rec.revoked === true || rec.status === 'Đã thu hồi';
    rec.qrToken = token;
    rec.recipientType = rec.recipientType || (rec.memberId ? 'Đoàn viên' : 'Người ngoài');
    if (!rec.code || !/^[A-Za-z0-9._-]{3,48}$/.test(String(rec.code))) {
      const year = /^\d{4}$/.test(String(rec.year || '')) ? String(rec.year) : String(new Date(now() + 7 * 3600000).getUTCFullYear());
      rec.code = 'BL-GCN-' + year + '-' + hex(4).toUpperCase();
    }
    rec.certificateFileName = String(rec.certificateFileName || 'Giay-chung-nhan').replace(/[\/\\]/g, '-').slice(0, 180);
    if (doc) rec.certificateFileType = doc.mime;
    if (wasRevoked) {
      rec.revoked = true; rec.status = 'Đã thu hồi';
      rec.revokedAt = rec.revokedAt || rec.updatedAt || rec.createdAt || iso();
      rec.revocationReason = rec.revocationReason || 'Giấy chứng nhận đã bị thu hồi trước khi nâng cấp QR.';
      revoked++;
    } else if (doc && (!rec.status || rec.status === 'Đã phát hành')) {
      rec.revoked = false; rec.status = 'Đã phát hành';
      rec.issuedAt = rec.issuedAt || rec.createdAt || row.updatedAt || iso();
      rec.issuedBy = rec.issuedBy || rec.createdBy || 'Di trú hệ thống V1437';
      issued++;
    } else {
      rec.revoked = false; rec.status = 'Chờ tải bản chứng nhận';
      delete rec.issuedAt; delete rec.issuedBy;
      pending++;
    }
    if (J(rec) !== J(old)) { colPut('certificates', rec, 'server:migration-v1437-certificates'); migrated++; }
  });
  if (migrated) console.log('V1437: đã cấp lại QR máy chủ cho ' + migrated + ' giấy chứng nhận (đã phát hành: ' + issued + ', chờ bản giấy: ' + pending + ', đã thu hồi: ' + revoked + ').');
}

function apiSync(r, ctx) {
  const out = { applied: [], conflicts: [], rejected: [], docs: [], revBefore: S.meta.rev }, ops = Array.isArray(r.ops) ? r.ops : [], who = ctx.account.name;
  ops.forEach(op => {
    const c = op && op.col, id = String((op && op.id) || ''), wm = writeMode(ctx.role, c), del = !op || op.rec === null || op.rec === undefined;
    const no = why => out.rejected.push({ col: c, id, reason: why });
    if (!has(COLS, c) || !id) return no('invalid');
    if (has(SERVER_ONLY, c)) return no('server_managed');
    if (!wm) return no('forbidden');
    if (!del && (typeof op.rec !== 'object' || Array.isArray(op.rec))) return no('invalid');
    const cur = colGet(c, id);
    const personalBchResponse = !!(!del && cur && ctx.memberId && BCH[ctx.role] && ctx.role !== 'Bí thư' &&
      (c === 'activities' || c === 'sessions') && selfPatchReason(ctx, c, cur, op.rec) === '');
    if (c === 'sessions') {
      if (del) {
        if (colList('attendance').some(x => String(x.rec.sessionId || '') === id)) return no('session_has_attendance_use_cancel');
      } else {
        const invalid = validateSessionRecord(op.rec, cur);
        if (invalid) return no(invalid);
      }
    }
    if (c === 'attendance' && !del) {
      const attendance = op.rec || {};
      let sid = String(attendance.sessionId || '');
      if (!sid) {
        const choices = colList('sessions').filter(x => String(x.rec.activityId) === String(attendance.activityId || ''));
        if (choices.length === 1) { sid = choices[0].id; attendance.sessionId = sid; }
      }
      const session = sid && colGet('sessions', sid);
      if (!session) return no('attendance_session_required');
      if (String(session.rec.activityId) !== String(attendance.activityId || '')) return no('attendance_session_activity_mismatch');
      if (!String(attendance.memberId || '').trim() || !colGet('members', String(attendance.memberId))) return no('attendance_member_invalid');
      const duplicate = colList('attendance').find(x => x.id !== id && String(x.rec.sessionId || '') === sid && String(x.rec.memberId || '') === String(attendance.memberId));
      if (duplicate) return no('attendance_duplicate_session_member');
    }
    if (c === 'accounts' && cur && !del && String((op.rec || {}).role || '') !== String(cur.rec.role || '')) return no('account_role_change_requires_dedicated_action');
    if (c === 'notificationReads' && !del) {
      const receipt = op.rec || {}, notificationId = String(receipt.notifId || '');
      if (String(receipt.accountId || '') !== String(ctx.account.id) || String(receipt.memberId || '') !== String(ctx.memberId || '') || id !== 'NR:' + String(ctx.account.id) + ':' + notificationId) return no('forbidden');
      const notice = notificationId && colGet('notifications', notificationId);
      if (!notice || !notificationVisible(ctx, notice.rec)) return no('notification_not_visible');
      if (!Number.isFinite(Date.parse(String(receipt.at || '')))) return no('notification_read_time_invalid');
    }
    if (c === 'notifications' && !cur && !del && op.rec && op.rec.systemGenerated === true) return no('system_notification_server_only');
    if (c === 'notifications' && cur && !del) {
      const incoming = op.rec || {};
      if (Object.prototype.hasOwnProperty.call(incoming, 'target') && targetKey(incoming.target) !== targetKey(cur.rec.target)) return no('notification_audience_immutable');
      if (Object.prototype.hasOwnProperty.call(incoming, 'audience') && targetKey(incoming.audience) !== targetKey(cur.rec.audience || cur.rec.target)) return no('notification_audience_immutable');
      if (Object.prototype.hasOwnProperty.call(incoming, 'recipientIds') && J(incoming.recipientIds) !== J(cur.rec.recipientIds)) return no('notification_recipients_immutable');
      if (Object.prototype.hasOwnProperty.call(incoming, 'recipients') && J(incoming.recipients) !== J(cur.rec.recipients)) return no('notification_recipients_immutable');
    }
    if (wm === 'append' && (cur || del)) return no('forbidden');
    if (wm === 'own') { if (del) return no('forbidden'); if (!ownerOf(ctx, c, op.rec) || (cur && !ownerOf(ctx, c, cur.rec))) return no('forbidden'); }
    if (wm === 'selfpatch') { if (del) return no('forbidden'); const why = selfPatchReason(ctx, c, cur, op.rec); if (why) return no(why); }
    if (BCH[ctx.role] && ctx.role !== 'Bí thư' && c === 'members') {
      const g = grantMode(ctx, 'members_edit') === 'edit' || grantMode(ctx, 'requests_approve') === 'edit';
      if (del && grantMode(ctx, 'members_delete') !== 'edit') return no('members_delete_forbidden');
      if (!del && !g) return no('members_edit_forbidden');
    }
    if (BCH[ctx.role] && ctx.role !== 'Bí thư' && c === 'attendance' && grantMode(ctx, 'attendance_edit') !== 'edit' && grantMode(ctx, 'requests_approve') !== 'edit') return no('attendance_edit_forbidden');
    { const why = personalBchResponse ? '' : gateReason(ctx, c, del); if (why) return no(why); }
    if (c === 'requests' && BCH[ctx.role] && ctx.role !== 'Bí thư' && cur &&
        !(String(cur.rec.type || '') === 'Báo bận khi đăng ký hoạt động' &&
          String(cur.rec.memberId || '') === String(ctx.memberId || '') && !!ctx.memberId)) {
      if (String(cur.rec.assignedToAccountId || '') !== String(ctx.account.id)) return no('request_not_assigned');
      const nextRequest = op.rec || {};
      for (const f of ['assignedToAccountId','assignedToName','assignedAt','assignedByAccountId','assignedBy']) {
        if (J(nextRequest[f]) !== J(cur.rec[f])) return no('request_assignment_secretary_only');
      }
      const approve = grantMode(ctx, 'requests_approve'), view = grantMode(ctx, 'requests_view');
      if (del) return no('request_delete_secretary_only');
      if (approve !== 'edit') {
        const commentFields = ['reviewNote', 'commenter', 'commentedAt'];
        const keys = new Set(Object.keys(cur.rec || {}).concat(Object.keys(op.rec || {})));
        const commentOnly = view === 'comment' && [...keys].every(k => commentFields.includes(k) || J(op.rec[k]) === J(cur.rec[k]));
        if (!commentOnly) return no('request_approve_forbidden');
      }
    }
    if (c === 'requests' && !BCH[ctx.role]) {
      if (!ctx.memberId || del) return no('request_immutable');
      const raw = op.rec, mid = String(ctx.memberId);
      if (String(raw.memberId || '') !== mid || (cur && String((cur.rec || {}).memberId || '') !== mid)) return no('request_owner');
      if (cur) {
        /* Đoàn viên chỉ được sửa lý do hoặc rút yêu cầu báo bận của chính mình khi còn chờ.
           Không được sửa nội dung hoạt động, người gửi hoặc quyết định của BCH. */
        const old = cur.rec || {}, pendingStatuses = ['Chờ duyệt', 'Chờ tiếp nhận'];
        if (String(old.type || '') !== 'Báo bận khi đăng ký hoạt động' || !pendingStatuses.includes(String(old.status || 'Chờ duyệt'))) return no('request_immutable');
        const keys = new Set(Object.keys(old).concat(Object.keys(raw)));
        const linkedActivity = old.activityId && colGet('activities', old.activityId);
        const linkedSession = old.sessionId && colGet('sessions', old.sessionId);
        if (!linkedActivity || (old.sessionId && (!linkedSession || String(linkedSession.rec.activityId) !== String(old.activityId)))) return no('request_busy_invalid');
        const responseMap = linkedSession ? linkedSession.rec.attendees || {} : linkedActivity.rec.attendees || {};
        const reasonMap = linkedSession ? linkedSession.rec.responseNotes || {} : linkedActivity.rec.responseNotes || {};
        if (String(raw.status || '') === 'Đã rút lại') {
          const mutable = new Set(['status', 'withdrawnAt', 'withdrawnBy', '__v']);
          for (const key of keys) if (!mutable.has(key) && J(raw[key]) !== J(old[key])) return no('request_withdraw_payload');
          if (!raw.withdrawnAt || !Number.isFinite(Date.parse(String(raw.withdrawnAt)))) return no('request_withdraw_time');
          if (String(raw.withdrawnBy || '') !== String(ctx.memberName || ctx.account.name || '')) return no('request_withdraw_actor');
          if (responseMap[mid] !== 'Đăng ký tham gia' || String(reasonMap[mid] || '').trim()) return no('request_withdraw_response');
        } else {
          const mutable = new Set(['reason', 'createdAt', '__v']);
          if (String(raw.status || '') !== String(old.status || '')) return no('request_withdraw_invalid');
          for (const key of keys) if (!mutable.has(key) && J(raw[key]) !== J(old[key])) return no('request_withdraw_payload');
          if (!String(raw.reason || '').trim() || !raw.createdAt || !Number.isFinite(Date.parse(String(raw.createdAt)))) return no('request_busy_invalid');
          if (responseMap[mid] !== 'Bận không tham gia' || String(reasonMap[mid] || '').trim() !== String(raw.reason).trim()) return no('request_busy_response');
        }
      } else {
        if (raw.type === 'Cập nhật hồ sơ') {
          const ch = raw.changes || {};
          if (!ch || typeof ch !== 'object' || Array.isArray(ch)) return no('request_profile_invalid');
          if (raw.photoData && (typeof raw.photoData !== 'string' || raw.photoData.length > 260000 || !/^data:image\/jpeg;base64,/.test(raw.photoData))) return no('request_photo_invalid');
          if (Object.keys(ch).some(k => !PROFILE_KEYS.includes(k))) return no('request_profile_fields');
        }
        if (raw.type === 'Điều chỉnh điểm danh') {
          if (!ATT_REQUEST_STATUSES.includes(String(raw.requestedStatus || '')) || !String(raw.activityId || '').trim() || !String(raw.reason || '').trim()) return no('request_attendance_invalid');
          if (raw.sessionId) { const rs = colGet('sessions', raw.sessionId); if (!rs || String(rs.rec.activityId) !== String(raw.activityId)) return no('request_session_mismatch'); }
        }
        if (raw.type === 'Báo bận khi đăng ký hoạt động') {
          const aid = String(raw.activityId || '').trim(), activity = aid && colGet('activities', aid);
          if (!activity || !String(raw.reason || '').trim()) return no('request_busy_invalid');
          if (raw.sessionId) {
            const session = colGet('sessions', String(raw.sessionId));
            if (!session || String(session.rec.activityId) !== aid) return no('request_session_mismatch');
            if (sessionClosed(session.rec, activity.rec)) return no('request_session_closed');
            if (String((session.rec.attendees || {})[mid] || '') !== 'Bận không tham gia' || String((session.rec.responseNotes || {})[mid] || '').trim() !== String(raw.reason).trim()) return no('request_busy_response');
          } else {
            if (String(activity.rec.status || '') === 'Đã kết thúc' || activity.rec.endedAt) return no('request_activity_ended');
            if (String(activity.rec.requiredMode || '') === ASSIGNED_MODE && !(activity.rec.requiredMembers || []).some(x => String(x) === mid)) return no('request_not_assigned');
            if (!activity.rec.attendees || activity.rec.attendees[mid] !== 'Bận không tham gia' || String((activity.rec.responseNotes || {})[mid] || '').trim() !== String(raw.reason).trim()) return no('request_busy_response');
          }
        }
      }
    }
    if (c === 'requests' && BCH[ctx.role] && ctx.role !== 'Bí thư' && cur &&
        String(cur.rec.type || '') === 'Báo bận khi đăng ký hoạt động' &&
        String(cur.rec.memberId || '') === String(ctx.memberId || '') && !!ctx.memberId) {
      if (del) return no('request_delete_secretary_only');
      const next = op.rec || {}, old = cur.rec, mid = String(ctx.memberId);
      if (!['Chờ duyệt','Chờ tiếp nhận','Chờ bổ sung'].includes(String(old.status || 'Chờ duyệt'))) return no('request_immutable');
      const linkedActivity = old.activityId && colGet('activities', String(old.activityId));
      const linkedSession = old.sessionId && colGet('sessions', String(old.sessionId));
      if (!linkedActivity || (old.sessionId && (!linkedSession || String(linkedSession.rec.activityId) !== String(old.activityId)))) return no('request_busy_invalid');
      const responseSource = linkedSession ? linkedSession.rec : linkedActivity.rec;
      const responseMap = responseSource.attendees || {}, reasonMap = responseSource.responseNotes || {};
      if (String(next.status || '') === 'Đã rút lại') {
        const mutable = new Set(['status','withdrawnAt','withdrawnBy','__v']);
        const keys = new Set(Object.keys(old).concat(Object.keys(next)));
        for (const key of keys) if (!mutable.has(key) && J(next[key]) !== J(old[key])) return no('request_withdraw_payload');
        if (!next.withdrawnAt || !Number.isFinite(Date.parse(String(next.withdrawnAt)))) return no('request_withdraw_time');
        if (String(next.withdrawnBy || '') !== String(ctx.memberName || ctx.account.name || '')) return no('request_withdraw_actor');
        if (String(responseMap[mid] || '') !== 'Đăng ký tham gia' || String(reasonMap[mid] || '').trim()) return no('request_withdraw_response');
      } else {
        if (String(next.status || '') !== String(old.status || '')) return no('request_withdraw_invalid');
        const mutable = new Set(['reason','createdAt','__v']);
        const keys = new Set(Object.keys(old).concat(Object.keys(next)));
        for (const key of keys) if (!mutable.has(key) && J(next[key]) !== J(old[key])) return no('request_withdraw_payload');
        if (!String(next.reason || '').trim() || !next.createdAt || !Number.isFinite(Date.parse(String(next.createdAt)))) return no('request_busy_invalid');
        if (String(responseMap[mid] || '') !== 'Bận không tham gia' || String(reasonMap[mid] || '').trim() !== String(next.reason).trim()) return no('request_busy_response');
      }
    } else if (c === 'requests' && BCH[ctx.role] && cur && ['Cập nhật hồ sơ', 'Điều chỉnh điểm danh', 'Báo bận khi đăng ký hoạt động'].includes(String(cur.rec.type || ''))) {
      if (del) { if (ctx.role !== 'Bí thư') return no('request_delete_secretary_only'); }
      else {
        const next = op.rec || {}, old = cur.rec;
        const decisionChanged = String(next.status || '') !== String(old.status || '') || String(next.reviewer || '') !== String(old.reviewer || '') || String(next.reviewedAt || '') !== String(old.reviewedAt || '');
        if (decisionChanged && ctx.role !== 'Bí thư' && grantMode(ctx, 'requests_approve') !== 'edit') return no('request_approve_forbidden');
        if (!decisionChanged && ctx.role !== 'Bí thư' && grantMode(ctx, 'requests_view') !== 'comment') return no('request_comment_forbidden');
        const immutableRequestFields = ['type','memberId','memberName','changes','photoData','reason','activityId','activityName','sessionId','sessionName','attendanceId','currentStatus','requestedStatus','createdAt'];
        if (ctx.role !== 'Bí thư') immutableRequestFields.push('assignedToAccountId','assignedToName','assignedAt','assignedByAccountId','assignedBy');
        for (const f of immutableRequestFields) if (J(next[f]) !== J(old[f])) return no('request_payload_immutable');
        if (!['Chờ duyệt', 'Chờ tiếp nhận', 'Chờ bổ sung', 'Đã đồng ý', 'Không đồng ý'].includes(String(next.status || ''))) return no('request_decision_invalid');
      }
    }
    if (cur && Number(op.base) !== cur.ver && wm !== 'append') return out.conflicts.push({ col: c, id });
    if (!cur && Number(op.base) > 0) return out.conflicts.push({ col: c, id });
    if (del) {
      if (c === 'certificates') return no('certificate_delete_use_revoke');
      /* Bản đồ: ẩn nút xóa ở giao diện không thay thế kiểm tra quyền phía máy chủ.
       * BCH được xóa bản nháp; địa điểm đã công khai/đã xác minh chỉ Bí thư được xóa. */
      if (c === 'mapPoints' && ctx.role !== 'Bí thư' && cur &&
          ['Đã công khai', 'Đã xác minh'].includes(String(cur.rec.status || ''))) {
        return no('map_published_secretary_only');
      }
      if (c === 'accounts') {
        const deletingAccount = cur && cur.rec;
        if (deletingAccount && deletingAccount.role === 'Bí thư' && deletingAccount.status === 'Đang hoạt động' && countBt() <= 1)
          return no('last_admin_delete');
        delete S.auth[id]; dropSessions(id);
      }
      colDel(c, id); return out.applied.push({ col: c, id, deleted: true });
    }
    if (c === 'certificates') {
      if (ctx.role !== 'Bí thư') return no('certificate_secretary_only');
      const rawFile = op.rec && op.rec.certificateFile;
      if (rawFile && !certificateDocument(rawFile)) return no('certificate_file_invalid_or_unsupported');
    }
    const rec = offload(defang(JSON.parse(JSON.stringify(op.rec)))); rec.id = id; delete rec.__v; delete rec.__recipientAuthorized;
    const previousRec = cur ? cur.rec : null;
    if (c === 'notifications') {
      if (cur) {
        /* Người nhận không thể bị thay đổi khi sửa nội dung; các trường snapshot luôn lấy từ máy chủ. */
        ['target','audience','recipientIds','recipients','recipientAccountIds','recipientSnapshotVersion','recipientCount','deliveryFrozenAt','deliverySource','deliveryStatus','deliveryMigratedFrom','systemGenerated','eventType','systemKey','requestId','activityId','taskId'].forEach(k => {
          if (Object.prototype.hasOwnProperty.call(cur.rec, k)) rec[k] = cur.rec[k]; else delete rec[k];
        });
      } else {
        if (!String(rec.title || '').trim() || !String(rec.body || '').trim()) return no('notification_content_required');
        const target = rec.target || rec.audience || '';
        const key = targetKey(target);
        let recipients = [];
        if (rec.activityId) {
          /* Thông báo gắn hoạt động phải theo đúng cấu hình người nhận của hoạt động, không theo target rộng do trình duyệt gửi lên. */
          const linkedActivity = colGet('activities', String(rec.activityId));
          if (!linkedActivity) return no('notification_activity_missing');
          recipients = activityRecipientAccountIds(linkedActivity.rec);
          if (!recipients.length) return no('notification_recipients_required');
          rec.target = 'Theo đối tượng hoạt động'; rec.audience = 'Theo đối tượng hoạt động';
        } else {
          const selected = ['chon mot so nguoi','mot so nguoi','nguoi duoc chon','doan vien thanh nien duoc phan cong','doan vien thanh nien dang ky tham gia'].includes(key);
          if (!key) return no('notification_target_required');
          if (selected && !noticeIds(rec, 'recipientIds', 'recipients').length) return no('notification_recipients_required');
          recipients = resolveTargetAccounts(target, noticeIds(rec, 'recipientIds', 'recipients'));
          if (!recipients.length) return no('notification_no_recipients');
          const known = ['toan chi doan','ca chi doan','cong khai','tat ca','all','everyone','toan the doan vien thanh nien','bch','ban chap hanh','bi thu','pho bi thu','uy vien bch','uy vien ban chap hanh','doan vien','doan vien khong thuoc bch','cac doan vien','chon mot so nguoi','mot so nguoi','nguoi duoc chon','doan vien thanh nien duoc phan cong','doan vien thanh nien dang ky tham gia'];
          if (!known.includes(key)) return no('notification_target_invalid');
        }
        delete rec.recipientAccountIds; delete rec.recipientSnapshot; delete rec.recipientSnapshotVersion; delete rec.__recipientAuthorized;
        freezeNotification(rec, recipients, 'manual');
        rec.createdAt = iso(); rec.date = rec.createdAt.slice(0, 10); rec.sender = String(ctx.account.name || ctx.account.username || 'Bí thư'); rec.createdByAccountId = String(ctx.account.id);
      }
    }
    if (c === 'requests') {
      const assignmentFields = ['assignedToAccountId','assignedToName','assignedAt','assignedByAccountId','assignedBy'];
      if (!cur && ctx.role !== 'Bí thư') assignmentFields.forEach(k => { delete rec[k]; });
      if (cur && ctx.role === 'Bí thư') {
        const oldAssigned = String(previousRec.assignedToAccountId || ''), newAssigned = String(op.rec && op.rec.assignedToAccountId || '');
        if (oldAssigned !== newAssigned) {
          if (!['Chờ duyệt','Chờ tiếp nhận','Chờ bổ sung'].includes(String(previousRec.status || ''))) return no('request_assignment_closed');
          if (newAssigned) {
            const candidate = colGet('accounts', newAssigned);
            if (!candidate || candidate.rec.status !== 'Đang hoạt động' || !['Phó Bí thư','Ủy viên BCH'].includes(String(candidate.rec.role || ''))) return no('request_assignee_invalid');
            const candidateCtx = { account: candidate.rec, role: candidate.rec.role };
            if (grantMode(candidateCtx, 'requests_approve') !== 'edit') return no('request_assignee_permission_required');
            rec.assignedToAccountId = newAssigned; rec.assignedToName = candidate.rec.name || candidate.rec.username || '';
            rec.assignedAt = iso(); rec.assignedByAccountId = String(ctx.account.id); rec.assignedBy = String(ctx.account.name || 'Bí thư');
          } else {
            assignmentFields.forEach(k => { delete rec[k]; });
          }
        } else {
          assignmentFields.forEach(k => { if (Object.prototype.hasOwnProperty.call(previousRec, k)) rec[k] = previousRec[k]; else delete rec[k]; });
        }
      } else if (cur) {
        assignmentFields.forEach(k => { if (Object.prototype.hasOwnProperty.call(previousRec, k)) rec[k] = previousRec[k]; else delete rec[k]; });
      }
    }
    if (c === 'members' && ctx.role !== 'Bí thư') { if (cur && cur.rec.cccd !== undefined) rec.cccd = cur.rec.cccd; else delete rec.cccd; }   /* CCCD không bị người khác ghi đè hay làm mất */
    if (c === 'mapPoints') {
      const wasPublic = cur && ['Đã công khai', 'Đã xác minh'].includes(String(cur.rec.status || ''));
      if (ctx.role !== 'Bí thư' && wasPublic) return no('map_published_secretary_only');
      const rl = String(rec.lat == null ? '' : rec.lat).trim(), rg = String(rec.lng == null ? '' : rec.lng).trim(), la = Number(rl), ln = Number(rg);
      if (!String(rec.title || '').trim()) return no('map_title_required');
      if (!rl || !rg || !isFinite(la) || !isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) return no('map_coordinates_invalid');
      if (!['Bản nháp', 'Đã công khai', 'Đã xác minh'].includes(String(rec.status || 'Bản nháp'))) return no('map_status_invalid');
      if (['Đã công khai', 'Đã xác minh'].includes(String(rec.status || '')) && ctx.role !== 'Bí thư') return no('map_publish_secretary_only');
      rec.lat = la; rec.lng = ln; rec.title = String(rec.title).trim();
    }
    if (c === 'requests' && !BCH[ctx.role]) {
      rec.memberId = String(ctx.memberId);
      if (!cur) {
        const mm = colGet('members', ctx.memberId); rec.memberName = mm ? mm.rec.name : ctx.account.name;
        rec.status = 'Chờ duyệt'; rec.reviewer = ''; rec.reviewedAt = ''; rec.reviewNote = ''; rec.createdAt = rec.createdAt || iso();
        if (rec.type === 'Cập nhật hồ sơ') { const clean = {}; PROFILE_KEYS.forEach(k => { if (Object.prototype.hasOwnProperty.call(rec.changes || {}, k)) clean[k] = String(rec.changes[k] == null ? '' : rec.changes[k]).slice(0, 500); }); rec.changes = clean; }
      } else if (String(rec.status || '') === 'Đã rút lại') {
        rec.status = 'Đã rút lại';
        rec.withdrawnBy = String(ctx.memberName || ctx.account.name || '');
      }
    }
    if (c === 'activities') {
      recomputeRegistered(rec);
      if (!cur) ensureActivitySessions(rec, 'server:activity-create');
      else ensureActivitySessions(rec, 'server:activity-update');
    }
    if (c === 'certificates') {
      const old = previousRec || {};
      const recipientType = String(rec.recipientType || (rec.memberId ? 'Đoàn viên' : 'Người ngoài'));
      if (!['Đoàn viên','BCH','Người ngoài'].includes(recipientType)) return no('certificate_recipient_type_invalid');
      rec.recipientType = recipientType;
      rec.title = String(rec.title || '').trim().slice(0, 180);
      rec.year = String(rec.year || new Date().getFullYear()).trim().slice(0, 4);
      if (!rec.title || !/^\d{4}$/.test(rec.year)) return no('certificate_metadata_invalid');
      if (recipientType === 'Đoàn viên') {
        const member = colGet('members', String(rec.memberId || ''));
        if (!member) return no('certificate_member_required');
        rec.memberId = member.id; rec.memberName = String(member.rec.name || '').trim();
      } else {
        rec.memberName = String(rec.memberName || '').trim().slice(0, 160);
        if (!rec.memberName) return no('certificate_recipient_name_required');
        if (recipientType === 'Người ngoài') rec.memberId = '';
        else if (rec.memberId && !colGet('members', String(rec.memberId))) return no('certificate_bch_member_invalid');
      }
      rec.code = String(rec.code || old.code || ('BL-GCN-' + rec.year + '-' + hex(4).toUpperCase())).trim().slice(0, 48);
      if (!/^[A-Za-z0-9._-]{3,48}$/.test(rec.code)) return no('certificate_code_invalid');
      if (colList('certificates').some(x => x.id !== id && String(x.rec.code || '') === rec.code)) return no('certificate_code_duplicate');
      if (!rec.certificateFile && old.certificateFile) rec.certificateFile = old.certificateFile;
      const doc = rec.certificateFile ? certificateDocument(rec.certificateFile) : null;
      if (rec.certificateFile && !doc) return no('certificate_file_invalid_or_missing');
      rec.certificateFileType = doc ? doc.mime : '';
      rec.certificateFileName = String(rec.certificateFileName || old.certificateFileName || 'Giay-chung-nhan').replace(/[\/\\]/g, '-').slice(0, 180);
      rec.qrToken = certToken(id); /* token ổn định, chỉ máy chủ ký */
      rec.createdAt = old.createdAt || iso(); rec.createdBy = old.createdBy || String(ctx.account.name || 'Bí thư');
      if (old.revoked === true) {
        rec.revoked = true; rec.status = 'Đã thu hồi'; rec.revokedAt = old.revokedAt || rec.revokedAt || iso();
        rec.revocationReason = old.revocationReason || rec.revocationReason || 'Đã thu hồi trước đây';
        rec.revokedBy = old.revokedBy || rec.revokedBy || 'Bí thư';
      } else if (rec.revoked === true) {
        rec.revocationReason = String(rec.revocationReason || '').trim().slice(0, 1000);
        if (!rec.revocationReason) return no('certificate_revocation_reason_required');
        rec.status = 'Đã thu hồi'; rec.revokedAt = iso(); rec.revokedBy = String(ctx.account.name || 'Bí thư');
      } else if (doc) {
        rec.revoked = false; rec.status = 'Đã phát hành';
        if (!old.issuedAt) { rec.issuedAt = iso(); rec.issuedBy = String(ctx.account.name || 'Bí thư'); }
        else { rec.issuedAt = old.issuedAt; rec.issuedBy = old.issuedBy || ''; }
        if (old.certificateFile !== rec.certificateFile) { rec.fileUpdatedAt = iso(); rec.fileVersion = Number(old.fileVersion || 0) + 1; }
      } else {
        rec.revoked = false; rec.status = 'Chờ tải bản chứng nhận';
        delete rec.issuedAt; delete rec.issuedBy;
      }
    }
    if (c === 'accounts') {
      delete rec.passwordHash; delete rec.passwordSalt;
      if (!['Bí thư','Phó Bí thư','Ủy viên BCH','Đoàn viên','Quản trị viên'].includes(String(rec.role || ''))) return no('account_role_invalid');
      if (cur && cur.rec.role === 'Bí thư' && rec.role !== 'Bí thư' && countBt() <= 1) return no('last_admin');
      if (cur && cur.rec.role === 'Bí thư' && cur.rec.status === 'Đang hoạt động' && rec.status !== 'Đang hoạt động' && countBt() <= 1) return no('last_admin_status');
      const nu = norm(rec.username || rec.name), a0 = authFindByUser(nu); if (a0 && a0 !== id) return no('dup_username');
      if (colList('accounts').some(x => x.id !== id && norm(x.rec.username || x.rec.name) === nu)) return no('dup_username');
    }
    if (JSON.stringify(rec).length > 45000) return no('too_big');
    const ver = colPut(c, rec, who); rec.__v = ver;
    if (c === 'accounts' && S.auth[id]) {
      S.auth[id].username = norm(rec.username || rec.name);
      if (cur && String(previousRec.status || '') !== String(rec.status || '')) {
        resetLoginSequence(S.auth[id]);
        if (rec.status === 'Đang hoạt động') {
          accountSecurityAudit('Mở khóa tài khoản', rec, 'Bí thư/Quản trị viên đã chuyển trạng thái tài khoản về Đang hoạt động; chuỗi vi phạm đăng nhập được đặt lại.');
        } else {
          dropSessions(id);
          accountSecurityAudit('Khóa hoặc ngừng hoạt động tài khoản', rec, 'Trạng thái tài khoản được quản trị viên thay đổi từ ' + String(previousRec.status || 'không xác định') + ' sang ' + String(rec.status || 'không xác định') + '.');
        }
        persistSoon();
      }
    }
    if (c === 'requests' && !cur && ['Chờ duyệt', 'Chờ tiếp nhận'].includes(String(rec.status || 'Chờ duyệt'))) noticeForRequest(rec, who);
    if (c === 'requests' && cur && ctx.role === 'Bí thư' && String(previousRec.assignedToAccountId || '') !== String(rec.assignedToAccountId || '') && rec.assignedToAccountId) noticeForAssignment(rec, rec.assignedToAccountId, who);
    if (c === 'requests' && cur && ['Chờ duyệt','Chờ tiếp nhận','Chờ bổ sung'].includes(String(previousRec.status || '')) && ['Đã đồng ý','Không đồng ý'].includes(String(rec.status || ''))) noticeForRequestResult(rec, who);
    if (c === 'sessions' && cur) {
      const activity = colGet('activities', rec.activityId);
      if (activity) {
        const oldMap = previousRec.attendees || {}, newMap = rec.attendees || {};
        Object.keys(newMap).forEach(mid => {
          if (newMap[mid] === 'Đăng ký tham gia' && oldMap[mid] !== 'Đăng ký tham gia') {
            const ids = accountIdsForMembers([mid]);
            if (ids.length) createSystemNotification({ id: 'SES-REG-' + rec.id + '-' + mid, title: 'Đã ghi nhận đăng ký buổi hoạt động', body: 'Bạn đã đăng ký tham gia ' + String(activity.rec.name || 'hoạt động') + ' – ' + String(rec.title || 'buổi hoạt động') + ' (' + String(rec.date || '') + ').', target: 'Chọn một số người', audience: 'Chọn một số người', eventType: 'session-registration', activityId: rec.activityId, systemKey: 'SESSION-REG:' + rec.id + ':' + mid }, ids, who);
          }
        });
      }
    }
    if (c === 'activities') {
      if (!cur) noticeForActivity(rec, who, false);
      if (cur && String(rec.notifyTarget || '').toUpperCase() === 'REG') {
        const beforeAttendees = previousRec.attendees || {}, afterAttendees = rec.attendees || {};
        Object.keys(afterAttendees).forEach(mid => { if (/^đăng ký/i.test(String(afterAttendees[mid] || '')) && !/^đăng ký/i.test(String(beforeAttendees[mid] || ''))) noticeForRegistration(rec, mid, who); });
      }
    }
    if (c === 'tasks' || c === 'attendance' || c === 'selfEvaluations' || c === 'awards' || c === 'news' || c === 'surveys' || c === 'feedbackItems' || c === 'honours' || c === 'honors' || c === 'honourPages') notifyDataChange(c, previousRec, rec, who);
    out.applied.push({ col: c, id, rec: redact(ctx, c, rec) });
  });
  const dk = r.docs && typeof r.docs === 'object' ? r.docs : {};
  Object.keys(dk).forEach(k => { if (!has(DOCS, k) || ctx.role !== 'Bí thư') return out.rejected.push({ col: '_docs', id: k, reason: 'forbidden' }); docPut(k, offload(defang(dk[k])), who); out.docs.push(k); });
  out.rev = S.meta.rev; return out;
}
/* ---- điểm danh QR theo buổi ---- */
const attToken = (sid, slot) => 'A1.' + sid + '.' + slot + '.' + hmac('att|' + sid + '|' + slot, pepper()).slice(0, 16);
function sessionWindow(s) {
  const st = new Date(s.date + 'T' + (s.start || '00:00') + ':00+07:00').getTime(), en = new Date(s.date + 'T' + (s.end || s.start || '23:59') + ':00+07:00').getTime();
  if (isNaN(st) || isNaN(en) || en < st) fail('BAD_SESSION', 'Buổi chưa có ngày/giờ hợp lệ');
  const before = s.openBefore === 0 ? 0 : (Number(s.openBefore) || 30), after = s.openAfter === 0 ? 0 : (Number(s.openAfter) || 60);
  return { from: st - Math.max(0, Math.min(1440, before)) * 60000, to: en + Math.max(0, Math.min(1440, after)) * 60000 };
}
function apiSessionToken(r, ctx) {
  if (!BCH[ctx.role] || (ctx.role !== 'Bí thư' && grantMode(ctx, 'attendance_edit') !== 'edit' && grantMode(ctx, 'activities_edit') !== 'edit')) fail('FORBIDDEN', 'Bạn chưa được cấp quyền quản lý QR điểm danh.');
  const s = colGet('sessions', r.sessionId); if (!s) fail('NOT_FOUND', 'Không tìm thấy buổi');
  const activity = colGet('activities', s.rec.activityId); if (!activity) fail('NOT_FOUND', 'Hoạt động của buổi không còn tồn tại.');
  if (sessionClosed(s.rec, activity.rec)) fail('CLOSED', 'Buổi hoặc hoạt động đã kết thúc/hủy.');
  const w = sessionWindow(s.rec), t = now(); if (t < w.from || t > w.to) fail('CLOSED', 'Buổi này chưa mở hoặc đã đóng điểm danh.');
  const slot = Math.floor(t / SLOT_MS); return { token: attToken(s.id, slot), refreshSec: Math.max(5, Math.floor(((slot + 1) * SLOT_MS - t) / 1000)), sessionId: s.id, activityId: activity.id };
}
/* Điều kiện tham gia được tính riêng theo buổi; không tự ghi vắng cho người không thuộc diện. */
function notAssigned(act, memberId, session) { return !!act && !sessionEligible(session || {}, act, memberId); }
function lateInfo(s) { const checked = new Date(), st = new Date(s.date + 'T' + (s.start || '00:00') + ':00+07:00'); return { checked, late: isNaN(st.getTime()) ? 0 : Math.max(0, Math.round((checked.getTime() - st.getTime()) / 60000)) }; }
function apiCheckin(r, ctx) {
  const p = String(r.qr || '').split('.');
  if (p.length !== 4 || p[0] !== 'A1') fail('BAD_TOKEN', 'Mã QR không hợp lệ');
  const slot = Number(p[2]), cur = Math.floor(now() / SLOT_MS);
  if (!same(attToken(p[1], p[2]), r.qr)) fail('BAD_TOKEN', 'Mã QR không hợp lệ');
  if (!(slot === cur || slot === cur - 1)) fail('EXPIRED', 'Mã QR đã hết hạn. Hãy quét lại mã đang hiển thị.');
  const s = colGet('sessions', p[1]); if (!s) fail('NOT_FOUND', 'Buổi không còn tồn tại');
  const act = colGet('activities', s.rec.activityId); if (!act) fail('NOT_FOUND', 'Hoạt động của buổi không còn tồn tại.');
  if (sessionClosed(s.rec, act.rec)) fail('CLOSED', 'Buổi hoặc hoạt động đã kết thúc/hủy.');
  const w = sessionWindow(s.rec), t = now(); if (t < w.from || t > w.to) fail('CLOSED', 'Buổi này chưa mở hoặc đã đóng điểm danh.');
  if (!ctx.memberId) fail('NO_MEMBER', 'Tài khoản chưa gắn với hồ sơ đoàn viên, chưa điểm danh được.');
  const id = 'AT_' + s.id + '_' + ctx.memberId;
  const had = colGet('attendance', id) || colList('attendance').find(x => String(x.rec.sessionId || '') === s.id && String(x.rec.memberId || '') === String(ctx.memberId)) || null;
  if (notAssigned(act.rec, ctx.memberId, s.rec)) fail('NOT_ASSIGNED', 'Bạn không thuộc danh sách phải tham gia hoặc chưa đăng ký buổi này.');
  if (!had) {
    const m = colGet('members', ctx.memberId), L = lateInfo(s.rec);
    const attendanceRec = { id, activityId: s.rec.activityId, sessionId: s.id, memberId: ctx.memberId, memberName: m ? m.rec.name : ctx.account.name, status: L.late > 0 ? 'Có mặt muộn' : 'Có mặt đúng giờ', checkedAt: L.checked.toISOString(), lateMinutes: L.late, time: L.checked.toISOString(), method: 'qr', checkinMethod: 'QR hoạt động', confirmed: true };
    colPut('attendance', attendanceRec, ctx.account.name); notifyDataChange('attendance', null, attendanceRec, ctx.account.name);
    return { already: false, activity: act.rec.name || '', session: s.rec.title || '', status: attendanceRec.status, checkedAt: attendanceRec.checkedAt };
  }
  return { already: true, activity: act ? act.rec.name : '', session: s.rec.title || '', status: had.rec.status || '', checkedAt: had.rec.checkedAt || had.rec.time || '' };
}
function apiAttendanceSummary(r, ctx) {
  if (!BCH[ctx.role]) fail('FORBIDDEN', 'Chỉ BCH xem tổng hợp điểm danh.');
  const act = colGet('activities', r.activityId); if (!act) fail('NOT_FOUND', 'Không tìm thấy hoạt động');
  const ss = colList('sessions').filter(x => x.rec.activityId === act.id).sort((a,b) => String(a.rec.date||'').localeCompare(String(b.rec.date||'')) || String(a.rec.start||'').localeCompare(String(b.rec.start||'')));
  const ids = ss.map(x => x.id), att = colList('attendance').filter(x => ids.includes(String(x.rec.sessionId || '')));
  const present = x => /^Có mặt/.test(String(x.rec.status || ''));
  const minimum = Math.max(1, Number(act.rec.minSessions) || ss.length || 1);
  const sessions = ss.map(x => ({ id: x.id, title: x.rec.title, date: x.rec.date, start: x.rec.start, end: x.rec.end, count: att.filter(a => String(a.rec.sessionId) === x.id && present(a)).length, expected: colList('members').filter(m => sessionEligible(x.rec, act.rec, m.id)).length, status: x.rec.status || 'Dự kiến' }));
  const rows = colList('members').map(m => {
    const expectedSessions = ss.filter(x => sessionEligible(x.rec, act.rec, m.id));
    const n = att.filter(a => String(a.rec.memberId) === m.id && present(a)).length;
    const expected = expectedSessions.length, requiredMin = expected ? Math.min(minimum, expected) : 0;
    return { memberId: m.id, name: m.rec.name, attended: n, expected, rate: expected ? Math.round(n / expected * 10000) / 100 : 0, min: requiredMin, ok: expected > 0 && n >= requiredMin };
  });
  return { total: ids.length, min: minimum, sessions, rows };
}
function canManageSessionAttendance(ctx) {
  return !!BCH[ctx.role] && (ctx.role === 'Bí thư' || grantMode(ctx, 'attendance_edit') === 'edit' || grantMode(ctx, 'activities_edit') === 'edit');
}
function apiSessionAttendance(r, ctx) {
  if (!canManageSessionAttendance(ctx)) fail('FORBIDDEN', 'Bạn chưa được cấp quyền xem điểm danh buổi.');
  const s = colGet('sessions', String(r.sessionId || '')); if (!s) fail('NOT_FOUND', 'Không tìm thấy buổi điểm danh.');
  const activity = colGet('activities', String(s.rec.activityId || '')); if (!activity) fail('NOT_FOUND', 'Không tìm thấy hoạt động của buổi.');
  const rows = colList('members').filter(m => sessionEligible(s.rec, activity.rec, m.id)).map(m => {
    const records = colList('attendance').filter(x => String(x.rec.sessionId || '') === s.id && String(x.rec.memberId || '') === m.id);
    records.sort((a,b) => String(b.rec.checkedAt || b.rec.time || '').localeCompare(String(a.rec.checkedAt || a.rec.time || '')));
    const rec = records[0] ? records[0].rec : null;
    return { memberId: m.id, name: m.rec.name || '', status: rec ? String(rec.status || 'Đã ghi nhận') : 'Chưa điểm danh', checkedAt: rec ? String(rec.checkedAt || rec.time || '') : '', lateMinutes: rec && rec.lateMinutes != null ? Number(rec.lateMinutes) : null, method: rec ? String(rec.checkinMethod || rec.method || '') : '' };
  }).sort((a,b) => a.name.localeCompare(b.name, 'vi'));
  const present = rows.filter(x => /^Có mặt/.test(x.status)).length;
  const checked = rows.filter(x => x.status !== 'Chưa điểm danh').length;
  return { activityId: activity.id, activityName: activity.rec.name || '', sessionId: s.id, sessionTitle: s.rec.title || '', expected: rows.length, checked, present, late: rows.filter(x => x.status === 'Có mặt muộn').length, rows, serverTime: iso() };
}
/* ---- QR cá nhân của đoàn viên (5 phút) ---- */
const memberQrSig = (id, exp) => hmac('member-qr|' + id + '|' + exp, pepper()).slice(0, 24);
function parseMemberQr(qr) {
  const p = String(qr || '').split('.'), nm = Math.floor(now() / 60000), em = Number(p[2]);
  if (p.length !== 4 || p[0] !== 'M1' || !/^[A-Za-z0-9_-]{1,64}$/.test(p[1]) || !/^\d{8,12}$/.test(p[2]) || em < nm || em > nm + 6 || !same(memberQrSig(p[1], p[2]), p[3])) fail('BAD_TOKEN', 'QR đoàn viên không hợp lệ hoặc đã hết hạn. Hãy tạo mã QR mới.');
  return p;
}
function apiMemberQrToken(r, ctx) {
  const id = String(r.memberId || ctx.memberId || ''); if (!id) fail('NO_MEMBER', 'Tài khoản chưa gắn hồ sơ đoàn viên.');
  if (!BCH[ctx.role] && String(ctx.memberId || '') !== id) fail('FORBIDDEN', 'Bạn chỉ được tạo QR cho hồ sơ của mình.');
  const m = colGet('members', id); if (!m) fail('NOT_FOUND', 'Không tìm thấy hồ sơ đoàn viên.');
  const exp = Math.floor(now() / 60000) + 5; return { token: 'M1.' + id + '.' + exp + '.' + memberQrSig(id, exp), memberId: id, memberName: m.rec.name || '', expiresAt: new Date(exp * 60000).toISOString() };
}
function apiLookupMemberQr(r, ctx) {
  if (!BCH[ctx.role]) fail('FORBIDDEN', 'Chỉ BCH được tra cứu QR đoàn viên.'); const p = parseMemberQr(r.qr);
  const m = colGet('members', p[1]); if (!m) fail('NOT_FOUND', 'Không tìm thấy hồ sơ đoàn viên.');
  return { member: { id: m.id, name: m.rec.name || '', group: m.rec.group || '', status: m.rec.status || '', kind: m.rec.kind || '', joined: m.rec.joined || '' } };
}
function apiCheckinMemberQr(r, ctx) {
  if (!BCH[ctx.role]) fail('FORBIDDEN', 'Chỉ BCH được xác nhận điểm danh bằng QR cá nhân.');
  if (ctx.role !== 'Bí thư' && grantMode(ctx, 'attendance_edit') !== 'edit') fail('FORBIDDEN', 'Bạn chưa được cấp quyền ghi nhận điểm danh.');
  const p = parseMemberQr(r.qr), member = colGet('members', p[1]); if (!member) fail('NOT_FOUND', 'Không tìm thấy hồ sơ đoàn viên.');
  const session = colGet('sessions', String(r.sessionId || '')); if (!session) fail('NOT_FOUND', 'Không tìm thấy buổi điểm danh.');
  const activity = colGet('activities', session.rec.activityId); if (!activity) fail('NOT_FOUND', 'Hoạt động của buổi điểm danh không còn tồn tại.');
  const w = sessionWindow(session.rec), t = now(); if (t < w.from || t > w.to) fail('CLOSED', 'Buổi này chưa mở hoặc đã đóng điểm danh.');
  if (sessionClosed(session.rec, activity.rec)) fail('CLOSED', 'Buổi hoặc hoạt động đã kết thúc/hủy.');
  if (notAssigned(activity.rec, member.id, session.rec)) fail('NOT_ASSIGNED', 'Đoàn viên này không thuộc diện tham gia hoặc chưa đăng ký buổi này.');
  const id = 'AT_' + session.id + '_' + member.id, ex = colGet('attendance', id) || colList('attendance').find(x => String(x.rec.sessionId || '') === session.id && String(x.rec.memberId || '') === member.id) || null;
  if (ex) return { already: true, memberName: member.rec.name || '', activity: activity.rec.name || '', session: session.rec.title || '', status: ex.rec.status || '' };
  const L = lateInfo(session.rec);
  const rec = { id, activityId: session.rec.activityId, sessionId: session.id, memberId: member.id, memberName: member.rec.name || '', status: L.late > 0 ? 'Có mặt muộn' : 'Có mặt đúng giờ', checkedAt: L.checked.toISOString(), lateMinutes: L.late, time: L.checked.toISOString(), method: 'qr-member', checkinMethod: 'QR cá nhân', verifiedBy: ctx.account.name, confirmed: true };
  colPut('attendance', rec, ctx.account.name); notifyDataChange('attendance', null, rec, ctx.account.name);
  return { already: false, memberName: rec.memberName, activity: activity.rec.name || '', session: session.rec.title || '', status: rec.status, attendance: rec };
}
function apiCertPublic(r) {
  const p = String(r.qr || '').split('.');
  if (p.length !== 3 || p[0] !== 'C1' || !/^[A-Za-z0-9_-]{1,80}$/.test(p[1]) || !same(certToken(p[1]), r.qr)) return { valid: false, reason: 'invalid' };
  const c = colGet('certificates', p[1]); if (!c) return { valid: false, reason: 'invalid' };
  if (c.rec.revoked === true || c.rec.status === 'Đã thu hồi') return { valid: false, reason: 'revoked' };
  const doc = certificateDocument(c.rec.certificateFile || '');
  if (!doc || (c.rec.status && c.rec.status !== 'Đã phát hành')) return { valid: false, reason: 'pending' };
  return { valid: true, title: c.rec.title || '', memberName: c.rec.memberName || '', year: c.rec.year || '', code: c.rec.code || '', recipientType: c.rec.recipientType || (c.rec.memberId ? 'Đoàn viên' : 'Người ngoài'), document: doc.data, documentType: doc.mime, fileName: c.rec.certificateFileName || 'Giay-chung-nhan', issuedAt: c.rec.issuedAt || c.rec.createdAt || '' };
}
function apiFileGet(r) { return { data: fileData(String(r.id || '').replace(/^drive:/, '')) }; }

const TEST_PURGE_PROTECTED = new Set(['accounts','audit','auditLog','backups']);
const TEST_PURGE_PROTECTED_DOCS = ['settings','evaluationCriteria','kpiConfig','kpiRule','userGrants','financeActiveCampaign','financeUpdatedAt','publicSlogan','organizationProfile'];
function isMarkedTestRecord(id, rec) {
  return !!(rec && (rec.isTestData === true || rec.isDemo === true)) || /(?:^|[-_])(?:DEMO|TEST)(?:[-_]|$)/i.test(String(id || ''));
}
function buildTestPurgePlan() {
  const remove = new Map();
  const mark = (c, id) => { if (!remove.has(c)) remove.set(c, new Set()); remove.get(c).add(String(id)); };
  for (const c of COLS) {
    if (TEST_PURGE_PROTECTED.has(c)) continue;
    for (const row of colList(c)) if (isMarkedTestRecord(row.id, row.rec)) mark(c, row.id);
  }
  const ids = c => remove.get(c) || new Set();
  const memberIds = ids('members'), activityIds = ids('activities'), taskIds = ids('tasks'), surveyIds = ids('surveys'), newsIds = ids('news');
  /* Thu hồi dữ liệu phát sinh tự động từ bản ghi thử: buổi của hoạt động, điểm danh, phản hồi và thông báo. */
  for (const row of colList('sessions')) if (activityIds.has(String(row.rec.activityId || ''))) mark('sessions', row.id);
  const sessionIds = ids('sessions'); /* lấy sau cascade để bao gồm các buổi vừa đánh dấu */
  for (const row of colList('attendance')) if (sessionIds.has(String(row.rec.sessionId || '')) || activityIds.has(String(row.rec.activityId || '')) || memberIds.has(String(row.rec.memberId || ''))) mark('attendance', row.id);
  for (const c of ['tasks','requests','selfEvaluations','kpi','awards','memberHistory','memberDocuments','transferRequests','memberEvaluations','memberDues','certificates','libraryAttempts','surveyResponses']) {
    for (const row of colList(c)) {
      const r = row.rec || {};
      const linkedMember = memberIds.has(String(r.memberId || '')) || memberIds.has(String(r.requesterId || ''));
      const linkedActivity = activityIds.has(String(r.activityId || ''));
      const linkedTask = taskIds.has(String(r.taskId || ''));
      if (linkedMember || linkedActivity || linkedTask || (c === 'surveyResponses' && surveyIds.has(String(r.surveyId || ''))) || (c === 'libraryAttempts' && ids('libraryExams').has(String(r.examId || '')))) mark(c, row.id);
    }
  }
  for (const row of colList('notifications')) {
    const r = row.rec || {};
    const sourceIds = [r.activityId, r.taskId, r.surveyId, r.newsId, r.memberId, r.awardId].filter(Boolean).map(String);
    if (sourceIds.some(x => activityIds.has(x) || taskIds.has(x) || surveyIds.has(x) || newsIds.has(x) || memberIds.has(x) || ids('awards').has(x))) mark('notifications', row.id);
  }
  const removedNotifIds = ids('notifications'); /* lấy sau khi cascade thông báo */
  for (const row of colList('notificationReads')) if (removedNotifIds.has(String(row.rec.notifId || row.rec.notificationId || ''))) mark('notificationReads', row.id);
  /* A notification may itself be the only evidence of an event linked by a source ID. */
  const counts = {}, allIds = [];
  for (const [c, set] of remove.entries()) if (set.size) { counts[c] = set.size; for (const id of set) allIds.push({ col: c, id }); }
  return { remove, counts, total: allIds.length, rows: allIds };
}
function apiTestDataPreview(_r, ctx) {
  if (ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ Bí thư được kiểm tra dữ liệu thử nghiệm.');
  const plan = buildTestPurgePlan();
  return { total: plan.total, counts: plan.counts, protected: ['accounts','audit','auditLog','backups'].concat(TEST_PURGE_PROTECTED_DOCS) };
}
function collectDriveFileRefs(value, out, depth) {
  if (depth > 32 || value == null) return;
  if (typeof value === 'string') { const m = /^drive:([0-9a-f]{32})$/i.exec(value); if (m) out.add(m[1]); return; }
  if (Array.isArray(value)) { for (const item of value) collectDriveFileRefs(item, out, depth + 1); return; }
  if (typeof value === 'object') for (const v of Object.values(value)) collectDriveFileRefs(v, out, depth + 1);
}
function apiPurgeTestData(r, ctx) {
  if (ctx.role !== 'Bí thư') fail('FORBIDDEN', 'Chỉ Bí thư được dọn dữ liệu thử nghiệm.');
  if (String(r.confirmPhrase || '').trim() !== 'XOA DU LIEU THU NGHIEM') fail('CONFIRM_REQUIRED', 'Cụm xác nhận không chính xác. Chưa có dữ liệu nào bị xóa.');
  const plan = buildTestPurgePlan();
  if (!plan.total) return { total: 0, deleted: {}, backup: '', filesDeleted: 0 };
  const backup = backupNow('before-test-cleanup');
  for (const item of plan.rows) colDel(item.col, item.id);
  /* Loại bỏ cấu hình hình nền cũ đã bị gỡ khỏi UI; các thiết lập hệ thống còn lại vẫn được giữ nguyên. */
  const settings = docGet('settings');
  if (settings && (settings.leafData || settings.v1416SampleData)) {
    const nextSettings = Object.assign({}, settings, { v1416SampleData: false });
    delete nextSettings.leafData;
    docPut('settings', nextSettings, ctx.account.name);
  }
  /* Xóa tài nguyên tách rời chỉ khi không còn bất kỳ bản ghi/cấu hình đang dùng nào tham chiếu tới tệp đó. */
  const refs = new Set(); collectDriveFileRefs(S.cols, refs, 0); collectDriveFileRefs(S.docs, refs, 0);
  let filesDeleted = 0;
  const filesDir = path.join(DATA, 'files');
  if (fs.existsSync(filesDir)) for (const name of fs.readdirSync(filesDir)) if (/^[0-9a-f]{32}$/i.test(name) && !refs.has(name)) { try { fs.unlinkSync(path.join(filesDir, name)); filesDeleted++; } catch (e) { console.error('Không xóa được tệp thử nghiệm mồ côi:', name, e.message); } }
  colPut('auditLog', { id: 'AUD-TEST-CLEAN-' + now() + '-' + hex(3), time: iso(), actor: ctx.account.name || 'Bí thư', actorAccountId: String(ctx.account.id), role: 'Bí thư', action: 'Dọn dữ liệu thử nghiệm', target: plan.total + ' bản ghi ở ' + Object.keys(plan.counts).length + ' nhóm dữ liệu', reason: 'Bản sao lưu trước khi dọn: ' + backup + '; tệp đính kèm mồ côi đã xóa: ' + filesDeleted }, ctx.account.name);
  persistNow();
  return { total: plan.total, deleted: plan.counts, backup, filesDeleted, protected: ['accounts','audit','auditLog','backups'].concat(TEST_PURGE_PROTECTED_DOCS) };
}

const HANDLERS = { status: apiStatus, publicBrand: apiPublicBrand, testDataPreview: apiTestDataPreview, purgeTestData: apiPurgeTestData, getSalt: apiGetSalt, setup: apiSetup, login: apiLogin, passkeyLoginFinish: apiPasskeyLoginFinish, passkeyEnrollBegin: apiPasskeyEnrollBegin, passkeyEnrollFinish: apiPasskeyEnrollFinish, passkeyEnrollIssue: apiPasskeyEnrollIssue, recover: apiRecover, loginGateManage: apiLoginGateManage, logout: apiLogout, logoutOthers: apiLogoutOthers, ping: apiPing, activity: apiActivity, notificationManage: apiManageNotification,
  memberQrToken: apiMemberQrToken, lookupMemberQr: apiLookupMemberQr, checkinMemberQr: apiCheckinMemberQr, changePassword: apiChangePassword, adminSetPassword: apiAdminSetPassword, changeAccountRole: apiChangeAccountRole,
  snapshot: apiSnapshot, sync: apiSync, sessionToken: apiSessionToken, checkin: apiCheckin, attendanceSummary: apiAttendanceSummary, sessionAttendance: apiSessionAttendance, certPublic: apiCertPublic, fileGet: apiFileGet };
const PUBLIC = { status: 1, publicBrand: 1, getSalt: 1, setup: 1, login: 1, passkeyLoginFinish: 1, passkeyEnrollBegin: 1, passkeyEnrollFinish: 1, recover: 1, certPublic: 1 };
async function route(req, ip) {
  const a = String(req.action || ''), h = HANDLERS[a];
  if (!h) fail('NO_ACTION', 'Hành động không hợp lệ');
  return await h(req, PUBLIC[a] ? null : authCtx(req.token, a), ip);
}

/* ===================== HTTP ===================== */
const attempts = new Map();   /* giới hạn tần suất theo IP cho các hành động công khai */
function throttled(ip, action) {
  if (!PUBLIC[action] || action === 'status') return false;
  const t = now(), key = ip + '|' + action, a = (attempts.get(key) || []).filter(x => t - x < 60000); a.push(t); attempts.set(key, a);
  return a.length > (action === 'certPublic' ? 180 : 40);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const STATIC_OK = /^\/(index\.html|manifest\.webmanifest|sw\.js|\.nojekyll|icons\/[\w.-]+|assets\/[\w.-]+)$/;
function readCookie(cookieHeader, name) { const parts = String(cookieHeader || '').split(';'); for (const part of parts) { const i = part.indexOf('='); if (i < 0) continue; if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim(); } return ''; }
function sessionCookie(token) { if (SESSION_COOKIE_SAMESITE === 'None' && !SESSION_COOKIE_SECURE) fail('COOKIE_CONFIG', 'SameSite=None bắt buộc bật Secure cho cookie phiên.'); let c = SESSION_COOKIE_NAME + '=' + String(token || '') + '; Path=/; HttpOnly; SameSite=' + SESSION_COOKIE_SAMESITE + '; Max-Age=' + Math.floor(SESSION_MS / 1000); if (SESSION_COOKIE_SECURE) c += '; Secure'; return c; }
function clearSessionCookie() { let c = SESSION_COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=' + SESSION_COOKIE_SAMESITE + '; Max-Age=0'; if (SESSION_COOKIE_SECURE) c += '; Secure'; return c; }
function sendJson(res, code, obj, extraHeaders) { const b = JSON.stringify(obj); const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': CORS_ORIGIN, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin', 'X-Content-Type-Options': 'nosniff' }; if (process.env.NODE_ENV === 'production') headers['Strict-Transport-Security'] = 'max-age=31536000'; Object.assign(headers, extraHeaders || {}); res.writeHead(code, headers); res.end(b); }
function serveStatic(req, res, url) {
  const p = url === '/' ? '/index.html' : url;
  if (!STATIC_OK.test(p)) { res.writeHead(404); return res.end('Not found'); }
  const f = path.join(STATIC, p); if (!f.startsWith(STATIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    let body = buf;
    if (p === '/index.html') {   /* cùng một máy chủ phát trang và API: tự trỏ trang tới API này */
      body = Buffer.from(buf.toString('utf8').split("window.BALANG_API_URL = '';").join("window.BALANG_API_URL = location.origin + '/api';").split('window.BALANG_PREVIEW_MODE = true;').join('window.BALANG_PREVIEW_MODE = false;'), 'utf8');   /* khai báo xuất hiện nhiều lần: thay tất cả */
    }
    const headers = { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' }; if (process.env.NODE_ENV === 'production') headers['Strict-Transport-Security'] = 'max-age=31536000'; res.writeHead(200, headers);
    res.end(body);
  });
}
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') { const origin = String(req.headers.origin || ''); if (!origin || origin !== CORS_ORIGIN) { res.writeHead(403, { 'Cache-Control': 'no-store' }); return res.end(); } res.writeHead(204, { 'Access-Control-Allow-Origin': CORS_ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Max-Age': '600', 'Vary': 'Origin' }); return res.end(); }
  if (req.method === 'GET' && (url === '/healthz' || url === '/api')) return sendJson(res, 200, { ok: true, service: 'balang-chidoan', version: VERSION });
  if (req.method === 'GET') return serveStatic(req, res, url);
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  const requestOrigin = String(req.headers.origin || ''); if ((process.env.NODE_ENV === 'production' && requestOrigin !== CORS_ORIGIN) || (requestOrigin && requestOrigin !== CORS_ORIGIN)) return sendJson(res, 403, { ok: false, code: 'ORIGIN', error: 'Nguồn truy cập không được phép.' });
  const chunks = []; let size = 0, dead = false;
  req.on('data', d => { size += d.length; if (size > MAX_BODY) { dead = true; sendJson(res, 413, { ok: false, code: 'TOO_BIG', error: 'Dữ liệu gửi lên quá lớn.' }); req.destroy(); } else chunks.push(d); });
  req.on('end', async () => {
    if (dead) return;
    let out, responseHeaders = {};
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      /* Chỉ chấp nhận phiên từ cookie HttpOnly do máy chủ cấp; bỏ qua token trong body để chặn đường vòng bearer-token. */
      body.token = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
      /* X-Forwarded-For do khách tự đặt được nên mặc định bỏ qua; sau proxy tin cậy (TRUST_PROXY=1) lấy mục CUỐI do proxy thêm vào */
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
      const ip = (TRUST_PROXY && xff.length) ? xff[xff.length - 1] : String(req.socket.remoteAddress || '');
      if (throttled(ip, String(body.action || ''))) fail('RATE', 'Thử quá nhiều lần. Vui lòng đợi một phút.');
      out = { ok: true, data: await route(body, ip) };
      if (out.data && out.data.token) { const issuedToken = out.data.token; delete out.data.token; responseHeaders['Set-Cookie'] = sessionCookie(issuedToken); }
      if (body.action === 'logout') responseHeaders['Set-Cookie'] = clearSessionCookie();
    } catch (err) { out = { ok: false, code: err.code || 'ERR', error: err.code ? String(err.message) : 'Lỗi máy chủ: ' + err.message, data: err.data === undefined ? null : err.data }; if (err.code === 'AUTH' || err.code === 'AUTH_IDLE') responseHeaders['Set-Cookie'] = clearSessionCookie(); if (!err.code) console.error(err); }
    sendJson(res, 200, out, responseHeaders);
  });
});

/* ===================== Khởi động / dòng lệnh ===================== */
function ensureSetupKey() {
  if (Object.keys(S.auth).length || process.env.SETUP_KEY) return;
  if (!S.meta.setupKey) { S.meta.setupKey = hex(8).toUpperCase().match(/.{4}/g).join('-'); persistSoon(); }
  console.log('\n  MÃ THIẾT LẬP (dùng 1 lần để tạo tài khoản Bí thư đầu tiên): ' + S.meta.setupKey + '\n');
}
function main() {
  const cmd = process.argv[2];
  if (cmd === 'generate-key') { console.log('BALANG_DATA_KEY=' + crypto.randomBytes(32).toString('base64url')); return; }
  if (SESSION_COOKIE_SAMESITE === 'None' && !SESSION_COOKIE_SECURE) { console.error('CẤU HÌNH COOKIE KHÔNG HỢP LỆ: SameSite=None bắt buộc Secure.'); process.exit(1); }
  if (process.env.NODE_ENV === 'production') {
    try { if (!dataKey()) fail('DATA_KEY_REQUIRED', 'Thiếu BALANG_DATA_KEY. Hãy tạo khóa bằng lệnh generate-key và lưu trong kho bí mật riêng của máy chủ.'); webAuthnConfig(); }
    catch (e) { console.error('CẤU HÌNH BẢO MẬT KHÔNG HỢP LỆ: ' + e.message); process.exit(1); }
  }
  load();
  if (dataKey()) {
    migrateEncryptedDirectory(path.join(DATA, 'files'));
    migrateExistingBackups();
  }
  if (cmd === 'backup') { persistNow(); console.log('Đã sao lưu: ' + backupNow('manual')); return; }
  if (cmd === 'passkey-code' || cmd === 'passkey-reset-code') {
    const username = process.argv[3], id = authFindByUser(username);
    if (!id || !colGet('accounts', id)) { console.error('Không tìm thấy tài khoản có tên đăng nhập: ' + String(username || '')); process.exit(1); }
    if (cmd === 'passkey-reset-code') { S.auth[id].passkeys = []; dropSessions(id); accountSecurityAudit('Thu hồi Passkey bằng thao tác tại máy chủ', colGet('accounts', id).rec, 'Quản trị viên cấp mã khôi phục từ dòng lệnh.'); }
    const issued = issuePasskeyEnrollmentCode(id, 'server-console'); persistNow();
    console.log('MÃ KÍCH HOẠT PASSKEY (hết hạn sau 60 phút, chỉ dùng một lần): ' + issued.code); return;
  }
  if (cmd === 'restore') {
    const f = process.argv[3]; if (!f || !fs.existsSync(f)) { console.error('Dùng: node server.js restore <đường dẫn tệp sao lưu>'); process.exit(1); }
    JSON.parse(decryptText(fs.readFileSync(f, 'utf8'))); if (fs.existsSync(storeFile())) backupNow('before-restore'); fs.copyFileSync(f, storeFile());
    try { const src = path.join(DATA, 'backups', 'files'), dst = path.join(DATA, 'files'); if (fs.existsSync(src)) { fs.mkdirSync(dst, { recursive: true }); fs.readdirSync(src).forEach(x => { const d = path.join(dst, x); if (!fs.existsSync(d)) fs.copyFileSync(path.join(src, x), d); }); console.log('Đã khôi phục cả ảnh/giấy chứng nhận từ backups/files.'); } } catch (e) { console.error('Khôi phục tệp lỗi:', e.message); }
    console.log('Đã khôi phục từ ' + f + '. Hãy khởi động lại máy chủ.'); return;
  }
  if (cmd === 'newkey') { if (Object.keys(S.auth).length) { console.error('Hệ thống đã có tài khoản; không cấp mã thiết lập mới.'); process.exit(1); } S.meta.setupKey = hex(8).toUpperCase().match(/.{4}/g).join('-'); persistNow(); dirty = true; persistNow(); console.log('MÃ THIẾT LẬP: ' + S.meta.setupKey); return; }
  if (!S.meta.labelsMigrated) migrateLabels();
  migrateNotificationRecipients();
  migrateActivitySessions();
  migrateCertificateTokens();
  ensureSetupKey(); persistNow(); dailyBackupIfNeeded();
  try { runScheduledNotifications(); } catch (e) { console.error('Thông báo định kỳ khởi động lỗi:', e.message); }
  setInterval(() => { try { dailyBackupIfNeeded(); } catch (e) { console.error('Sao lưu lỗi:', e.message); } }, 3600 * 1000).unref();
  const reminderInterval = Math.max(1000, Number(process.env.BALANG_REMINDER_INTERVAL_MS) || 15 * 60 * 1000);
  setInterval(() => { try { runScheduledNotifications(); } catch (e) { console.error('Thông báo định kỳ lỗi:', e.message); } }, reminderInterval).unref();
  const bye = () => { try { persistNow(); } catch (e) {} process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
  server.listen(PORT, HOST, () => console.log('Chi đoàn Ba Lăng ' + VERSION + ' đang chạy tại http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '  (dữ liệu: ' + DATA + ')'));
}
if (require.main === module) main();
module.exports = { server, load, S: () => S, COLS };
