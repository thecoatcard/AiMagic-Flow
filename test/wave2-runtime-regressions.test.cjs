'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const {
  classifyFailure,
  createComposioTools,
  createReviewedDraftStore,
  createWriteAttemptFence,
  buildVerificationDescriptor,
} = require('../flow-composio-tools');
const { classifyRuntimeError } = require('../chat-error-policy');
const { createChatPerformance } = require('../chat-performance');
const { createContinuationLedger, selectContinuation } = require('../flow-chat-continuation');
const { scheduleIntent, scheduleText, validateScheduleHint } = require('../flow-schedule-intent');
const { createLiveVoice } = require('../flow-live-voice');
const { createFlowGates } = require('../flow-gates');
const { createApprovals } = require('../flow-approvals');
const {syntheticReviewedClient}=require('./reviewed-action-fixture.cjs');

const err = (status, code, extra = {}) => Object.assign(new Error(code || `HTTP ${status}`), { status, code, ...extra });
const memoryAdapter = () => {
  const map = new Map();
  return {
    map,
    get: (k) => map.get(k) ?? null,
    put: (k, v) => map.set(k, JSON.parse(JSON.stringify(v))),
    remove: (k) => map.delete(k),
  };
};

// -------------------- Bug B --------------------

test('Bug B: classifyFailure distinguishes every required failure category', () => {
  assert.deepEqual(classifyFailure(err(404, 'COMPOSIO_TOOL_NOT_FOUND')), { kind: 'tool_unavailable', ran: false });
  assert.deepEqual(classifyFailure(err(422, 'COMPOSIO_SCHEMA_UNSUPPORTED')), { kind: 'schema_unsupported', ran: false });
  assert.deepEqual(classifyFailure(err(422, 'COMPOSIO_TOOL_SCHEMA_INVALID')), { kind: 'schema_unsupported', ran: false });
  assert.deepEqual(classifyFailure(err(422, 'COMPOSIO_SCHEMA_TOO_LARGE')), { kind: 'schema_too_large', ran: false });
  assert.deepEqual(classifyFailure(err(422, 'COMPOSIO_SCHEMA_MISMATCH')), { kind: 'schema_mismatch', ran: false });
  assert.deepEqual(classifyFailure(err(401, 'UNAUTHORIZED')), { kind: 'auth_expired', ran: false });
  assert.deepEqual(classifyFailure(err(403, 'FORBIDDEN')), { kind: 'access_denied', ran: false });
  assert.deepEqual(classifyFailure(err(403, 'COMPOSIO_ACCOUNT_MISMATCH')), { kind: 'account_mismatch', ran: false });
  assert.deepEqual(classifyFailure(err(502, 'COMPOSIO_ERROR')), { kind: 'provider_api_error', ran: null });
  assert.deepEqual(classifyFailure(err(504, 'TIMEOUT')), { kind: 'timeout', ran: null });
  assert.deepEqual(classifyFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), { kind: 'timeout', ran: null });
  assert.deepEqual(classifyFailure(new TypeError('fetch failed')), { kind: 'uncertain', ran: null });
});

test('Bug B: readMeta preserves real failure kind/httpStatus instead of misreporting schema unavailable', async () => {
  const SEND = 'GMAIL_SEND_EMAIL';
  const cases = [
    [err(429, 'COMPOSIO_LIMIT'), 'quota', 429, /usage limit/i],
    [err(502, 'COMPOSIO_ERROR'), 'provider_api_error', 502, /upstream error/i],
    [err(503, 'COMPOSIO_SESSION_PENDING'), 'session_pending', 503, /being prepared/i],
    [err(504, 'TIMEOUT'), 'timeout', 504, /timed out/i],
    [err(404, 'COMPOSIO_TOOL_NOT_FOUND'), 'tool_unavailable', 404, /not available/i],
    [err(401, 'UNAUTHORIZED'), 'auth_expired', 401, /session expired/i],
    [err(403, 'FORBIDDEN'), 'access_denied', 403, /denied|revoked/i],
  ];
  for (const [metaErr, expectedReason, expectedStatus, pattern] of cases) {
    const cards = [];
    const tools = createComposioTools({
      apps: { isDisabled: () => false },
      getAccount: () => 'acct-1',
      requestApproval: async (req) => { cards.push(req); return { decision: 'declined' }; },
      request: async (path) => {
        if (path.startsWith('/v1/composio/search')) {
          return { results: [{ primaryToolSlugs: [SEND] }], toolSchemas: {} };
        }
        if (path.startsWith('/v1/composio/tool-meta')) throw metaErr;
        throw new Error('Unexpected path: ' + path);
      },
    });
    const searched = await tools.handle({ name: 'composio_search', args: { query: 'Gmail send email' } }, { chatId: 'c1', userRequest: 'Send an email' });
    if (expectedStatus === 401 || expectedStatus === 403) {
      assert.equal(searched.status, 'error', `search status for ${expectedStatus}`);
      assert.equal(searched.reason, expectedReason, `search reason for ${expectedStatus}`);
      assert.match(searched.message, pattern);
      continue;
    }
    assert.equal(searched.status, 'ok');
    assert.equal(searched.tools[0].errorKind, expectedReason, `search errorKind for ${expectedStatus}`);
    assert.equal(searched.tools[0].httpStatus, expectedStatus, `search httpStatus for ${expectedStatus}`);
    assert.doesNotMatch(searched.message || '', /exact provider schema was not available/i);
    const out = await tools.handle({ name: 'composio_propose_action', args: { tool: SEND, arguments: { recipient_email: 'a@example.test', subject: 'Hi', body: 'Hello' } } }, { chatId: 'c1', userRequest: 'Send an email' });
    assert.equal(out.status, 'error', `status for ${expectedStatus}`);
    assert.equal(out.reason, expectedReason, `reason for ${expectedStatus}`);
    assert.match(out.message, pattern);
    assert.doesNotMatch(out.message, /exact Gmail draft\/send schema is unavailable/i);
    assert.equal(cards.length, 0);
  }
});

