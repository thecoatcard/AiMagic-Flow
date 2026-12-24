const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createFlowAppConnectAttempts,safeConnectUrl}=require('../flow-app-connect-attempt');
const A='a'.repeat(24),B='b'.repeat(24),install='installation-a';
const issuer='https://aimagic.example.invalid';
const providerAttempt='4eb8aa12-7ada-4b94-9e21-5e454a62bbcf';
const link='https://connect.composio.dev/link/fixture?secret=synthetic';
function setup(over={}){
  let scope={issuer,accountId:A,installationId:install,epoch:1,verified:true};
  let now=Date.parse('2026-12-24T00:00:00Z');
  const disk=over.disk||new Map(),calls=[],opened=[];
  const key=s=>JSON.stringify([s.issuer,s.accountId,s.installationId]);
  const journal={
    read:s=>structuredClone(disk.get(key(s))??[]),
    write:(s,value)=>{disk.set(key(s),structuredClone(value));over.onWrite?.(value);}
  };
  const reply=(state='callback_ready')=>({state,attemptId:providerAttempt,claimRef:'a'.repeat(16),expiresAt:new Date(now+600000).toISOString()});
  const requestForScope=async(s,path,opts)=>{
    calls.push({s:{accountId:s.accountId,installationId:s.installationId,epoch:s.epoch},path,opts});
    if(over.request)return over.request(s,path,opts,reply);
    return opts?.method==='POST'?{...reply(),redirectUrl:link}:reply('verified_active');
  };
  const openTrustedUrl=async(s,url,guard)=>{opened.push({s,url});return over.open?.(s,url,guard)??(guard?.()===true);};
  const capability={getScope:()=>scope,journal,requestForScope,openTrustedUrl,now:()=>now};
  const attempts=createFlowAppConnectAttempts(capability);
  return {attempts,capability,disk,calls,opened,reply,
    setScope:s=>{scope={...scope,...s}},setNow:n=>{now=n},getScope:()=>scope};
}
test('only exact hosted HTTPS origin is accepted, no arbitrary redirect',()=>{
  assert.equal(safeConnectUrl(link),link);
  for(const bad of ['https://connect.composio.dev.evil.invalid/link/x','http://connect.composio.dev/link/x','https://u:p@connect.composio.dev/link/x','https://connect.composio.dev:8443/link/x','https://connect.composio.dev/other','file:///x','javascript:alert(1)'])assert.equal(safeConnectUrl(bad),'');
});
test('durable exact attempt is created once, URL opens main-only, status polls exact provider attempt privately',async()=>{
  const s=setup();
  const [a,b]=await Promise.all([s.attempts.connect('gmail'),s.attempts.connect('gmail')]);
  assert.equal(s.calls.filter(x=>x.opts?.method==='POST').length,1);
  assert.equal(s.calls[0].path,'/v1/composio/connect-attempt');
  assert.deepEqual(Object.keys(s.calls[0].opts.body).sort(),['clientRequestId','toolkit']);
  assert.equal(a.state,'awaiting_authorization');assert.equal(b.handle,a.handle);
  assert.equal(s.opened.length,1);assert.equal(s.opened[0].url,link);
  for(const value of [a,b,[...s.disk.values()]]){
    assert.ok(!JSON.stringify(value).includes('secret=synthetic'));assert.ok(!JSON.stringify(value).includes('redirectUrl'));
  }
  assert.notEqual(a.handle,providerAttempt);assert.ok(!JSON.stringify(a).includes(providerAttempt));
  const status=await s.attempts.status(a.handle);
  assert.equal(status.state,'verified_active');assert.ok(!JSON.stringify(status).includes(providerAttempt));
  const query=new URL('https://example.invalid'+s.calls.at(-1).path).searchParams;
  assert.equal(query.get('toolkit'),'gmail');assert.equal(query.get('attemptId'),providerAttempt);
  assert.equal(s.opened.length,1);
});
test('restart restores scoped attempt handle and never opens or reposts same link',async()=>{
  const s=setup(),first=await s.attempts.connect('gmail');
  const restored=createFlowAppConnectAttempts(s.capability);
  assert.equal(restored.current('gmail').handle,first.handle);
  const resumed=await restored.connect('gmail');assert.equal(resumed.handle,first.handle);
  assert.equal(s.calls.filter(x=>x.opts?.method==='POST').length,1);assert.equal(s.opened.length,1);
  assert.equal((await restored.status(first.handle)).state,'verified_active');
});
test('wrong exact ID, wrong toolkit lookup, owner/install/epoch changes cannot report success or repost',async()=>{
  const s=setup({request:async(_scope,path,opts,reply)=>opts.method==='POST'?{...reply(),redirectUrl:link}:{...reply('verified_active'),attemptId:randomUUID()}});
  const first=await s.attempts.connect('gmail');
  assert.equal((await s.attempts.status(first.handle)).state,'unknown');
  assert.equal((await s.attempts.connect('gmail')).state,'unknown');
  assert.equal(s.calls.filter(x=>x.opts.method==='POST').length,1);
  s.setScope({accountId:B,installationId:'installation-b',epoch:2});
  assert.equal((await s.attempts.status(first.handle)).state,'not_found');
  assert.equal(s.attempts.current('gmail'),null);
  s.setScope({accountId:A,installationId:install,epoch:3});
  // Old handle still fenced to original installation record, no new link.
  assert.equal((await s.attempts.connect('gmail')).state,'unknown');
  assert.equal(s.calls.filter(x=>x.opts.method==='POST').length,1);
});
test('unconfigured verifier and ambiguous transport failure never fall back or automatically retry',async()=>{
  const missing=createFlowAppConnectAttempts({});
  const m=await missing.connect('gmail');assert.equal(m.state,'unavailable');assert.ok(!m.handle);
  for(const error of [Object.assign(Error('secret url'),{status:503,code:'COMPOSIO_CONNECTION_VERIFIER_REQUIRED'}),Error('transport lost')]){
    const s=setup({request:async()=>{throw error}});
    const result=await s.attempts.connect('gmail');
    assert.equal(result.state,error.code?'unavailable':'unknown');
    assert.ok(!JSON.stringify(result).includes('secret url'));assert.equal(s.opened.length,0);
    await s.attempts.connect('gmail');
    assert.equal(s.calls.length,1);
    const restored=createFlowAppConnectAttempts(s.capability);
    await restored.connect('gmail');
    assert.equal(s.calls.length,1);
  }
});
test('no raw nonce, hostile URL or expired callback receipt opens; attempt remains fenced',async()=>{
  for(const patch of [{redirectUrl:'https://evil.invalid/link/x'},{callbackNonce:'secret'},{expiresAt:'2020-01-01T00:00:00Z'},{attemptId:'malformed'}]){
    const s=setup({request:async(_scope,_path,_opts,reply)=>({...reply(),redirectUrl:link,...patch})});
    const result=await s.attempts.connect('gmail');
    assert.equal(result.state,'unknown');assert.equal(s.opened.length,0);
    await s.attempts.connect('gmail');assert.equal(s.calls.length,1);
    assert.ok(!JSON.stringify([...s.disk.values()]).includes('secret'));
  }
});
test('late provider response and delayed open cannot land in new owner epoch',async()=>{
  let release,waiting=false;
  const s=setup({request:async(_scope,_path,_opts,reply)=>{waiting=true;return new Promise(r=>{release=()=>r({...reply(),redirectUrl:link})})}});
  const start=s.attempts.connect('gmail');while(!waiting)await Promise.resolve();
  s.setScope({accountId:B,installationId:'installation-b',epoch:2});
  s.attempts.clear();release();
  assert.equal((await start).state,'account_changed');assert.equal(s.opened.length,0);
  s.setScope({accountId:A,installationId:install,epoch:3});
  assert.equal((await s.attempts.connect('gmail')).state,'unknown');assert.equal(s.calls.length,1);
});
test('native opener must recheck trusted lease at actual delayed launch, never launch stale owner',async()=>{
  let release,entered=false,nativeOpens=0;
  const s=setup({open:async(_scope,_url,guard)=>{
    entered=true;await new Promise(r=>{release=r;});
    if(!guard())return false;
    nativeOpens++;return true;
  }});
  const running=s.attempts.connect('gmail');while(!entered)await Promise.resolve();
  // Owner journal already contains attempt ID, but browser is not opened yet.
  s.setScope({accountId:B,installationId:'installation-b',epoch:2});
  s.attempts.clear();release();
  assert.equal((await running).state,'account_changed');
  assert.equal(nativeOpens,0);
  s.setScope({accountId:A,installationId:install,epoch:3});
  assert.equal((await s.attempts.connect('gmail')).state,'awaiting_authorization');
  assert.equal(s.calls.filter(x=>x.opts.method==='POST').length,1);
  assert.equal(nativeOpens,0); // no reopen on resume
});
test('unverified scope and tampered owner journal deny link before dispatch',async()=>{
  const s=setup();
  s.setScope({verified:false});
  assert.equal((await s.attempts.connect('gmail')).state,'unavailable');
  assert.equal(s.calls.length,0);
  s.setScope({verified:true});
  const a=await s.attempts.connect('gmail');
  const old=[...s.disk.values()][0];
  s.setScope({accountId:B,installationId:'installation-b',epoch:2});
  s.disk.set(JSON.stringify([issuer,B,'installation-b']),structuredClone(old));
  assert.equal((await s.attempts.connect('gmail')).state,'unavailable');
  assert.equal(s.calls.length,1);assert.notEqual(a.handle,providerAttempt);
});
test('lost journal acknowledgement after provider link never opens or creates another attempt',async()=>{
  const s=setup();let writes=0;const original=s.capability.journal.write;
  s.capability.journal.write=(scope,value)=>{writes++;if(writes===2)return;original(scope,value);};
  const a=await s.attempts.connect('gmail');
  assert.equal(a.state,'unknown');assert.equal(s.opened.length,0);assert.equal(s.calls.length,1);
  const restored=createFlowAppConnectAttempts(s.capability);
  assert.equal((await restored.connect('gmail')).state,'unknown');
  assert.equal(s.calls.length,1);
});
test('exact server terminal not-run allows only explicit next attempt, with a different request ID',async()=>{
  const s=setup({request:async(_scope,_path,opts,reply)=>opts.method==='POST'?{...reply(),redirectUrl:link}:reply('not_run')});
  const a=await s.attempts.connect('gmail');
  assert.equal((await s.attempts.status(a.handle)).state,'not_run');
  assert.equal(s.calls.filter(x=>x.opts.method==='POST').length,1);
  const next=await s.attempts.connect('gmail');
  assert.notEqual(next.handle,a.handle);
  const posts=s.calls.filter(x=>x.opts.method==='POST');
  assert.equal(posts.length,2);assert.notEqual(posts[0].opts.body.clientRequestId,posts[1].opts.body.clientRequestId);
});
test('cancel during delayed poll cannot publish success until explicit resume',async()=>{
  let release,entered=false;
  const s=setup({request:async(_scope,_path,opts,reply)=>{
    if(opts.method==='POST')return {...reply(),redirectUrl:link};
    entered=true;return new Promise(r=>{release=()=>r(reply('verified_active'));});
  }});
  const a=await s.attempts.connect('gmail'),poll=s.attempts.status(a.handle);
  while(!entered)await Promise.resolve();
  assert.equal(s.attempts.cancel(a.handle).state,'paused');release();
  assert.equal((await poll).state,'paused');
  assert.equal(s.attempts.current('gmail').state,'paused');
});
test('cancel stops local polling, keeps exact fence; explicit resume queries exact attempt only',async()=>{
  const s=setup(),a=await s.attempts.connect('gmail');
  assert.equal(s.attempts.cancel(a.handle).state,'paused');
  assert.equal((await s.attempts.status(a.handle)).state,'paused');assert.equal(s.calls.length,1);
  assert.equal((await s.attempts.connect('gmail')).state,'paused');assert.equal(s.calls.length,1);
  assert.equal((await s.attempts.resume(a.handle)).state,'verified_active');assert.equal(s.calls.length,2);
  assert.equal(s.opened.length,1);
});
test('expired local timer does not authorize another link; exact server status alone can close fence',async()=>{
  const s=setup({request:async(_scope,_path,opts,reply)=>opts.method==='POST'?{...reply(),redirectUrl:link}:reply('expired_unconfirmed')});
  const first=await s.attempts.connect('gmail');s.setNow(Date.parse('2026-12-24T00:11:00Z'));
  assert.equal(s.attempts.current('gmail').state,'expired_unconfirmed');
  assert.equal((await s.attempts.connect('gmail')).state,'expired_unconfirmed');
  assert.equal(s.calls.filter(x=>x.opts.method==='POST').length,1);
});
