/* Production backup/restore UI must use Google Drive; browser JSON is demo-only. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const business = fs.readFileSync(path.join(__dirname, '..', 'google', 'V1458_BUSINESS.gs'), 'utf8');
const bridge = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const page = html.split('\n').find(line => line.startsWith('function backupPage(){')) || '';
assert.ok(page, 'legacy backup page must remain present');
assert.match(page, /serverMode\?`<button[^`]*v1458CreateDriveBackup\(\)[^`]*v1458LoadDriveBackups\(\)/, 'Google production mode must create/list Drive backups');
assert.match(page, /:`<button[^`]*backupJson\(\)[^`]*restoreJson/, 'browser JSON backup/restore must exist only in the non-server demo branch');
assert.match(page, /serverMode\?`<div class="panel"><div class="panelhead"><h2>Bản sao lưu Google Drive/, 'production page must describe full-system Drive backups');
assert.match(bridge, /restoreBackup:\s*async function\s*\(fileId, confirmPhrase\)\s*\{[^}]*api\('backupRestore'/, 'restore UI must call the authenticated backend restore API');
assert.match(business, /function apiBackupRestore\(request, ctx\)[\s\S]*?ctx\.role !== 'Bí thư'[\s\S]*?PHUC_HOI_V1458[\s\S]*?v1458DriveRestoreBackup_/, 'server must restrict complete Drive restore to Bí thư and enforce confirmation');
console.log('PASS: production backup/restore page uses Google Drive and full restore API; JSON is demo-only');
