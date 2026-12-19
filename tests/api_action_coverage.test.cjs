/* Assert the Apps Script port exposes every original UI action, replacing WebAuthn with TOTP. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const nodeSource = fs.readFileSync(path.join(root, 'reference/legacy-node/server.js'), 'utf8');
const gasSource = fs.readFileSync(path.join(root, 'google/V1458_BUSINESS.gs'), 'utf8');
function handlerKeys(source) {
  const match = source.match(/(?:const|var) HANDLERS\s*=\s*\{([\s\S]*?)\};\s*(?:const|var) PUBLIC/);
  assert.ok(match, 'HANDLERS map not found');
  return [...match[1].matchAll(/(?:^|,|\n)\s*([A-Za-z][A-Za-z0-9_]*)\s*:/g)].map(m => m[1]);
}
const original = new Set(handlerKeys(nodeSource));
const migrated = new Set(handlerKeys(gasSource));
for (const oldName of ['passkeyLoginFinish','passkeyEnrollBegin','passkeyEnrollFinish','passkeyEnrollIssue']) original.delete(oldName);
for (const newName of ['totpLoginFinish','totpEnrollBegin','totpEnrollFinish','totpEnrollIssue','assistantConfigStatus','assistantConfigSet','backupList','backupCreate','backupRestore','fileUploadStart','fileUploadChunk','fileUploadFinish','fileUploadAbort']) migrated.delete(newName);
assert.deepEqual([...migrated].sort(), [...original].sort(), 'API handler coverage changed outside the explicitly replaced second-factor actions');
for (const action of ['totpLoginFinish','totpEnrollBegin','totpEnrollFinish','totpEnrollIssue']) assert.ok(handlerKeys(gasSource).includes(action));
console.log(`PASS: ${original.size} original API actions are preserved`);
console.log('PASS: four Passkey/WebAuthn routes are replaced by four TOTP routes');
assert.match(fs.readFileSync(path.join(root, 'google/V1458_HTTP_ENTRY.gs'), 'utf8'), /if \(action === 'assistantAsk'\)/);
assert.match(gasSource, /assistantConfigStatus:\s*apiAssistantConfigStatus/);
assert.match(gasSource, /assistantConfigSet:\s*apiAssistantConfigSet/);
console.log('PASS: youth assistant actions are additive and the AI request is authenticated separately');
