/* Preserve the legacy profile-photo request Data URL contract during Drive offload. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const business = fs.readFileSync(path.join(root, 'google', 'V1458_BUSINESS.gs'), 'utf8');
const start = html.indexOf('async function v1458PrepareSyncValue(value, depth) {');
const end = html.indexOf('\nasync function api(action, body, auth)', start);
assert.ok(start >= 0 && end > start, 'sync preparation function exists inside the approved API bridge');
const functionSource = html.slice(start, end) + '\nthis.prepare = v1458PrepareSyncValue;';
let uploadCalls = 0;
const context = {
  v1458UploadDataUrl: async value => { uploadCalls++; return 'drive:encrypted-ref'; },
  Error, Number, Array, Object, String, RegExp
};
vm.createContext(context);
vm.runInContext(functionSource, context);
(async () => {
  const photo = 'data:image/jpeg;base64,' + 'A'.repeat(25000);
  const request = { type: 'Cập nhật hồ sơ', photoData: photo, memberId: 'm-1' };
  const prepared = await context.prepare({ ops: [{ col: 'requests', id: 'r-1', rec: request }] }, 0);
  assert.equal(prepared.ops[0].rec.photoData, photo, 'valid profile JPEG remains an inline Data URL for the existing review UI');
  assert.equal(uploadCalls, 0, 'profile photo must not be changed into a Drive reference');

  const generic = 'data:image/png;base64,' + 'A'.repeat(25000);
  const genericPrepared = await context.prepare({ ops: [{ col: 'members', id: 'm-1', rec: { photo: generic } }] }, 0);
  assert.equal(genericPrepared.ops[0].rec.photo, 'drive:encrypted-ref');
  assert.equal(uploadCalls, 1, 'other large image data continues through encrypted Drive chunk upload');

  await assert.rejects(
    context.prepare({ ops: [{ col: 'requests', id: 'r-2', rec: { type: 'Cập nhật hồ sơ', photoData: 'data:image/png;base64,' + 'A'.repeat(25000) } }] }, 0),
    /JPEG hợp lệ/
  );
  await assert.rejects(
    context.prepare({ ops: [{ col: 'requests', id: 'r-3', rec: { type: 'Cập nhật hồ sơ', photoData: 'data:image/jpeg;base64,' + 'A'.repeat(260001) } }] }, 0),
    /không vượt 260 KB/
  );
  assert.match(business, /raw\.photoData\.length > 260000/);
  assert.ok(business.includes('!/^data:image\\/jpeg;base64,'));
  console.log('PASS: profile-change JPEG remains compatible with the original request-review/approval flow');
  console.log('PASS: other large images still use encrypted Drive uploads; invalid profile photos are rejected before upload');
})().catch(error => { console.error(error); process.exitCode = 1; });
