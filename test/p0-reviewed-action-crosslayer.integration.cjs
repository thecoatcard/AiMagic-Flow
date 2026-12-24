'use strict';

// Explicit cross-repository integration fixture, not part of the default
// desktop unit glob. Requires the locally reconciled backend checkout and
// a dedicated disposable loopback Mongo replica, never production.
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{pathToFileURL}=require('node:url'),{createRequire}=require('node:module');
const {randomBytes,randomUUID,createHash,generateKeyPairSync,sign}=require('node:crypto');
const {createReviewedActionClient}=require('../flow-reviewed-action-client');
const {createComposioTools}=require('../flow-composio-tools');
const {requestFlowApi}=require('../gateway-client');

const backend=process.env.AIMAGIC_REVIEW_BACKEND_CHECKOUT;
const mongo=process.env.GATEWAY_TEST_ACTION_MONGO_URL;
const skip=!backend||!mongo?'Requires explicit local reconciled backend checkout and disposable loopback Mongo replica fixture':false;
test('desktop reviewed action client against actual backend Fastify/Mongo protocol with synthetic independent WebAuthn proof', {skip,timeout:60000},async()=>{
  const uri=new URL(mongo);
  assert.equal(uri.hostname,'127.0.0.1');assert.ok(uri.port);assert.equal(uri.searchParams.get('directConnection'),'true');
  const localRequire=createRequire(path.join(backend,'package.json'));
  const Fastify=localRequire('fastify'),jwt=localRequire('jsonwebtoken'),{MongoClient,ObjectId}=localRequire('mongodb');
  const load=file=>import(pathToFileURL(path.join(backend,'src',file)).href);
  const {createComposioActionLedger}=await load('db/composioActions.js');
  const {composioActionRoutes}=await load('routes/composioActionRoutes.js');
  const {createReviewedComposioAdapter}=await load('routes/composioReviewedAdapter.js');
  const client=await new MongoClient(mongo,{serverSelectionTimeoutMS:4000}).connect();
  const db=client.db('composio_crosslayer_test_'+randomUUID().replaceAll('-',''));
  const accountId=String(new ObjectId()),installationId=randomUUID(),principal={accountId,installationId,sessionEpoch:installationId,product:'flow'};
  const owner='aimagic_'+accountId,providerId='ca_crosslayer_fixture',sessionId='crosslayer-fixture-session';
  const revision='2026-12-24T00:00:00.123456Z';
  const origin='https://review.crosslayer.invalid',rpId='review.crosslayer.invalid',gateway='https://gateway.crosslayer.invalid';
  const unsupported='GMAIL_REPLY_TO_THREAD',send='GMAIL_SEND_EMAIL',draft='GMAIL_CREATE_EMAIL_DRAFT';
  const schema={type:'object',properties:{recipient_email:{type:'string'},subject:{type:'string'},body:{type:'string'},is_html:{type:'boolean'}},required:['recipient_email','subject','body'],additionalProperties:false};
  const macKey=randomBytes(32),keyring={fixture:randomBytes(32)},keyId='fixture',secret=randomBytes(32).toString('hex');
  const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),credential={
    id:randomBytes(32).toString('base64url'),accountId,status:'active',algorithm:-7,independentEnrollment:true,signCount:0,
    userHandle:randomBytes(32).toString('base64url'),publicKeyPem:key.publicKey.export({type:'spki',format:'pem'})};
  const browserSession=Object.freeze({synthetic:true}),csrf=randomUUID();
  const lease=Object.freeze({issuer:gateway,accountId,installationId,epoch:1,signal:new AbortController().signal});
  const signedToken=jwt.sign({typ:'gateway_access_v2',account_id:accountId,installation_id:installationId,product:'flow'},secret,{audience:'gateway',expiresIn:'15m'});
  let providerCalls=0,mode='confirmed';
  const providerArguments=[];
  const session={sessionId,config:{user_id:owner,instant:false,multi_account:{enable:false}},toolkits:async()=>({items:[{slug:'gmail',isNoAuth:false,connection:{isActive:true,connectedAccount:{id:providerId,status:'ACTIVE'}}}]})};
  const sdk={use:async()=>session,connectedAccounts:{list:async()=>({items:[{id:providerId,toolkit:{slug:'gmail'},status:'ACTIVE',isDisabled:false,updatedAt:revision,experimental:{accountType:'PRIVATE'}}],nextCursor:null})},
    tools:{getRawComposioToolBySlug:async tool=>({slug:tool,toolkit:{slug:'gmail'},version:'fixture-v1',tags:['writeHint'],inputParameters:schema}),execute:async(tool,options,requestOptions)=>{
      providerCalls++;providerArguments.push(options.arguments);
      assert.equal(options.userId,owner);assert.equal(options.connectedAccountId,providerId);assert.equal(options.version,'fixture-v1');assert.equal(requestOptions.maxRetries,0);
      if(mode==='unknown')return {successful:true,data:{unconfirmed:'no resource id'}};
      return tool===draft?{successful:true,data:{id:'fake-draft-id',message:{id:'fake-message-id'}}}:{successful:true,data:{id:'fake-message-id'}};
    }}};
  const app=Fastify({trustProxy:true});
  let fetchCalls=[];
  try{
    await db.collection('users').insertOne({_id:new ObjectId(accountId),status:'active'});
    await db.collection('installations').insertOne({account_id:accountId,installation_id:installationId,product:'flow',state:'active',revoked_at:null});
    await db.collection('composio_review_credentials').insertOne(credential);
    await db.collection('composio_sessions').insertOne({_id:owner,sessionId});
    const ledger=await createComposioActionLedger({db,client,macKey,keyring,keyId,origin,rpId,
      validateReviewSession:async x=>x.session===browserSession&&x.accountId===accountId&&x.csrf===csrf&&x.origin===origin});
    const validateIdentity=async token=>{
      let p;try{p=jwt.verify(token,secret,{audience:'gateway'});}catch{return {valid:false};}
      if(p.typ!=='gateway_access_v2'||p.account_id!==accountId||p.installation_id!==installationId)return {valid:false};
      const active=await db.collection('installations').findOne({account_id:accountId,installation_id:installationId,state:'active',revoked_at:null});
      return active?{valid:true,accountId,verifiedAccountId:accountId,installationId,product:'flow',role:'user'}:{valid:false};
    };
    const capability={ledger,macKey,reviewOrigin:origin,rpId,authorizeBrowserReview:async req=>req.headers.cookie==='review=synthetic-independent'?{accountId,browserSession,csrf}:null,
      verifiedMailboxIdentity:async({proof})=>({verified:true,owner:proof.owner,accountId:proof.accountId,connectionRevision:proof.connectionRevision,email:'crosslayer-mailbox@example.invalid'})};
    await app.register(composioActionRoutes,createReviewedComposioAdapter({capability,client:sdk,dbLookup:async()=>db,validateIdentity,maintenance:async()=>false}));
    const fetchImpl=async (url,opts)=>{
      const u=new URL(url);fetchCalls.push({path:u.pathname,method:opts.method,body:opts.body});
      const result=await app.inject({method:opts.method,url:u.pathname,headers:opts.headers,payload:opts.body});
      return new Response(result.body,{status:result.statusCode,headers:result.headers});
    };
    const transport=(apiPath,opts={})=>{
      assert.equal(opts.noAuthRetry,true);assert.equal(opts.ownerLease,lease);
      return requestFlowApi({gatewayUrl:gateway,accessToken:signedToken,path:apiPath,method:opts.method,body:opts.body,signal:opts.signal,fetchImpl});
    };
    const reviewClient=createReviewedActionClient({request:transport,getOwnerLease:()=>lease,isOwnerCurrent:x=>x===lease,trustedReviewOrigin:origin,
      openReview:async (url,ownerLease,canOpen)=>{
        assert.equal(ownerLease,lease);assert.equal(canOpen(),true);
        const pathname=new URL(url).pathname,headers={host:rpId,'x-forwarded-proto':'https',cookie:'review=synthetic-independent'};
        const review=await app.inject({url:pathname,headers});assert.equal(review.statusCode,200);assert.match(review.body,/crosslayer-mailbox@example.invalid/);
        const challenge=review.body.match(/data-challenge="([A-Za-z0-9_-]+)"/)?.[1];assert.ok(challenge);
        const raw=Buffer.from(JSON.stringify({type:'webauthn.get',challenge,origin,crossOrigin:false}));
        const auth=Buffer.alloc(37);createHash('sha256').update(rpId).digest().copy(auth);auth[32]=5;
        const signature=sign('sha256',Buffer.concat([auth,createHash('sha256').update(raw).digest()]),key.privateKey);
        const assertion={id:credential.id,rawId:credential.id,type:'public-key',response:{clientDataJSON:raw.toString('base64url'),authenticatorData:auth.toString('base64url'),signature:signature.toString('base64url'),userHandle:credential.userHandle}};
        const confirmed=await app.inject({method:'POST',url:pathname+'/approve',headers:{...headers,origin,'x-review-csrf':csrf},payload:{assertion}});
        assert.equal(confirmed.statusCode,200);assert.equal(confirmed.json().state,'APPROVED');
      }});
    const tools=createComposioTools({getAccount:()=>accountId,apps:{isDisabled:()=>false},reviewClient,requestApproval:async proof=>{assert.equal(proof.forceManual,true);return {decision:'approved'};},
      request:async url=>{
        if(url.startsWith('/v1/composio/search'))return {results:[{primaryToolSlugs:[send,draft]}],toolSchemas:{[send]:{inputSchema:schema},[draft]:{inputSchema:schema}}};
        if(url.startsWith('/v1/composio/tool-meta'))return {tool:new URL('https://fixture.invalid'+url).searchParams.get('tool'),version:'fixture-v1',readOnly:false,schemaStatus:'available',inputSchema:schema};
        throw Error('Old write endpoint must never be called');
      }});
    const ctx={chatId:'crosslayer',userRequest:'Send a synthetic fixture email',signal:new AbortController().signal};
    await tools.handle({name:'composio_search',args:{query:'Gmail send email'}},ctx);
    const args=subject=>({recipient_email:'fixture@example.invalid',subject,body:'Synthetic only'});
    const run=(tool,subject)=>tools.handle({id:randomUUID(),name:'composio_propose_action',args:{tool,arguments:args(subject)}},ctx);
    const sent=await run(send,'Crosslayer send');
    assert.equal(sent.status,'done');assert.equal(sent.result.confirmed,true);assert.doesNotMatch(JSON.stringify(sent),/fake-message-id|ca_crosslayer_fixture/);
    const savedDraft=await run(draft,'Crosslayer draft');
    assert.equal(savedDraft.status,'done');assert.match(savedDraft.message,/cannot safely continue/i);assert.doesNotMatch(JSON.stringify(savedDraft),/fake-draft-id/);
    assert.equal(providerArguments[0].is_html,false);assert.equal(providerCalls,2);
    mode='unknown';
    const uncertain=await run(send,'Missing receipt');assert.equal(uncertain.status,'unknown');assert.equal(providerCalls,3);
    const replay=await run(send,'Missing receipt');assert.equal(replay.reason,'write_fenced');assert.equal(providerCalls,3);
    assert.equal(reviewClient.reserve({tool:unsupported,args:args('unsupported'),account:accountId,guard:()=>true}),null);
    const executeCalls=fetchCalls.filter(x=>x.path.endsWith('/execute'));
    assert.equal(executeCalls.length,3);assert.ok(executeCalls.every(x=>x.method==='POST'&&x.body===undefined));
    assert.ok(fetchCalls.some(x=>x.path.endsWith('/status')));
  }finally{await app.close();if(db.databaseName.startsWith('composio_crosslayer_test_'))await db.dropDatabase();await client.close();}
});
