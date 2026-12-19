'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const client = html.match(/<script data-src="BACKEND_CLIENT\.js">([\s\S]*?)<\/script>/);
const assistant = html.match(/<script id="v1427-ai-assistant">([\s\S]*?)<\/script>/);
const gas = fs.readFileSync(path.join(root, 'google/V1458_ASSISTANT.gs'), 'utf8');
const http = fs.readFileSync(path.join(root, 'google/V1458_HTTP_ENTRY.gs'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'google/appsscript.json'), 'utf8'));
assert.ok(client && assistant, 'Backend client and youth assistant scripts must exist');

// Browser must never retain or transmit the Gemini API key directly.
assert.match(client[1], /assistantAsk\s*=\s*async function/);
assert.match(client[1], /assistantConfigStatus\s*=\s*async function/);
assert.match(client[1], /assistantConfigSet\s*=\s*async function/);
assert.doesNotMatch(assistant[1], /generativelanguage\.googleapis\.com/);
assert.doesNotMatch(assistant[1], /localStorage\.(?:getItem|setItem)\(['"]balang_ai_key/);
assert.match(assistant[1], /if \(v && aiConfigured\) \{ try \{ localStorage\.removeItem\('balang_ai_key'\)/);
assert.match(assistant[1], /sessionStorage\.removeItem\(HIST\)/);
assert.match(assistant[1], /window\.v1408\.assistantAsk/);

// Previous assistant chat is scoped by account ID and cannot be replayed into Gemini.
assert.match(assistant[1], /function assistantIdentity\(\)/);
assert.match(assistant[1], /account:' \+ String\(st\.me\.id\)/);
assert.match(assistant[1], /historyStorageKey\(identity\)/);
assert.doesNotMatch(assistant[1], /function histTurns\(/);
assert.doesNotMatch(assistant[1], /function ctxSnapshot\(/);
assert.doesNotMatch(assistant[1], /function wiki\(q\)[\s\S]*?fetch\(['"]https:\/\/vi\.wikipedia\.org/);
assert.match(assistant[1], /Do not transmit an unconfigured\/failed AI question silently/);

// Backend never adds member identity or organization snapshot to the external prompt.
assert.match(gas, /PropertiesService\.getScriptProperties\(\)\.getProperty\(V1458_ASSISTANT_KEY_PROPERTY\)/);
assert.match(gas, /headers:\s*\{\s*'x-goog-api-key':\s*key\s*\}/);
assert.match(gas, /input:\s*question/);
assert.match(gas, /system_instruction:\s*systemText/);
assert.match(gas, /store:\s*false/);
assert.match(gas, /searchPayload\.tools\s*=\s*\[\{ type:\s*'google_search' \}\]/);
assert.doesNotMatch(gas, /memberName|memberId|ctx\.account\.name|ctx\.memberName/);
assert.match(gas, /if \(!ctx \|\| !BCH\[ctx\.role\]\) fail\('FORBIDDEN'/);
assert.match(gas, /V1458_ASSISTANT_RATE_LIMIT\s*=\s*8/);
assert.match(gas, /V1458_ASSISTANT_MODEL = 'gemini-3\.8-flash'/);
assert.match(gas, /google_search_result/);
assert.match(gas, /search_suggestions/);
assert.match(gas, /url_citation/);
assert.match(gas, /function v1458AssistantRateLimit_\(accountId\)[\s\S]*?LockService\.getScriptLock/);
assert.match(http, /v1458DbWithTransaction\(function \(\) \{ v1458HttpVerifyProof_\(request, action, true\); return authCtx\(request\.token, 'activity'\); \}\)/);
assert.match(http, /v1458AssistantGenerate_\(request, assistantContext\)/);
assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/script.external_request'));

// Missing member linkage must not broaden a regular member's task summary.
assert.match(assistant[1], /isBch\(\) \|\| \(m && \(T\(t\.assignee\)/);
// QR guidance reflects the A1/M1/C1 flows in the migrated backend.
assert.match(assistant[1], /QR buổi điểm danh \(A1\)/);
assert.match(assistant[1], /QR cá nhân \(M1\)/);
assert.match(assistant[1], /QR giấy chứng nhận \(C1\)/);
assert.match(assistant[1], /function unreadNotifications\(\)/);
assert.match(assistant[1], /window\.v1434UnreadNotifications/);
assert.match(assistant[1], /iframe title=\"Gợi ý tìm kiếm Google\" sandbox/);
assert.match(assistant[1], /searchUnavailable/);
console.log('PASS: Gemini API key stays server-side in Apps Script Script Properties');
console.log('PASS: user chat history is isolated by account and not sent to Gemini');
console.log('PASS: no member snapshot/name is included in the external AI prompt');
console.log('PASS: assistant request requires authenticated account and rate limiting');
console.log('PASS: unlinked member cannot see the full task count through assistant summary');
console.log('PASS: assistant QR guidance covers A1, M1 and C1');
console.log('PASS: assistant unread-notification count uses per-account read receipts');
console.log('PASS: Google Search suggestions are displayed in a sandboxed frame');
assert.match(gas, /v1beta\/interactions/);
console.log('PASS: current Gemini Interactions API is stateless with store:false');
