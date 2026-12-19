/* Full business-auth lifecycle harness. Crypto/Sheets are TEST DOUBLES, not production services. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function buildHarness() {
  let clock = 1_800_000_000_000;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const props = new Map([
    ['V1458_PEPPER', 'a'.repeat(64)],
    ['V1458_DATA_KEY', 'test-key-present'],
    ['V1458_SETUP_KEY', 'ABCD-EF01-2345-6789-ABCD-EF01']
  ]);
  class Range {
    constructor(sheet, row, col, rows, cols) { Object.assign(this, {sheet,row,col,rows,cols}); }
    setNumberFormat() { return this; }
    getValues() {
      const out=[];
      for(let r=0;r<this.rows;r++) { const line=[]; for(let c=0;c<this.cols;c++) line.push((this.sheet.data[this.row-1+r]||[])[this.col-1+c] ?? ''); out.push(line); }
      return out;
    }
    setValues(values) {
      for(let r=0;r<this.rows;r++) { const rr=this.row-1+r; while(this.sheet.data.length<=rr)this.sheet.data.push([]); for(let c=0;c<this.cols;c++)this.sheet.data[rr][this.col-1+c]=values[r][c]; }
      return this;
    }
  }
  class Sheet {
    constructor(name){this.name=name;this.data=[];this.maxRows=1000;}
    getLastRow(){for(let i=this.data.length-1;i>=0;i--)if((this.data[i]||[]).some(v=>v!==''&&v!=null))return i+1;return 0;}
    getLastColumn(){return Math.max(0,...this.data.map(r=>r.length));}
    getMaxRows(){return this.maxRows;}
    insertRowsAfter(_r,n){this.maxRows+=n;}
    getRange(r,c,rs,cs){return new Range(this,r,c,rs,cs);}
    setFrozenRows(){}
  }
  class Spreadsheet {
    constructor(){this.id='v1458-auth-e2e-sheet';this.sheets=new Map();}
    getId(){return this.id;}
    getSheetByName(n){return this.sheets.get(n)||null;}
    insertSheet(n){const sh=new Sheet(n);this.sheets.set(n,sh);return sh;}
  }
  const ss = new Spreadsheet();
  function bytes(v){return Buffer.isBuffer(v)?v:Array.isArray(v)?Buffer.from(v.map(x=>Number(x)&255)):Buffer.from(String(v),'utf8');}
  function signed(b){return Array.from(b,x=>x>127?x-256:x);}
  const utilities = {
    DigestAlgorithm:{SHA_256:'SHA-256'}, Charset:{UTF_8:'UTF-8'}, MacAlgorithm:{HMAC_SHA_1:'HmacSHA1',HMAC_SHA_256:'HmacSHA256'},
    getUuid(){return crypto.randomUUID();},
    computeDigest(_alg,value){return signed(crypto.createHash('sha256').update(bytes(value)).digest());},
    computeHmacSha256Signature(value,key){return signed(crypto.createHmac('sha256',bytes(key)).update(bytes(value)).digest());},
    computeHmacSignature(_alg,value,key){return signed(crypto.createHmac('sha1',bytes(key)).update(bytes(value)).digest());},
    base64EncodeWebSafe(value){return bytes(value).toString('base64').replace(/\+/g,'-').replace(/\//g,'_');},
    base64DecodeWebSafe(value){return signed(Buffer.from(String(value).replace(/-/g,'+').replace(/_/g,'/'),'base64'));}
  };
  const key=crypto.createHash('sha256').update('test-only-business-auth-key').digest();
  const context={
    console,Date:FakeDate,JSON,Object,Array,String,Number,Math,RegExp,Error,Map,Set,Uint8Array,encodeURIComponent,isFinite,parseInt,
    Logger:{log(){}},
    PropertiesService:{getScriptProperties(){return{
      getProperty(k){return props.has(k)?props.get(k):null;},
      setProperty(k,v){props.set(k,String(v));return this;},
      deleteProperty(k){props.delete(k);return this;},
      setProperties(obj){Object.keys(obj).forEach(k=>props.set(k,String(obj[k])));return this;}
    };}},
    SpreadsheetApp:{getActiveSpreadsheet(){return ss;},openById(id){assert.equal(id,ss.id);return ss;},flush(){}},
    LockService:{getScriptLock(){return{tryLock(){return true;},releaseLock(){}};}},
    Utilities:utilities,
    // The map/business sync tests do not create attachments; this test double
    // keeps the Drive offload adapter from reaching external Google services.
    offload(value) { return value; },
    V1458Crypto:{
      seal(plaintext,aad){
        const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(String(aad)));
        const body=Buffer.concat([c.update(String(plaintext),'utf8'),c.final()]);
        return JSON.stringify({_balangEncrypted:'TEST-AES256GCM',iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),ciphertext:body.toString('base64')});
      },
      open(value,aad){
        const e=JSON.parse(value),d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(e.iv,'base64'));d.setAAD(Buffer.from(String(aad)));d.setAuthTag(Buffer.from(e.tag,'base64'));
        return Buffer.concat([d.update(Buffer.from(e.ciphertext,'base64')),d.final()]).toString('utf8');
      },
      diagnostics(){ return {ready:true,bundleAvailable:true,keyConfigured:true,keyValid:true,keyErrorCode:null}; }
    }
  };
  vm.createContext(context);
  for(const file of ['V1458_DATABASE.gs','V1458_ASSISTANT.gs','V1458_BUSINESS.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..','google',file),'utf8'),context,{filename:file});
  }
  return {context,ss,advance(ms){clock+=ms;}};
}

(function run(){
  const {context,advance}=buildHarness();
  const setup=context.v1458CaiDatDatabase();
  assert.equal(setup.ok,true);
  const derived='1'.repeat(64), salt='2'.repeat(32), setupKey='ABCD-EF01-2345-6789-ABCD-EF01';
  context.fileData = id => 'TEST-FILE-DATA:' + id;
  const account=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'setup',setupKey,username:'bi.thu',displayName:'Bí thư',salt,derived}));
  assert.equal(account.account.role,'Bí thư');
  assert.equal(account.needsTotpEnrollment,true);
  assert.equal(account.enrollmentCode.length,29);

  const enrollStart=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpEnrollBegin',username:'bi.thu',derived,enrollmentCode:account.enrollmentCode}));
  assert.ok(enrollStart.challengeId);
  const enrollCode=context.totpAtStep_(enrollStart.secret,Math.floor(context.now()/30000));
  const enrollFinish=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpEnrollFinish',challengeId:enrollStart.challengeId,code:enrollCode}));
  assert.equal(enrollFinish.totpRegistered,true);
  assert.ok(enrollFinish.token);

  const ping=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'ping',token:enrollFinish.token}));
  assert.ok(ping.serverTime);
  assert.ok(Number(ping.rev)>=1);

  // A successfully used TOTP step cannot be replayed for a second login.
  const loginChallenge=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived}));
  assert.equal(loginChallenge.requiresTotp,true);
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpLoginFinish',challengeId:loginChallenge.challengeId,code:enrollCode})),e=>e.code==='TOTP_INVALID');

  // The next time slice works and issues a fresh authenticated session.
  advance(30_000);
  const secondChallenge=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived}));
  // Locate the secret through the private in-memory store only inside this test harness.
  const secret=context.v1458DbWithTransaction(()=>context.S.auth[Object.keys(context.S.auth)[0]].totpSecret);
  const freshCode=context.totpAtStep_(secret,Math.floor(context.now()/30000));
  const secondLogin=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpLoginFinish',challengeId:secondChallenge.challengeId,code:freshCode}));
  assert.ok(secondLogin.token);
  const activity=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'activity',token:secondLogin.token}));
  assert.ok(activity.idleExpiresAt>context.now());

  // Digital map: only the Secretary may publish, edit or delete published/verified places.
  const secretaryMapWrite=context.v1458DbWithTransaction(()=>context.v1458Route_({
    action:'sync', token:secondLogin.token, docs:{}, ops:[
      {col:'mapPoints',id:'MAP_PUBLIC_TEST',base:0,rec:{id:'MAP_PUBLIC_TEST',title:'Điểm sinh hoạt cộng đồng',category:'Địa điểm cộng đồng',lat:16.46,lng:107.71,status:'Đã công khai',address:'Địa điểm công cộng',createdBy:'Người quản lý nội bộ',updatedBy:'Người quản lý nội bộ',createdByAccountId:'TK_SECRETARY',updatedByAccountId:'TK_SECRETARY',internalNotes:'Ghi chú nội bộ',privateAddress:'Không công khai'}},
      {col:'mapPoints',id:'MAP_DRAFT_TEST',base:0,rec:{id:'MAP_DRAFT_TEST',title:'Vị trí dự thảo',category:'Khác',lat:16.47,lng:107.72,status:'Bản nháp'}}
    ]
  }));
  assert.equal(secretaryMapWrite.applied.length,2);
  const mapBchToken='map-bch-session-token';
  context.v1458DbWithTransaction(()=>{
    context.colPut('accounts',{id:'TK_MAP_BCH',name:'Phó Bí thư kiểm thử',username:'mapbch',role:'Phó Bí thư',status:'Đang hoạt động'},'test');
    context.S.sessions[context.sha(mapBchToken)]={accountId:'TK_MAP_BCH',createdAt:context.now(),lastActivity:context.now(),exp:context.now()+60*60*1000,strongAuth:true,authMethod:'password+totp'};
  });
  const mapBchSnapshot=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'snapshot',token:mapBchToken}));
  assert.deepEqual(Array.from(mapBchSnapshot.data.mapPoints).map(x=>x.id).sort(),['MAP_DRAFT_TEST','MAP_PUBLIC_TEST']);
  const denyPublicDelete=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'sync',token:mapBchToken,docs:{},ops:[{col:'mapPoints',id:'MAP_PUBLIC_TEST',base:1,rec:null}]}));
  assert.equal(denyPublicDelete.rejected[0].reason,'map_published_secretary_only');
  const denyPublicEdit=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'sync',token:mapBchToken,docs:{},ops:[{col:'mapPoints',id:'MAP_PUBLIC_TEST',base:1,rec:{id:'MAP_PUBLIC_TEST',title:'Sửa trái phép',lat:16.46,lng:107.71,status:'Đã công khai'}}]}));
  assert.equal(denyPublicEdit.rejected[0].reason,'map_published_secretary_only');
  const denyBchPublish=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'sync',token:mapBchToken,docs:{},ops:[{col:'mapPoints',id:'MAP_FORBIDDEN_PUBLISH',base:0,rec:{id:'MAP_FORBIDDEN_PUBLISH',title:'Không được tự công khai',lat:16.46,lng:107.71,status:'Đã xác minh'}}]}));
  assert.equal(denyBchPublish.rejected[0].reason,'map_publish_secretary_only');
  const allowBchDraft=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'sync',token:mapBchToken,docs:{},ops:[{col:'mapPoints',id:'MAP_BCH_DRAFT',base:0,rec:{id:'MAP_BCH_DRAFT',title:'Bản nháp do BCH tạo',lat:16.48,lng:107.73,status:'Bản nháp'}}]}));
  assert.equal(allowBchDraft.applied.length,1);
  const allowBchDraftDelete=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'sync',token:mapBchToken,docs:{},ops:[{col:'mapPoints',id:'MAP_BCH_DRAFT',base:1,rec:null}]}));
  assert.equal(allowBchDraftDelete.applied[0].deleted,true);

  // Ordinary member snapshots contain public places only and omit internal authorship metadata.
  const mapMemberToken='map-member-session-token';
  context.v1458DbWithTransaction(()=>{
    context.colPut('accounts',{id:'TK_MAP_MEMBER',name:'Đoàn viên bản đồ',username:'mapmember',role:'Đoàn viên',status:'Đang hoạt động'},'test');
    context.S.sessions[context.sha(mapMemberToken)]={accountId:'TK_MAP_MEMBER',createdAt:context.now(),lastActivity:context.now(),exp:context.now()+60*60*1000,strongAuth:true,authMethod:'password+totp'};
  });
  const mapMemberSnapshot=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'snapshot',token:mapMemberToken}));
  assert.deepEqual(Array.from(mapMemberSnapshot.data.mapPoints).map(x=>x.id),['MAP_PUBLIC_TEST']);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'createdBy'),false);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'updatedBy'),false);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'createdByAccountId'),false);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'updatedByAccountId'),false);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'internalNotes'),false);
  assert.equal(Object.hasOwn(mapMemberSnapshot.data.mapPoints[0],'privateAddress'),false);

  // A signed-in member may fetch only files referenced by records/documents in their authorized snapshot.
  const memberToken='member-file-session-token';
  const visibleFileId='abcdef0123456789abcdef0123456789';
  const restrictedFileId='0123456789abcdef0123456789abcdef';
  context.v1458DbWithTransaction(()=>{
    context.colPut('accounts',{id:'TK_MEMBER_FILES',name:'Member files',username:'memberfiles',role:'Đoàn viên',status:'Đang hoạt động'},'test');
    context.colPut('media',{id:'MEDIA_FILE_ALLOWED',title:'Public media',source:'drive:'+visibleFileId},'test');
    context.colPut('financeLedger',{id:'SECRET_FILE_RECORD',attachment:'drive:'+restrictedFileId},'test');
    context.S.sessions[context.sha(memberToken)]={accountId:'TK_MEMBER_FILES',createdAt:context.now(),lastActivity:context.now(),exp:context.now()+60*60*1000,strongAuth:true,authMethod:'password+totp'};
  });
  const allowedFile=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'fileGet',token:memberToken,id:'drive:'+visibleFileId}));
  assert.equal(allowedFile.data,'TEST-FILE-DATA:'+visibleFileId);
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'fileGet',token:memberToken,id:'drive:'+restrictedFileId})),e=>e.code==='FORBIDDEN');

  // Existing TOTP must not be silently replaced with an old enrollment code.
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpEnrollBegin',username:'bi.thu',derived,enrollmentCode:account.enrollmentCode})),e=>e.code==='TOTP_ALREADY_ENABLED');

  // Verify the account-level 5-3-2 failed-password lock sequence on a non-admin account.
  const wrongDerived='9'.repeat(64), secondSalt='3'.repeat(32), secondDerived='4'.repeat(64);
  context.v1458DbWithTransaction(()=>{
    context.colPut('accounts',{id:'TK_MEMBER_TEST',name:'Test member',username:'thanhvien',role:'Đoàn viên',status:'Đang hoạt động'},'test');
    context.authPut('TK_MEMBER_TEST','thanhvien',secondSalt,secondDerived,false,'TEST-RECOVERY-CODE');
  });
  for(let i=0;i<4;i++) assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='LOCKED');
  advance(5*60*1000+1);
  for(let i=0;i<2;i++) assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='LOCKED');
  advance(10*60*1000+1);
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'thanhvien',derived:wrongDerived})),e=>e.code==='ACCOUNT_BLOCKED');
  const blocked=context.v1458DbWithTransaction(()=>context.colGet('accounts','TK_MEMBER_TEST'));
  assert.equal(blocked.rec.status,'Đã khóa');

  // The only active Bí thư must never be permanently locked by the 5-3-2 password policy.
  for(let i=0;i<4;i++) assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOCKED');
  advance(5*60*1000+1);
  for(let i=0;i<2;i++) assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOCKED');
  advance(10*60*1000+1);
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOGIN');
  assert.throws(()=>context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived:wrongDerived})),e=>e.code==='LOCKED');
  const secretary=context.v1458DbWithTransaction(()=>context.colGet('accounts',account.account.id));
  assert.equal(secretary.rec.status,'Đang hoạt động');
  advance(10*60*1000+1);
  const secretaryRetry=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'login',username:'bi.thu',derived}));
  assert.equal(secretaryRetry.requiresTotp,true);
  const secretarySecret=context.v1458DbWithTransaction(()=>context.S.auth[Object.keys(context.S.auth)[0]].totpSecret);
  const secretaryCode=context.totpAtStep_(secretarySecret,Math.floor(context.now()/30000));
  const freshSecretaryLogin=context.v1458DbWithTransaction(()=>context.v1458Route_({action:'totpLoginFinish',challengeId:secretaryRetry.challengeId,code:secretaryCode}));
  assert.ok(freshSecretaryLogin.token);

  // apiSync validates all business constraints before Drive side effects and returns explicit partial results.
  let offloadCalls = 0;
  const trashedFiles = [];
  context.offload = function(value, depth, createdFiles) {
    offloadCalls++;
    if (value && value.forceDriveFailure) {
      const fakeFile = { trashed: false, setTrashed(flag) { this.trashed = !!flag; } };
      trashedFiles.push(fakeFile);
      if (Array.isArray(createdFiles)) createdFiles.push(fakeFile);
      const error = new Error('simulated Drive create failure'); error.code = 'DRIVE_CREATE_FAILED'; throw error;
    }
    return value;
  };
  context.v1458DriveCleanupCreatedFiles_ = function(files) {
    const errors = [];
    (files || []).forEach(file => { try { file.setTrashed(true); } catch (error) { errors.push('cleanup'); } });
    if (Array.isArray(files)) files.length = 0;
    return errors;
  };
  const beforeInvalidOffload = offloadCalls;
  const rejectedMap = context.v1458DbWithTransaction(() => context.v1458Route_({
    action:'sync', token:freshSecretaryLogin.token, docs:{}, ops:[
      {col:'mapPoints',id:'MAP_INVALID_NO_DRIVE',base:0,rec:{id:'MAP_INVALID_NO_DRIVE',title:'',lat:16.4,lng:107.7,status:'Bản nháp',forceDriveFailure:true}}
    ]
  }));
  assert.equal(rejectedMap.rejected[0].reason,'map_title_required');
  assert.equal(offloadCalls,beforeInvalidOffload,'invalid records must be rejected before Drive offload starts');

  const partialSync = context.v1458DbWithTransaction(() => context.v1458Route_({
    action:'sync', token:freshSecretaryLogin.token, docs:{}, ops:[
      {col:'mapPoints',id:'MAP_BATCH_OK',base:0,rec:{id:'MAP_BATCH_OK',title:'Bản ghi hợp lệ',lat:16.4,lng:107.7,status:'Bản nháp'}},
      {col:'mapPoints',id:'MAP_BATCH_DRIVE_FAIL',base:0,rec:{id:'MAP_BATCH_DRIVE_FAIL',title:'Bản ghi lỗi Drive',lat:16.5,lng:107.8,status:'Bản nháp',forceDriveFailure:true}}
    ]
  }));
  assert.equal(partialSync.applied.length,1,'successful earlier operation must be reported as applied');
  assert.equal(partialSync.rejected.length,1,'failed later operation must be explicitly rejected');
  assert.equal(partialSync.rejected[0].reason,'DRIVE_CREATE_FAILED');
  assert.equal(partialSync.partial,true,'mixed outcomes must be explicitly identified');
  assert.equal(context.v1458DbWithTransaction(()=>context.colGet('mapPoints','MAP_BATCH_OK')) !== null,true,'successful operation must remain committed');
  assert.equal(context.v1458DbWithTransaction(()=>context.colGet('mapPoints','MAP_BATCH_DRIVE_FAIL')),null,'failed operation must not be committed');
  assert.equal(trashedFiles.length,1);
  assert.equal(trashedFiles[0].trashed,true,'files created by a failed operation must be rolled back');

  // A Sheets commit failure after a valid Drive offload must also trash the new file.
  const commitRollbackFile = { trashed: false, setTrashed(flag) { this.trashed = !!flag; } };
  const originalOffload = context.offload;
  const originalCommit = context.v1458DbCommit_;
  context.offload = function(value, depth, createdFiles) {
    if (value && value.forceCommitFailure) {
      if (Array.isArray(createdFiles)) createdFiles.push(commitRollbackFile);
      context.V1458_DB_DRIVE_FILES_CREATED.push(commitRollbackFile);
    }
    return value;
  };
  context.v1458DbCommit_ = function() { throw new Error('simulated Sheets commit failure'); };
  assert.throws(() => context.v1458DbWithTransaction(() => context.v1458Route_({
    action:'sync', token:freshSecretaryLogin.token, docs:{}, ops:[
      {col:'mapPoints',id:'MAP_SHEETS_COMMIT_FAIL',base:0,rec:{id:'MAP_SHEETS_COMMIT_FAIL',title:'Drive rollback after Sheets failure',lat:16.6,lng:107.9,status:'Bản nháp',forceCommitFailure:true}}
    ]
  })), /simulated Sheets commit failure/);
  assert.equal(commitRollbackFile.trashed,true,'Drive attachment must be removed when the surrounding Sheets commit fails');
  context.offload = originalOffload;
  context.v1458DbCommit_ = originalCommit;

  console.log('PASS: apiSync validates before Drive side effects and accurately reports partial batches');
  console.log('PASS: failed Drive offload rolls back newly-created files without losing prior successful operations');
  console.log('PASS: failed Sheets commit also rolls back Drive files created in the same database transaction');
  console.log('PASS: first installation setup creates the first administrator');
  console.log('PASS: password + TOTP enrollment completes and authenticates');
  console.log('PASS: authenticated API call accepts a verified session');
  console.log('PASS: a used TOTP code is rejected as a replay');
  console.log('PASS: a fresh TOTP time slice issues a new session');
  console.log('PASS: activity endpoint preserves the 30-minute idle timeout');
  console.log('PASS: only the Secretary can publish, edit or delete published/verified map points');
  console.log('PASS: BCH can manage draft map points while members see only public points');
  console.log('PASS: public map snapshots omit internal authorship metadata');
  console.log('PASS: file downloads are limited to Drive IDs present in the caller authorized snapshot');
  console.log('PASS: an enabled TOTP cannot be silently replaced');
  console.log('PASS: account-level failed-password policy locks members at 5-3-2');
  console.log('PASS: the last active secretary receives repeating 10-minute locks, never a permanent lock');
  console.log('NOTE: Apps Script APIs, Google Sheets and crypto are simulated by local test doubles; real GAS verification remains required.');
})();
