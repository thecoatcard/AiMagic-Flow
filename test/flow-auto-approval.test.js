'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoApprovalPolicy } = require('../flow-auto-approval');
const { createApprovals } = require('../flow-approvals');
function setup() {
  let account = 'owner-1', available = true, time = 1000;
  const auto = createAutoApprovalPolicy({ getAccount: () => account, isAvailable: () => available, now: () => time, ttlMs: 10000 });
  const events = [];
  const approvals = createApprovals({ getAccount: () => account, canAutoApprove: auto.shouldApprove, send: event => events.push(event), now: () => time, setTimer: () => ({unref(){}}), clearTimer(){} });
  const read = { chatId: 'c', callId: '1', account, kind:'composio', operation:'GMAIL_FETCH_EMAILS', details:{risk:'read'}, canTrust:false, verifiedRead:true, verifiedSchema:true, version:'v1', exactArgs:{query:'hello'} };
  const write = { ...read, callId:'2', operation:'GMAIL_SEND_EMAIL', canTrust:false, details:{risk:'write'}, exactArgs:{subject:'fixture'} };
  return {auto, approvals, events, read, write, setAccount:v=>account=v, setAvailable:v=>available=v, advance:n=>time+=n};
}
test('defaults off; explicit session consent enables verified read and write only', async () => {
  const t=setup();
  assert.equal(t.auto.status().enabled,false);
  const pending=t.approvals.request(t.read);
  assert.equal(t.events.at(-1).type,'request');
  t.approvals.resolveFromUser(t.events.at(-1).id,'approved');
  await pending;
  assert.equal(t.auto.enable('wrong-account').enabled,false);
  assert.equal(t.auto.enable('owner-1').enabled,true);
  for (const req of [t.read,t.write]) {
    const result=await t.approvals.request(req);
    assert.equal(result.decision,'approved');
    assert.equal(result.automatic,true);
    assert.equal(t.events.at(-1).type,'auto-approved');
    assert.equal(t.approvals.listPending().length,0);
    assert.equal(t.events.at(-1).details,undefined);
  }
});
test('rejects unknown, destructive, financial, credential and browser/desktop control operations', () => {
  const t=setup();t.auto.enable('owner-1');
  for (const req of [
    {...t.write, operation:'GMAIL_DELETE_EMAIL'}, {...t.write, operation:'STRIPE_CREATE_PAYMENT'},
    {...t.write, operation:'GITHUB_GRANT_ACCESS'}, {...t.write, kind:'control'}, {...t.write, details:{risk:'unknown'}},
    {...t.write, exactArgs:{nested:{password:'example'}}}, {...t.write, version:undefined},
    {...t.read, verifiedRead:false}, {...t.write, verifiedSchema:false}, {...t.write, account:'owner-2'},
  ]) assert.equal(t.auto.shouldApprove(req),false);
});
test('expiry, sign-out/account switch and feature disable revoke consent', () => {
  const t=setup(); t.auto.enable('owner-1');t.advance(10000);
  assert.equal(t.auto.status().enabled,false);
  t.auto.enable('owner-1');t.setAccount('owner-2');assert.equal(t.auto.status().enabled,false);
  t.setAccount('owner-1');assert.equal(t.auto.status().enabled,false);
  t.auto.enable('owner-1');t.setAvailable(false);assert.equal(t.auto.status().enabled,false);
});
test('previously declined action or existing manual card is not silently auto-approved', async () => {
  const t=setup();const first=t.approvals.request(t.write);
  t.approvals.resolveFromUser(t.events.at(-1).id,'declined');await first;
  t.auto.enable('owner-1');
  const second=t.approvals.request({...t.write,callId:'new'});
  assert.equal(t.events.at(-1).type,'request');
  t.approvals.resolveFromUser(t.events.at(-1).id,'declined');await second;
});
test('abort or stale account cancels before automatic approval', async () => {
  const t=setup();t.auto.enable('owner-1');
  const abort=new AbortController();abort.abort();
  assert.equal((await t.approvals.request({...t.write,signal:abort.signal})).decision,'cancelled');
  t.setAccount('other');assert.equal((await t.approvals.request(t.write)).decision,'cancelled');
  assert.equal(t.events.length,0);
});

test('main-window auto setting requires native confirmation and binds account generation', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require.resolve('../main'), 'utf8');
  const handler = source.slice(source.indexOf("ipcMain.handle('approval:auto-set'"), source.indexOf("ipcMain.handle('approval:pending'"));
  assert.match(handler, /if \(!fromMainWindow\(e\)\)/);
  assert.match(handler, /dialog\.showMessageBox/);
  assert.match(handler, /defaultId: 0, cancelId: 0/);
  assert.match(handler, /answer\.response === 1/);
  assert.match(handler, /sessionGuard\.isCurrent\(authGeneration\)/);
  assert.match(handler, /autoConsentGeneration === consentGeneration/);
  assert.match(handler, /approvalAccount\(\) === boundAccount/);
});
test('the UI never enables auto-approval on load and shows a visible way to stop it', async () => {
  const vm=require('node:vm'),fs=require('node:fs');
  const nodes=new Map();
  function node() { return { attributes:{}, handlers:{}, hidden:true, disabled:false, textContent:'', setAttribute(k,v){this.attributes[k]=v}, addEventListener(k,v){this.handlers[k]=v} }; }
  const ids=['auto-approval-toggle','auto-approval-status','auto-approval-banner','auto-approval-stop','apps-chat-toggle'];
  for(const id of ids) nodes.set(id,node());
  let value={available:true,enabled:false,expiresAt:null}; const calls=[];
  const api={autoApprovalStatus:async()=>({ok:true,...value}),autoApprovalSet:async(enabled)=>{calls.push(enabled);value={available:true,enabled,expiresAt:enabled?Date.now()+60000:null};return {ok:true,...value}},onAutoApprovalStatus:()=>{},onSessionChanged:()=>{}};
  const window={api,addEventListener:()=>{}};
  const document={getElementById:id=>nodes.get(id),querySelectorAll:()=>[]};
  const source=fs.readFileSync(require.resolve('../flow-auto-approval-ui'),'utf8');
  vm.runInNewContext(source,{window,document,Date,Math,setInterval:()=>0,setTimeout:()=>0});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  await flush();assert.deepEqual(calls,[]);assert.equal(nodes.get('auto-approval-banner').hidden,true);
  nodes.get('auto-approval-toggle').handlers.click();await flush();
  assert.deepEqual(calls,[true]);assert.equal(nodes.get('auto-approval-banner').hidden,false);
  nodes.get('auto-approval-stop').handlers.click();await flush();
  assert.deepEqual(calls,[true,false]);assert.equal(nodes.get('auto-approval-banner').hidden,true);
});
