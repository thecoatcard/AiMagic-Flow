'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createQuickAsk } = require('../quick-ask');
const { createApprovals } = require('../flow-approvals');
const { createComposioTools, createWriteAttemptFence, runToolLoop } = require('../flow-composio-tools');
const pause = () => new Promise(resolve => setImmediate(resolve));
const READ = 'GMAIL_FETCH_EMAILS';
const {reviewedFixture,ACCOUNT,SEND:WRITE,ARGS,PROMPT,SCHEMA}=require('./support/reviewed-action-fixture.cjs');
const WRITE_PROMPT='Check my Gmail and then '+PROMPT;

function fixture({ auto = false, autoReview=true, providerResult = { successful: true, data: { ok: true } } } = {}) {
  let account = ACCOUNT, generation = 1, gate = true, shows = 0, runs = 0;
  const emitted = [], executes = []; let quick;
  const approvals = createApprovals({
    getAccount: () => account,
    send: event => quick.approval(event),
    canAutoApprove: p => auto && require('../flow-auto-approval').preApprovalKind(p)==='verified_read',
  });
  const review=reviewedFixture({getAccount:()=>account,executes,autoReview});const fence=new Map();
  const tools = createComposioTools({
    reviewClient:review.client,writeFence:createWriteAttemptFence({store:{get:k=>fence.get(k)??null,put:(k,v)=>fence.set(k,structuredClone(v)),remove:k=>fence.delete(k)}}),
    apps: { isDisabled: () => false }, getAccount: () => account, isAppsAvailable:()=>gate,
    getAccountLabel: () => 'test@example.invalid',
    requestApproval: req => approvals.request(req),
    onActionFinished: event => quick.approval(event),
    request: async (path, opts) => {
      if (path.startsWith('/v1/composio/search')) return {
        results: [{ primaryToolSlugs: [READ, WRITE] }],
        toolSchemas: {
          [READ]: { inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
          [WRITE]: { inputSchema: SCHEMA },
        },
      };
      if(path.startsWith('/v1/composio/toolkit-status')) return {toolkit:new URL('https://example.invalid'+path).searchParams.get('toolkit'),connectionState:'connected'};
      if (path.startsWith('/v1/composio/tool-meta')) {
        const tool = new URL('https://example.invalid' + path).searchParams.get('tool');
        const schema = tool === READ ? { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
          : SCHEMA;
        return { tool, version: 'v1', readOnly: tool === READ, versionPinning: true, schemaStatus:'available', inputSchema: schema };
      }
      if (path === '/v1/composio/execute') { assert.equal(opts.body.tool,READ,'legacy broker is read-only');executes.push(opts.body); return providerResult; }
      throw Error('Unexpected route');
    },
  });
  quick = createQuickAsk({
    available: () => gate && !!account, getGeneration: () => generation,
    getPending: () => approvals.listPending(), publish: e => emitted.push(e),
    showReview: () => shows++,
    runChat: async (request, context) => {
      runs++; assert.match(context.id, /^quick-ask-/);
      const write = /send a new email/i.test(request.prompt);
      const initialGeneration=generation;let round = 0;
      const response = await runToolLoop({
        prompt: request.prompt,userRequest:request.prompt,isUserRequestCurrent:()=>generation===initialGeneration&&!context.controller.signal.aborted, chatId: context.id, signal: context.controller.signal,
        onActivity: message => context.emit('chat:activity', { message }),
        streamTurn: () => (async function* () {
          if (round === 0) yield { toolCall: { id: 'search', name: 'composio_search', args: { query: write?'Gmail latest messages and send email':'Gmail latest messages' } } };
          else if (round === 1) yield { toolCall: { id: 'read', name: 'composio_propose_action', args: { tool: READ, arguments: { query: /WANotifier/i.test(request.prompt)?'WANotifier':'is:unread' } } } };
          else if (round === 2 && write) yield { toolCall: { id: 'reply', name: 'composio_propose_action', args: { tool: WRITE, arguments: ARGS } } };
          else yield { text: write ? 'Email sent.' : 'One test message.' };
          round++;
        })(),
        handle: (call, ctx) => tools.handle(call, ctx),
      });
      context.emit('chat:done', response.aborted ? null : response.text);
    },
  });
  const cards = () => approvals.listPending().filter(x => quick.owns(x.chatId));
  const waitCard = async operation => {
    for (let i=0; i<100; i++) {
      const card = cards().find(x=>x.operation === operation);
      if (card) return card;
      await pause();
    }
    assert.fail('No pending card for ' + operation);
  };
  return { review,quick, approvals, executes, emitted, waitCard, cards, get shows(){return shows}, get runs(){return runs},
    switchAccount() { account = 'owner-2'; generation++; quick.cancelAll(); },
    gateOff() { gate = false; quick.cancelAll(); },
  };
}

test('Quick Ask checks Gmail and sends only the independently approved email, while ordinary chat remains independent', async () => {
  const t=fixture({autoReview:false});
  const ordinaryAbort=new AbortController();
  const ordinary=t.approvals.request({chatId:'ordinary-chat', callId:'ordinary', kind:'composio', operation:READ, account:ACCOUNT, exactArgs:{query:'drafts'}, signal:ordinaryAbort.signal});
  const promise=t.quick.run(WRITE_PROMPT);
  const read=await t.waitCard(READ);
  assert.equal(t.executes.length,0);
  assert.equal(t.shows,1);
  assert.equal(t.quick.getState().pending.length,1);
  assert.equal(t.approvals.resolveFromUser(read.id,'approved',{chatId:'ordinary-chat'}),false);
  assert.equal(t.approvals.resolveFromUser(read.id,'approved',{chatId:read.chatId}),true);
  const write=await t.waitCard(WRITE);
  assert.equal(t.executes.length,1);
  assert.equal(write.chatId,read.chatId);
  assert.ok(write.details.fields.some(f=>f.value.includes(ARGS.body)));
  assert.equal(t.approvals.resolveFromUser(write.id,'approved',{chatId:write.chatId}),true);
  for(let i=0;i<10&&!t.review.opened.length;i++)await pause();
  assert.equal(t.review.opened.length,1);assert.equal(t.executes.length,1,'local click cannot submit the send');
  t.review.independentApprove();
  assert.equal(await promise,'Email sent.');
  assert.equal(t.executes.length,2);
  assert.deepEqual(t.executes[1].arguments,ARGS);
  assert.equal(t.approvals.resolveFromUser(write.id,'approved',{chatId:write.chatId}),false);
  assert.equal(t.quick.getState(),null);
  assert.equal(t.emitted.filter(e=>e.type==='approval').every(e=>e.id===read.chatId),true);
  assert.equal(t.approvals.listPending().length,1);
  ordinaryAbort.abort(); await ordinary;
});

test('Quick Ask rejects declined secure sends and does not repeat them even with read auto-approval', async () => {
  const t=fixture({auto:true});
  const promise=t.quick.run(WRITE_PROMPT);
  const read=await t.waitCard(READ);
  assert.equal(t.shows,1,'mixed read and send request needs scoped review');
  assert.equal(t.approvals.resolveFromUser(read.id,'approved',{chatId:read.chatId}),true);
  const write=await t.waitCard(WRITE);
  assert.equal(t.executes.length,1);
  assert.equal(t.shows,2,'routine consent never auto-approves a secure send');
  t.approvals.resolveFromUser(write.id,'declined',{chatId:write.chatId});
  assert.match(await promise,/not run/);
  assert.equal(t.executes.length,1);assert.equal(t.review.prepares.length,0);
});
test('Quick Ask cancellation, gate-off, and account switch close only scoped old reviews', async () => {
  for (const action of ['stop','gate','account']) {
    const t=fixture();
    const ordinaryAbort=new AbortController();
    const ordinary=t.approvals.request({chatId:'ordinary',callId:'ordinary',kind:'composio',operation:READ,account:ACCOUNT,exactArgs:{},signal:ordinaryAbort.signal});
    const promise=t.quick.run('check Gmail');
    const card=await t.waitCard(READ);
    assert.equal(t.quick.cancel('wrong-id'),false);
    assert.match(await t.quick.run('another ask'),/Another Quick Ask/);
    if(action==='stop') assert.equal(t.quick.cancel(card.chatId),true);
    if(action==='gate') t.gateOff();
    if(action==='account') t.switchAccount();
    assert.equal(t.quick.getState(),null);
    assert.equal(t.approvals.resolveFromUser(card.id,'approved',{chatId:card.chatId}),false);
    const out=await promise;
    if(action==='account') assert.equal(out,null);
    else assert.match(out,/stopped/);
    assert.equal(t.executes.length,0);
    assert.equal(t.approvals.listPending().length,1);
    assert.ok(t.emitted.some(e=>e.type==='finished'&&e.id===card.chatId));
    ordinaryAbort.abort(); await ordinary;
  }
});
test('background verified read never foregrounds Flow and unavailable apps execute nothing', async () => {
  const t=fixture({auto:true});
  assert.equal(await t.quick.run('check Gmail'),'One test message.');
  assert.equal(t.shows,0);
  assert.equal(t.executes.length,1);
  t.gateOff();
  assert.match(await t.quick.run('check Gmail'),/unavailable/);
  assert.equal(t.runs,1);
});
test('Quick Ask ordinary WANotifier mail search preapproves without foregrounding review', async () => {
  const t=fixture({auto:true});
  assert.equal(await t.quick.run('Check mail from WANotifier.'),'One test message.');
  assert.equal(t.shows,0);assert.equal(t.executes.length,1);
  assert.deepEqual(t.executes[0].arguments,{query:'WANotifier'});
});
test('uncertain provider result is not reported as a success', async () => {
  const t=fixture({auto:true,providerResult:{data:{maybe:true}}});
  assert.match(await t.quick.run('check Gmail'),/could not be confirmed/);
  assert.equal(t.executes.length,1);
});
test('main and preload route only the trusted scoped review, with an independent cancellation controller', () => {
  const main=fs.readFileSync(require.resolve('../main'),'utf8');
  assert.match(main,/runQuickAsk: \(question, context\) => quickAsk\.run\(question, context\)/);
  assert.match(main,/runChat: \(request, context\) => startChat\(request, context\)/);
  assert.match(main,/if \(runEntry\) activeRuns\.set\(runKey, runEntry\)/);
  assert.match(main,/quick\?\.controller \|\| new AbortController\(\)/);
  assert.match(main,/const runEntry = !quick \?/);
  assert.match(main,/if \(quickAsk\?\.owns\(pending\?\.chatId\)\) return \{ ok: false \}/);
  assert.match(main,/createQuickAskWindow\(/);
});

test('connected Quick Ask preserves long available answers and reports a real cap',async()=>{
  let result='Synthetic findings. '.repeat(700)+'Final detail';
  const ask=createQuickAsk({available:()=>true,getGeneration:()=>1,runChat:async(_,ctx)=>ctx.emit('chat:done',result)});
  assert.equal(await ask.run('check test account'),result);
  result='x'.repeat(200000);
  const capped=await ask.run('check test account');
  assert.ok(capped.length<=128000);
  assert.match(capped,/Some content is not shown/);
});

test('Quick Ask sends only typed, argument-free tool labels to the ambient pill, not the expanded panel', async()=>{
  const labels=[], events=[];
  const ask=createQuickAsk({available:()=>true,getGeneration:()=>1,publish:e=>events.push(e),runChat:async(_,ctx)=>{
    ctx.emit('chat:activity',{message:'Preparing your request'});
    ctx.emit('chat:tool-activity',{id:'1',label:'Gmail action',phase:'start'});
    ctx.emit('chat:tool-activity',{id:'1',label:'Duplicate',phase:'start'});
    ctx.emit('chat:activity',{message:'Writing the response'});
    ctx.emit('chat:tool-activity',{id:'1',label:'Gmail action',phase:'finish',status:'done'});
    ctx.emit('chat:tool-activity',{id:'2',label:'Google Search',phase:'finish',status:'done'});
    ctx.emit('chat:metrics',{outputTokens:10,elapsedMs:100,tokensPerSecond:100});
    ctx.emit('chat:done','Answer');
  }});
  assert.equal(await ask.run('actual tool request',{onActivity:label=>labels.push(label)}),'Answer');
  assert.deepEqual(labels,['Working on Quick Ask','Gmail action','Working on Quick Ask','Google Search']);
  assert.deepEqual(events.map(e=>e.type),['state','finished']);
  assert.ok(events.every(e=>!JSON.stringify(e).includes('Gmail action')));
});

test('Quick Ask displays local skill receipt in ambient status without tool or approval fabrication',async()=>{
 const labels=[],events=[];const e={id:'skill-anthropic-pptx',kind:'skill',label:'Skill selected: PowerPoint',phase:'finish',status:'done'};
 const ask=createQuickAsk({available:()=>true,getGeneration:()=>1,publish:x=>events.push(x),runChat:async(_,ctx)=>{ctx.emit('chat:tool-activity',e);ctx.emit('chat:tool-activity',e);ctx.emit('chat:done','Answer');}});
 assert.equal(await ask.run('Make slides',{onActivity:l=>labels.push(l)}),'Answer');assert.deepEqual(labels,['Working on Quick Ask','Skill selected: PowerPoint']);assert.deepEqual(events.map(x=>x.type),['state','finished']);
});
test('Quick Ask communicates waiting for confirmed admission only, with no invented tool receipt',async()=>{
 const labels=[],events=[];
 const ask=createQuickAsk({available:()=>true,getGeneration:()=>1,publish:x=>events.push(x),runChat:async(_,ctx)=>{ctx.emit('chat:activity',{message:'Waiting for available AI capacity',admissionWait:true});ctx.emit('chat:activity',{message:null,admissionWait:true});ctx.emit('chat:done','Answer');}});
 assert.equal(await ask.run('Check an account',{onActivity:x=>labels.push(x)}),'Answer');assert.deepEqual(labels,['Working on Quick Ask','Waiting for available AI capacity','Working on Quick Ask']);assert.deepEqual(events.map(x=>x.type),['state','finished']);
});
