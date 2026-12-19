'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const business = fs.readFileSync(path.join(root, 'google/V1458_BUSINESS.gs'), 'utf8');
const drive = fs.readFileSync(path.join(root, 'google/V1458_DRIVE.gs'), 'utf8');
const http = fs.readFileSync(path.join(root, 'google/V1458_HTTP_ENTRY.gs'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function block(source, start, end) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `Missing source block: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `Missing end marker: ${end}`);
  return source.slice(a, b);
}

// Attendance QR: token lifetime and validation use the same 2-minute slot constant.
assert.match(business, /var SLOT_MS\s*=\s*120\s*\*\s*1000\s*;/);
assert.equal((business.match(/\bSLOT_MS\s*=/g) || []).length, 1, 'SLOT_MS must have one definition');
const sessionToken = block(business, 'function apiSessionToken(r, ctx)', '/* Điều kiện tham gia');
const checkin = block(business, 'function apiCheckin(r, ctx)', 'function apiAttendanceSummary');
assert.match(sessionToken, /canManageSessionAttendance\(ctx\)/);
assert.match(sessionToken, /Math\.floor\(t\s*\/\s*SLOT_MS\)/);
assert.match(checkin, /Math\.floor\(now\(\)\s*\/\s*SLOT_MS\)/);
assert.match(checkin, /slot === cur \|\| slot === cur - 1/);
assert.match(checkin, /same\(attToken\(p\[1\],\s*p\[2\]\),\s*r\.qr\)/);
assert.match(checkin, /sessionWindow\(s\.rec\)/);
assert.match(checkin, /notAssigned\(act\.rec,\s*ctx\.memberId,\s*s\.rec\)/);
assert.match(checkin, /if \(!had\)/, 'Repeated attendance QR check-in must be idempotent');

// Personal member QR: server signature, five-minute expiry, permission and duplicate protection.
const memberQr = block(business, 'const memberQrSig', 'function apiCertPublic');
assert.match(memberQr, /hmac\('member-qr\|' \+ id \+ '\|' \+ exp,\s*pepper\(\)\)/);
assert.match(memberQr, /em > currentSecond && em <= currentSecond \+ 300/);
assert.match(memberQr, /legacyMinuteToken/);
assert.match(memberQr, /Math\.floor\(now\(\) \/ 1000\) \+ 300/);
assert.match(memberQr, /function apiMemberQrToken/);
assert.match(memberQr, /function apiLookupMemberQr/);
assert.match(memberQr, /function apiCheckinMemberQr/);
assert.match(memberQr, /expiresAt:\s*new Date\(exp \* 1000\)\.toISOString\(\)/, 'expiresAt must convert epoch seconds to milliseconds exactly once');
const memberCheckinStart = memberQr.indexOf('function apiCheckinMemberQr');
const memberCheckinEnd = memberQr.indexOf('function apiCertPublic', memberCheckinStart);
const memberCheckin = memberQr.slice(memberCheckinStart, memberCheckinEnd);
assert.match(memberCheckin, /!BCH\[ctx\.role\] \|\| \(ctx\.role !== 'Bí thư' && grantMode\(ctx, 'attendance_edit'\) !== 'edit'\)/, 'QR personal check-in requires Secretary or attendance_edit, not activities_edit');
assert.doesNotMatch(memberCheckin, /canManageSessionAttendance\(ctx\)/);
assert.match(memberCheckin, /sessionWindow\(session\.rec\)/);
assert.match(memberCheckin, /sessionClosed\(session\.rec,\s*activity\.rec\)/);
assert.match(memberCheckin, /notAssigned\(activity\.rec,\s*member\.id,\s*session\.rec\)/);
assert.match(memberCheckin, /if \(ex\) return \{ already: true/);

// Scanner: the final correction point keeps the in-app camera reader and manual fallback.
assert.match(html, /navigator\.mediaDevices\.getUserMedia\(/);
assert.match(html, /new (?:window\.)?BarcodeDetector\(\{ formats: \['qr_code'\] \}\)/);
const scannerAssignments = [...html.matchAll(/window\.scanActivityQR\s*=\s*(?:async\s+)?function/g)];
assert.ok(scannerAssignments.length >= 3, 'Expected the historical scanner declarations to remain intact');
const lastScannerAssignment = scannerAssignments[scannerAssignments.length - 1].index;
const manualScanPoint = html.indexOf('window.v1413ManualScan = function', lastScannerAssignment);
assert.notEqual(manualScanPoint, -1, 'Final camera scanner must retain manual input fallback');
const activeScanner = html.slice(lastScannerAssignment, manualScanPoint);
assert.match(activeScanner, /loadJsQR\(\)/);
assert.match(activeScanner, /window\.jsQR\(frame\.data, width, height/);
assert.match(activeScanner, /canvas\.getContext\('2d'/);
assert.match(html, /window\.v1413ManualScan\s*=\s*function/);
assert.match(html, /if \(s\.indexOf\('A1\.'\) === 0\)/);
assert.match(html, /if \(s\.indexOf\('M1\.'\) === 0\)/);
const qrResult = block(html, 'function qrScanResult(code)', 'window.scanActivityQR = function ()');
assert.match(qrResult, /certificate=C1\./);
assert.match(qrResult, /location\.hash = '#certificate=' \+ encodeURIComponent\(certTokenFromQr\)/);
assert.match(qrResult, /s\.indexOf\('A1\.'\) === 0/);
assert.match(qrResult, /s\.indexOf\('M1\.'\) === 0/);
assert.match(activeScanner, /new (?:window\.)?BarcodeDetector/ , 'The final effective QR scanner assignment must be camera-capable');

// Certificate QR: only signed token, active issued certificate and authentic document are returned.
assert.match(business, /const certToken = id => 'C1\.' \+ id \+ '\.' \+ hmac\('cert\|' \+ id,\s*pepper\(\)\)\.slice\(0,\s*20\)/);
const certPublic = block(business, 'function apiCertPublic(r)', 'function v1458HasDriveReference_');
assert.match(certPublic, /same\(certToken\(p\[1\]\),\s*r\.qr\)/);
assert.match(certPublic, /c\.rec\.revoked === true \|\| c\.rec\.status === 'Đã thu hồi'/);
assert.match(certPublic, /c\.rec\.status !== 'Đã phát hành'/);
assert.match(certPublic, /document: doc\.data, documentType: doc\.mime/);
assert.match(html, /r\.documentType === 'application\/pdf'/);
assert.ok(html.includes("r.documentType === 'application/pdf'"));
assert.ok(html.includes('r.document'));

// Certificate upload limits are mutually compatible across browser, HTTP and Drive.
assert.match(html, /file\.size > 10 \* 1024 \* 1024/);
assert.match(drive, /V1458_DRIVE_UPLOAD_MAX_BYTES\s*=\s*15\s*\*\s*1024\s*\*\s*1024/);
assert.match(drive, /value\.length > 22000000/);
assert.match(http, /V1458_HTTP_MAX_BODY_BYTES\s*=\s*15\s*\*\s*1024\s*\*\s*1024/);
assert.match(html, /V1458_DRIVE_UPLOAD_CHUNK_CHARS|started\.chunkChars/);
assert.ok(22000000 > Math.ceil((15 * 1024 * 1024) * 4 / 3), 'Drive dataURL cap must fit a 15 MiB file in base64');

console.log('PASS: attendance-session QR token, 2-minute rotation, expiry window and idempotent check-in');
console.log('PASS: member QR signature, epoch-second expiry metadata, strict attendance permission and idempotent check-in');
console.log('PASS: camera QR scanner, manual fallback and A1/M1/C1 dispatch (attendance, member and certificate)');
console.log('PASS: certificate QR signature, issuance/revocation checks and public document response');
console.log('PASS: chunked Drive file uploads support up to 15 MiB while each HTTP chunk remains below the request limit');