test('Bug B: immutable reviewed-draft binding blocks silent drift and keeps manual review mandatory', async () => {
  const DRAFT = 'GMAIL_CREATE_EMAIL_DRAFT';
  const SEND = 'GMAIL_SEND_EMAIL';
  const schema = {
    type: 'object',
    properties: { recipient_email: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
    required: ['recipient_email', 'subject', 'body'],
  };
  let t = 1000;
  const draftAdapter = memoryAdapter();
  const draftStore = createReviewedDraftStore({ store: draftAdapter, ttlMs: 15 * 60_000, now: () => t });
  const cards = [];
  const executes = [];
  const tools = createComposioTools({
    apps: { isDisabled: () => false },
    getAccount: () => 'acct-a',
    draftStore,
    reviewClient:syntheticReviewedClient({execute:async input=>{executes.push({tool:input.tool,arguments:input.args});return {resultType:'completed',successful:true};}}),
    now: () => t,
    requestApproval: async (req) => { cards.push(req); return { decision: 'approved' }; },
    request: async (path, opts) => {
      if (path.startsWith('/v1/composio/search')) {
        return { results: [{ primaryToolSlugs: [DRAFT, SEND] }], toolSchemas: { [DRAFT]: { inputSchema: schema }, [SEND]: { inputSchema: schema } } };
      }
      if (path.startsWith('/v1/composio/tool-meta')) {
        const slug = new URL('http://x' + path).searchParams.get('tool');
        return { tool: slug, version: 'v1', readOnly: false, schemaStatus: 'available', inputSchema: schema };
      }
      if(path==='/v1/composio/execute')throw Error('Legacy write path forbidden');
      throw new Error('Unexpected: ' + path);
    },
  });

  await tools.handle({ name: 'composio_search', args: { query: 'Gmail draft and send email' } }, { chatId: 'chat-1', conversationId: 'conv-1', userRequest: 'Draft an email' });
  const draftArgs = { recipient_email: 'alice@example.test', subject: 'Hello', body: 'Exact reviewed body' };
  const created = await tools.handle({ id: 'd1', name: 'composio_propose_action', args: { tool: DRAFT, arguments: draftArgs } }, { chatId: 'chat-1', conversationId: 'conv-1', userRequest: 'Draft an email' });
  assert.equal(created.status, 'done');
  assert.equal(draftStore.get('acct-a','conv-1'),null);assert.match(created.message,/cannot safely continue/i);
  draftStore.save({account:'acct-a',conversationId:'conv-1',args:draftArgs,draftId:'draft-123',schemaVersion:'v1'}); // historical independently verified fixture
  const saved = draftStore.get('acct-a', 'conv-1');
  assert.equal(saved.draftId, 'draft-123');
  assert.equal(saved.to, 'alice@example.test');
  assert.equal(saved.account, 'acct-a');
  assert.equal(draftStore.get('acct-b', 'conv-1'), null);

  // Silent drift on recipient/body is blocked before approval card or execution.
  const drifted = await tools.handle(
    { id: 's-bad', name: 'composio_propose_action', args: { tool: SEND, arguments: { recipient_email: 'eve@example.test', subject: 'Hello', body: 'Modified body' } } },
    { chatId: 'chat-2', conversationId: 'conv-1', userRequest: 'Fine send it' }
  );
  assert.equal(drifted.status, 'not_run');
  assert.equal(drifted.reason, 'draft_mismatch');
  assert.deepEqual(drifted.mismatchedFields.sort(), ['bodyHash', 'to']);
  assert.doesNotMatch(JSON.stringify(drifted), /Modified body|Exact reviewed body/);
  assert.equal(executes.length, 1);

  // Exact match proceeds, still requires manual approval (forceManual: true, canTrust: false).
  const okSend = await tools.handle(
    { id: 's-ok', name: 'composio_propose_action', args: { tool: SEND, arguments: draftArgs } },
    { chatId: 'chat-2', conversationId: 'conv-1', userRequest: 'Fine send it' }
  );
  assert.equal(okSend.status, 'done');
  assert.equal(cards.at(-1).forceManual, true);
  assert.equal(cards.at(-1).canTrust, false);
  assert.equal(executes.length, 2);

  // TTL expiration removes stale draft.
  t += 16 * 60_000;
  assert.equal(draftStore.get('acct-a', 'conv-1'), null);
});

test('Bug B: durable write-attempt fence survives restart, blocks replay, and returns Sent/Drafts verification', async () => {
  const SEND = 'GMAIL_SEND_EMAIL';
  const schema = {
    type: 'object',
    properties: { recipient_email: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
    required: ['recipient_email', 'subject', 'body'],
  };
  let t = 5000;
  const sharedAdapter = memoryAdapter();
  const makeInstance = (executeImpl) => {
    const writeFence = createWriteAttemptFence({ store: sharedAdapter, ttlMs: 15 * 60_000, now: () => t });
    const tools = createComposioTools({
      apps: { isDisabled: () => false },
      getAccount: () => 'acct-a',
      writeFence,
      reviewClient:syntheticReviewedClient({execute:input=>executeImpl({tool:input.tool,arguments:input.args})}),
      now: () => t,
      requestApproval: async () => ({ decision: 'approved' }),
      request: async (path, opts) => {
        if (path.startsWith('/v1/composio/search')) return { results: [{ primaryToolSlugs: [SEND] }], toolSchemas: { [SEND]: { inputSchema: schema } } };
        if (path.startsWith('/v1/composio/tool-meta')) return { tool: SEND, version: 'v1', readOnly: false, schemaStatus: 'available', inputSchema: schema };
        if(path==='/v1/composio/execute')throw Error('Legacy write path forbidden');
        throw new Error('Unexpected: ' + path);
      },
    });
    return { tools, writeFence };
  };
  const args = { recipient_email: 'bob@example.test', subject: 'Invoice 42', body: 'Fixture body' };
  const first = makeInstance(() => { throw new TypeError('network dropped'); });
  await first.tools.handle({ name: 'composio_search', args: { query: 'Gmail send email' } }, { chatId: 'c1', userRequest: 'Send invoice' });
  const r1 = await first.tools.handle({ id: 'call-1', name: 'composio_propose_action', args: { tool: SEND, arguments: args } }, { chatId: 'c1', userRequest: 'Send invoice' });
  assert.equal(r1.status, 'unknown');
  assert.equal(r1.verification.tool, 'GMAIL_FETCH_EMAILS');
  assert.equal(r1.verification.readOnly, true);
  assert.deepEqual(r1.verification.folders, ['in:sent', 'in:drafts']);
  assert.equal(r1.verification.autoReplayAllowed, false);
  assert.match(r1.verification.query, /in:sent.*bob@example\.test/);

  // Simulated restart: fresh instance sharing persistent store blocks duplicate replay.
  let executedAfterRestart = 0;
  const second = makeInstance(() => { executedAfterRestart++; return { resultType: 'completed', successful: true }; });
  await second.tools.handle({ name: 'composio_search', args: { query: 'Gmail send email' } }, { chatId: 'c2', userRequest: 'Send invoice again' });
  const r2 = await second.tools.handle({ id: 'call-2', name: 'composio_propose_action', args: { tool: SEND, arguments: args } }, { chatId: 'c2', userRequest: 'Send invoice again' });
  assert.equal(r2.status, 'not_run');
  assert.equal(r2.reason, 'write_fenced');
  assert.equal(r2.verification.autoReplayAllowed, false);
  assert.equal(executedAfterRestart, 0);

  // Verification helper is strictly read-only.
  const desc = buildVerificationDescriptor(second.writeFence.check({ account: 'acct-a', tool: SEND, exactArgs: args }));
  assert.equal(desc.readOnly, true);

  // After 15m TTL the fence expires.
  t += 16 * 60_000;
  assert.equal(second.writeFence.check({ account: 'acct-a', tool: SEND, exactArgs: args }), null);
});

// -------------------- Bug F --------------------

test('Bug F: classifyRuntimeError returns canonical codes and safe flags', () => {
  assert.equal(classifyRuntimeError({ status: 429, quotaReason: 'concurrent', preAdmissionConcurrent: true }).code, 'APP_CONCURRENCY');
  assert.equal(classifyRuntimeError({ status: 429, quotaReason: 'concurrent', preAdmissionConcurrent: true }).retrySafe, true);
  assert.equal(classifyRuntimeError({ status: 429, liveLimitReason: 'quota' }).code, 'PROVIDER_LIMIT');
  assert.equal(classifyRuntimeError({ status: 429, liveLimitReason: 'quota' }).waitRecommended, true);
  assert.equal(classifyRuntimeError({ status: 429, staleSlot: true }).code, 'STALE_SLOT');
  assert.equal(classifyRuntimeError({ stopReason: 'budget' }).code, 'TOOL_BUDGET');
  assert.equal(classifyRuntimeError({ code: 'GATEWAY_START_TIMEOUT' }).code, 'TIMEOUT');
  assert.equal(classifyRuntimeError({ status: 401 }).code, 'AUTH');
  assert.equal(classifyRuntimeError({ status: 403 }).code, 'AUTH');
  assert.equal(classifyRuntimeError({ code: 'OUTCOME_UNKNOWN', textResumeAllowed: true, partialText: 'partial' }).resumeSafe, true);
  assert.equal(classifyRuntimeError({ code: 'OUTCOME_UNKNOWN', textResumeAllowed: true, partialText: 'partial' }, { potentialWrite: true }).resumeSafe, false);
  assert.equal(classifyRuntimeError({ name: 'AbortError' }).code, 'CANCELLED');
  assert.equal(classifyRuntimeError({ status: 422 }).code, 'VALIDATION_FAILED');
});

test('Bug F: chat-performance trackTool forwards optional taskId/workerSlot/dependsOn without inventing subagents', async () => {
  const events = [];
  const perf = createChatPerformance({ emit: (ch, val) => events.push({ ch, val }), now: () => 100 });
  await perf.trackTool('Generate section', async () => ({ status: 'done' }), undefined, { taskId: 'sec-1', workerSlot: 0, dependsOn: ['outline'] });
  assert.equal(events.length, 2);
  assert.equal(events[0].val.taskId, 'sec-1');
  assert.equal(events[0].val.workerSlot, 0);
  assert.deepEqual(events[0].val.dependsOn, ['outline']);
  assert.equal(events[1].val.workerSlot, 0);

  events.length = 0;
  await perf.trackTool('Plain read', async () => ({ status: 'done' }));
  assert.equal(events.length, 2);
  assert.equal('taskId' in events[0].val, false);
  assert.equal('workerSlot' in events[0].val, false);
  assert.equal('dependsOn' in events[0].val, false);
});

// -------------------- Bug G --------------------

test('Bug G: WS close QUOTA_EXCEEDED without limit_reason gives neutral unspecified-limit message', async () => {
  const events = [];
  let session;
  const voice = createLiveVoice({
    audio: { start: async () => ({ ok: true }), stop: async () => {}, play() {}, flush() {}, setMuted() {} },
    delegate: { begin() {}, endAll() {}, cancelReviews() {}, cancelActive() {}, pendingCount: () => 0, awaitingReview: () => 0 },
    isGateOn: () => true,
    isSignedIn: () => true,
    emit: (e) => events.push(e),
    connect: async (h) => {
      session = { h, sendAudio() {}, sendAudioEnd() {}, ping() {}, close() {}, sendToolResult() {} };
      return session;
    },
  });
  const started = await voice.start();
  assert.equal(started.ok, true);
  session.h.onClose({ code: 1000, closing: { code: 'QUOTA_EXCEEDED' } });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const terminal = events.findLast((e) => e.state === 'idle' && e.message);
  assert.ok(terminal);
  assert.match(terminal.message, /did not specify which limit/i);
  assert.doesNotMatch(terminal.message, /AiMagic usage limit reached/i);
});

test('Bug G: Live Voice routing history retains up to 40 verified role-only turns and fileDiscussion directs exit', async () => {
  const events = [];
  const receivedHistory = [];
  let session,prepared;
  const {randomUUID,createHash}=require('node:crypto');
  const voice = createLiveVoice({
    audio: { start: async () => ({ ok: true }), stop: async () => {}, play() {}, flush() {}, setMuted() {} },
    delegate: { begin() {}, endAll() {}, cancelReviews() {}, cancelActive() {}, pendingCount: () => 0, awaitingReview: () => 0 },
    prepareWorkflow:({conversationId,voiceChatId,turnId,finalizedEventId,historyReceipt})=>prepared={identity:{ownerRevision:1,conversationId,voiceChatId,turnId,finalizedEventId,userMessageId:historyReceipt.row.id,runId:randomUUID(),assistantMessageId:randomUUID(),requestId:randomUUID()},binding:{synthetic:true},ordinarySpeechSafe:false},
    isPreparedCurrent:p=>p===prepared,verifyWorkflowTerminal:()=>true,
    runWorkflow: async (ctx) => { assert.equal(ctx.prepared,prepared);ctx.emit('chat:done', 'ok'); },
    // Existing verified prior history forces the shared path; capture role-only
    // routing history via a fresh call without an attached provider context.
    shouldUseWorkflow: (_text,history) => {receivedHistory.push(history);return true;},
    isGateOn: () => true,
    isSignedIn: () => true,
    emit: (e) => {events.push(e);if(e.type==='transcript-committed'&&e.role==='input')return {row:{id:'voice-'+createHash('sha256').update(e.id).digest('hex'),text:e.text,voiceCommit:e.chatId+':input:'+e.id},revision:1};},
    connect: async (h) => {
      session = { h, fileAttachment: true, sendAudio() {}, sendAudioEnd() {}, ping() {}, close() {}, sendToolResult: (id, name, res) => events.push({ type: 'tool-res', id, name, res }), sendAttachment(id) { queueMicrotask(() => h.onAttachmentResult({ id, status: 'sent' })); } };
      return session;
    },
  });
  const history45 = Array.from({ length: 45 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: `Turn ${i + 1}` }));
  const convId = '39be93b1-fd64-4ea4-a366-1f4e1b46c433';
  const started = await voice.start(convId, history45);
  assert.equal(started.ok, true);
  session.h.onTranscript({ role: 'input', text: 'Continue our talk', final: true, finished: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(prepared);
  const roles=require('../flow-voice-contract').routingHistory(history45);
  assert.equal(roles.length,40);assert.deepEqual(roles[0],{role:'model'});assert.deepEqual(roles[39],{role:'user'});
  assert.ok(roles.every(row=>Object.keys(row).length===1));

  // Enter private file discussion and verify honest exit notice & tool refusal message.
  const attached = await voice.attachFile({ chatId: started.chatId, item: { mime: 'text/plain', data: Buffer.from('secret note').toString('base64') } });
  assert.equal(attached.ok, true);
  session.h.onTranscript({ role: 'input', text: 'Create a PDF from this secret note', final: true, finished: true });
  session.h.onToolCall({ call_id: 'fd-1', name: 'flow_workflow', args: {} });
  await new Promise((r) => setTimeout(r, 20));
  const notice = events.find((e) => e.type === 'notice' && /exit file discussion/i.test(e.message));
  assert.ok(notice);
  assert.doesNotMatch(notice.message, /secret note/i);
  const toolRes = events.find((e) => e.type === 'tool-res' && e.id === 'fd-1');
  assert.equal(toolRes.res.status, 'not_run');
  assert.deepEqual(toolRes.res, {status:'not_run'});
  await voice.end('test');
});

// -------------------- Bug K --------------------

test('Bug K: scheduleIntent and validateScheduleHint mirror backend grammar and flag ambiguous clocks', () => {
  assert.equal(scheduleIntent('Each Monday at 9 AM check India news.'), true);
  assert.equal(scheduleText('Each Monday at 9 AM check India news.'), 'every Monday at 9 AM check India news');
  assert.equal(scheduleIntent('On Monday at 9 AM remind me to rest!'), true);
  assert.equal(scheduleText('On Monday at 9 AM remind me to rest!'), 'On Monday at 9 AM remind me to rest');
  assert.equal(scheduleIntent('Check my emails today'), false);
  assert.equal(scheduleIntent("Summarize today's news"), false);
  assert.equal(scheduleIntent('How to check email every day?'), false);

  const ambig = validateScheduleHint('Every day at 10 check my job application emails');
  assert.equal(ambig.matched, true);
  assert.equal(ambig.ambiguousClock, true);
  assert.match(ambig.reason, /AM\/PM|24-hour/i);

  const clearPm = validateScheduleHint('Every day at 10 PM check my job application emails');
  assert.deepEqual(clearPm, { matched: true, ambiguousClock: false, reason: null });

  const clear24 = validateScheduleHint('22:00 every day check my job application emails');
  assert.deepEqual(clear24, { matched: true, ambiguousClock: false, reason: null });
});

// -------------------- Bug L --------------------

test('Bug L: continuation ledger preserves redacted blockedMeta without weakening write fence', () => {
  const ledger = createContinuationLedger({ now: () => 1700000000000 });
  ledger.record(
    { name: 'composio_propose_action', args: { tool: 'GMAIL_SEND_EMAIL', arguments: { body: 'private secret body' } } },
    { status: 'unknown', reason: 'status_unknown' },
    false
  );
  const cp = ledger.checkpoint('Send email');
  assert.equal(cp.blocked, true);
  assert.deepEqual(cp.blockedMeta, { tool: 'GMAIL_SEND_EMAIL', reason: 'status_unknown', at: 1700000000000 });
  assert.doesNotMatch(JSON.stringify(cp), /private secret body/);
  const selected = selectContinuation({ saved: { lastPrompt: 'Send email', checkpoint: cp }, previousUser: 'Send email', explicit: true, continuationPrompt: 'continue' });
  assert.equal(selected.blocked, true);
  assert.deepEqual(selected.blockedMeta, cp.blockedMeta);
});

test('Bug L/A: main.js formatGatewayError surfaces opaque claimRef and rejects malformed values', () => {
  const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  const a = main.indexOf('function formatGatewayError(err)');
  const b = main.indexOf('async function describeInferenceError(err)', a);
  assert.ok(a >= 0 && b > a);
  const fn = vm.runInNewContext(main.slice(a, b) + '\nformatGatewayError;', { classifyRuntimeError });
  assert.match(fn({ code: 'COMPOSIO_SESSION_UNCONFIRMED', status: 503, claimRef: 'claim_ab12cd34' }), /Reference: claim_ab12cd34\./);
  assert.match(fn({ code: 'COMPOSIO_SESSION_PENDING', status: 503, claimRef: 'ref-9876' }), /Reference: ref-9876\./);
  assert.doesNotMatch(fn({ code: 'COMPOSIO_SESSION_UNCONFIRMED', status: 503, claimRef: 'bad ref with spaces!' }), /Reference:/);
});

test('Bug L: main.js chat:active-runs is owner/generation-scoped and redacted; gateway-client preserves claimRef', async () => {
  const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  assert.match(main, /const activeRuns = new Map\(\)/);
  assert.match(main, /ipcMain\.handle\('chat:active-runs'/);
  assert.match(main, /typeof standalonePublicDate === 'function'/);
  assert.doesNotMatch(main, /ipcMain\.on\('chat:stop',[\s\S]{0,200}clearLongCheckpoints/);
  assert.match(main, /workflow-mode/);

  const { createFlowLiveSession, FLOW_OPERATIONS } = require('../gateway-client');
  await assert.rejects(
    createFlowLiveSession({
      gatewayUrl: 'https://gateway.aimagic.test',
      accessToken: 'tok',
      installationId: 'inst-1',
      operation: FLOW_OPERATIONS.VOICE,
      tools: ['flow_delegate'],
      fetchImpl: async () => Response.json({ code: 'COMPOSIO_SESSION_UNCONFIRMED', error: 'unconfirmed', claimRef: 'clm_1234abcd' }, { status: 503 }),
    }),
    (e) => { assert.equal(e.claimRef, 'clm_1234abcd'); return true; }
  );
});

// -------------------- Wave 4 Integration Seams --------------------

test('Seam 1: preload fences every event by the one current request ID and preserves scoped stop', async () => {
  const src = fs.readFileSync(require.resolve('../preload.js'), 'utf8');
  const exposed = new Map();
  const listeners = new Map();
  const sent = [];
  const invoked = [];
  let seq = 0;
  const fakeIpc = {
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, []);
      listeners.get(ch).push(fn);
    },
    removeListener: () => {},
    send: (ch, arg) => sent.push([ch, arg]),
    invoke: async (ch, arg) => { invoked.push([ch, arg]); return ch === 'chat:active-runs' ? { ok: true, runs: [{ requestId: 'r1' }] } : null; },
  };
  const emit = (ch, payload) => (listeners.get(ch) || []).forEach((fn) => fn({}, payload));
  vm.runInNewContext(src, {
    require: (id) => {
      if (id === 'electron') return { contextBridge: { exposeInMainWorld: (name, api) => exposed.set(name, api) }, ipcRenderer: fakeIpc };
      throw new Error('Unexpected require: ' + id);
    },
    globalThis: { crypto: { randomUUID: () => `req-${++seq}` } },
    queueMicrotask,
  });
  const api = exposed.get('api');
  const chunks = [], files = [], done = [], approvals = [];
  api.onChunk((v) => chunks.push(v));
  api.onGeneratedFile((v) => files.push(v));
  api.onDone((v) => done.push(v));
  api.onApproval((v) => approvals.push(v));

  api.startChat({ prompt: 'First' });
  api.startChat({ prompt: 'Second' });
  assert.deepEqual(sent.map((x) => x[1].requestId), ['req-1', 'req-2']);

  emit('chat:chunk', { requestId: 'req-1', value: 'A1' });
  emit('chat:chunk', { requestId: 'req-2', value: 'B1' });
  emit('approval:event', { requestId: 'req-1', id: 'ap1' });
  emit('approval:event', { requestId: 'req-2', id: 'ap2' });
  emit('approval:event', { requestId: 'req-stale', id: 'ap-stale' });
  assert.deepEqual(chunks, ['B1']);
  assert.deepEqual(approvals.map((a) => a.id), ['ap2']);

  emit('chat:done', { requestId: 'req-1', value: 'Done A' });
  await new Promise((r) => queueMicrotask(r));
  assert.deepEqual(done, []);
  emit('chat:file', { requestId: 'req-1', value: { id: 'stale-file' } });
  emit('chat:file', { requestId: 'req-2', value: { id: 'live-file' } });
  assert.deepEqual(files.map((f) => f.id), ['live-file']);

  api.stopChat('req-2');
  api.stopChat({ requestId: 'req-2', discardCheckpoint: true });
  assert.deepEqual(JSON.parse(JSON.stringify(sent.slice(-2))), [
    ['chat:stop', 'req-2'],
    ['chat:stop', { requestId: 'req-2', discardCheckpoint: true }],
  ]);

  const events=[];
  for(const [method,channel] of [['onActivity','chat:activity'],['onToolActivity','chat:tool-activity'],['onChatMetrics','chat:metrics'],['onSources','chat:sources'],['onMarketQuote','chat:quote'],['onArtifactRecovery','chat:artifact-recovery'],['onError','chat:error']])api[method]((v)=>events.push([channel,v]));
  for(const channel of ['chat:activity','chat:tool-activity','chat:metrics','chat:sources','chat:quote','chat:artifact-recovery','chat:error'])emit(channel,{requestId:'req-1',value:'stale'});
  emit('approval:event',{requestId:'req-1',kind:'control',operation:'desktop.click',id:'stale-control'});
  emit('approval:event',{kind:'control',operation:'desktop.click',id:'independent-control'});
  assert.deepEqual(events,[]);assert.deepEqual(approvals.map(a=>a.id),['ap2','independent-control']);
  emit('chat:metrics',{requestId:'req-2',value:'current'});
  api.stopChat();assert.deepEqual(sent.at(-1),['chat:stop','req-2']);
  emit('chat:done',{requestId:'req-2',value:null});
  emit('chat:chunk',{requestId:'req-2',value:'post terminal'});
  emit('chat:error',{requestId:'req-2',value:'duplicate terminal'});
  assert.deepEqual(done,[null]);assert.deepEqual(chunks,['B1']);assert.deepEqual(events,[['chat:metrics','current']]);
  api.startChat({prompt:'Third'});api.stopChat({abandon:true});
  assert.equal(sent.at(-1)[0],'chat:stop');assert.equal(sent.at(-1)[1].requestId,'req-3');
  emit('chat:chunk',{requestId:'req-3',value:'abandoned'});
  api.startChat({prompt:'Fourth'});emit('chat:done',{requestId:'req-3',value:'stale termination'});
  emit('chat:chunk',{requestId:'req-4',value:'D4'});emit('chat:error',{requestId:'req-4',value:'current error'});
  emit('chat:file',{requestId:'req-4',value:{id:'late'}});
  assert.deepEqual(chunks,['B1','D4']);assert.deepEqual(done,[null]);
  assert.deepEqual(events,[['chat:metrics','current'],['chat:error','current error']]);
  assert.deepEqual(files.map(f=>f.id),['live-file']);
  const active = await api.getActiveRuns();
  assert.deepEqual(active, { ok: true, runs: [{ requestId: 'r1' }] });
  assert.deepEqual(invoked, [['chat:active-runs', undefined]]);
});

test('Seam 2: main.js treats page-target documentRecovery as resumable', () => {
  const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  assert.match(main, /const recoverable=\[[^\]]*'page-target'[^\]]*\]\.includes\(reason\)/);
});

test('Seam 3: flow-composio-tools maps HTTP 200 schemaStatus while keeping GMAIL_EXACT_WRITE_SCHEMA fail-closed', async () => {
  const cases = [
    ['not_found', 'tool_unavailable'],
    ['unsupported', 'schema_unsupported'],
    ['too_large', 'schema_too_large'],
  ];
  for (const [schemaStatus, expectedReason] of cases) {
    const SLACK = 'SLACK_SEND_MESSAGE';
    const GMAIL = 'GMAIL_SEND_EMAIL';
    const tools = createComposioTools({
      apps: { isDisabled: () => false },
      getAccount: () => 'acct-1',
      requestApproval: async () => { throw new Error('approval must not be requested'); },
      request: async (path) => {
        if (path.startsWith('/v1/composio/search')) {
          return { results: [{ primaryToolSlugs: [SLACK, GMAIL] }], toolSchemas: {} };
        }
        if (path.startsWith('/v1/composio/tool-meta')) {
          const tool = new URL('http://x' + path).searchParams.get('tool');
          return { tool, schemaStatus };
        }
        throw new Error('Unexpected path: ' + path);
      },
    });
    await tools.handle({ name: 'composio_search', args: { query: 'send message' } }, { chatId: 'c1', userRequest: 'Send a message' });
    const slackOut = await tools.handle({ name: 'composio_propose_action', args: { tool: SLACK, arguments: { channel: '#general', text: 'hi' } } }, { chatId: 'c1', userRequest: 'Send a message' });
    assert.equal(slackOut.status, 'error', `slack status for ${schemaStatus}`);
    assert.equal(slackOut.reason, expectedReason, `slack reason for ${schemaStatus}`);
    const gmailOut = await tools.handle({ name: 'composio_propose_action', args: { tool: GMAIL, arguments: { recipient_email: 'a@example.test', subject: 'Hi', body: 'Hello' } } }, { chatId: 'c1', userRequest: 'Send email' });
    assert.equal(gmailOut.status, 'not_run', `gmail status for ${schemaStatus}`);
    assert.equal(gmailOut.reason, 'schema_unverified', `gmail reason for ${schemaStatus}`);
  }
});

test('Seam 4: flow-live-voice reports recovering limit_reason and staleSlot distinctly', async () => {
  const notices = [];
  const voice1 = createLiveVoice({
    connect: async () => { throw Object.assign(new Error('recovering'), { status: 429, code: 'QUOTA_EXCEEDED', staleSlot: true }); },
    audio: { start: async () => ({ ok: true }), stop: async () => {}, flush: () => {}, mute: () => {}, play: () => {} },
    delegate: { begin: () => {}, endAll: () => {}, cancelReviews: () => {}, cancelActive: () => {}, pendingCount: () => 0, awaitingReview: () => false },
    emit: (e) => notices.push(e),
  });
  const res1 = await voice1.start();
  assert.equal(res1.ok, false);
  assert.match(res1.error, /still closing/i);
  assert.doesNotMatch(res1.error, /did not specify/i);

  const endReasons = [];
  let onClose;
  const voice2 = createLiveVoice({
    connect: async (opts) => {
      onClose = opts.onClose;
      return { sendAudio() {}, sendAudioEnd() {}, sendToolResult() {}, sendText() {}, ping() {}, reauth() {}, close() {} };
    },
    audio: { start: async () => ({ ok: true }), stop: async () => {}, flush: () => {}, mute: () => {}, play: () => {} },
    delegate: { begin: () => {}, endAll: () => {}, cancelReviews: () => {}, cancelActive: () => {}, pendingCount: () => 0, awaitingReview: () => false },
    emit: (e) => { if (e.type === 'state' && e.state === 'idle' && e.message) endReasons.push(e.message); },
  });
  assert.equal((await voice2.start()).ok, true);
  onClose({ code: 4409, closing: { code: 'QUOTA_EXCEEDED', limit_reason: 'recovering' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(endReasons.length, 1);
  assert.match(endReasons[0], /still closing/i);
  assert.doesNotMatch(endReasons[0], /did not specify/i);
});

test('Seam 5: renderer.js handles voice workflow-mode events gently', () => {
  const renderer = fs.readFileSync(require.resolve('../renderer.js'), 'utf8');
  assert.match(renderer, /e\?\.type === 'workflow-mode' && liveVoiceState !== 'idle'/);
  assert.match(renderer, /Live Voice workflow mode is unavailable/);
  assert.match(renderer, /Live Voice is using legacy workflow mode/);
});
