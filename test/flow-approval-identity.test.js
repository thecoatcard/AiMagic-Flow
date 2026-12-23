'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {flowConsentKey,flowConsentUnavailableReason}=require('../flow-approval-identity');
const {verifyFlowOtpAndLogin,refreshFlowSession}=require('../gateway-client');
const now=Date.now(),email='fixture@example.invalid',id='a'.repeat(24),baseUrl='https://gateway.invalid',installationId='flow-fixture-installation';
function token(over={},header={alg:'HS256',typ:'JWT'}){const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');return enc(header)+'.'+enc({typ:'gateway_access_v2',aud:'gateway',product:'flow',installation_id:installationId,email,account_id:id,exp:Math.floor(now/1000)+900,...over})+'.fixtureSignature';}
function session(over={}){return {baseUrl,email,installationId,accessToken:token(),user:{email,role:'user',plan:'free'},...over};}
test('actual OTP installation and rotated refresh response shape retains stable consent identity despite no user ID',async()=>{
 const nextToken=token({exp:Math.floor(now/1000)+1800});
 const response=data=>new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
 const payload={installation_id:installationId,access_token:token(),refresh_token:'fixture-refresh',access_expires_in:900,user:{email,role:'user',plan:'free'},product:'flow'};
 const fresh=await verifyFlowOtpAndLogin({gatewayUrl:baseUrl,email,otp:'fixture',fetchImpl:async url=>url.endsWith('/auth/verify')?response({token:'fixture-legacy',user:{email}}):response(payload)});
 assert.equal(fresh.user.id,undefined);assert.equal(fresh.user._id,undefined);
 const auth=session({accessToken:fresh.accessToken,user:fresh.user});const key=flowConsentKey(auth,true,now);assert.equal(key,JSON.stringify([baseUrl,id]));
 const refreshed=await refreshFlowSession({gatewayUrl:baseUrl,installationId,refreshToken:'fixture-refresh',fetchImpl:async()=>response({...payload,access_token:nextToken,refresh_token:'fixture-refresh-2'})});
 assert.equal(flowConsentKey({...auth,accessToken:refreshed.accessToken,user:refreshed.user},true,now),key);
 assert.notEqual(flowConsentKey(session({accessToken:token({account_id:'b'.repeat(24)})}),true,now),key,'retired/recreated account with same email never inherits preference');
 assert.notEqual(flowConsentKey(session({baseUrl:'https://other.invalid'}),true,now),key);
});
test('no missing, malformed, expired, cross-product, mismatched installation or account claim is accepted',()=>{
 for(const auth of [session({accessToken:'opaque'}),session({accessToken:token({account_id:undefined})}),session({accessToken:token({account_id:''})}),session({accessToken:token({account_id:'../other'})}),session({accessToken:token({exp:Math.floor(now/1000)-1})}),session({accessToken:token({exp:'2099999999'})}),session({accessToken:token({product:'coatcard'})}),session({accessToken:token({typ:'legacy'})}),session({accessToken:token({aud:'foreign'})}),session({accessToken:token({installation_id:'different'})}),session({accessToken:token({email:'other@example.invalid'})}),session({user:{email:'other@example.invalid',id}}),session({accessToken:token({}, {alg:'none'})}),session({accessToken:token().slice(0,-16)})])assert.equal(flowConsentKey(auth,true,now),'');
 assert.equal(flowConsentKey(session(),false,now),'');
});
test('precise unavailable reasons distinguish sign-in, gate, identity and storage',()=>{
 const good={signedIn:true,appsEnabled:true,consentKey:'fixture',secureStorageAvailable:true};
 for(const [patch,reason] of [[{signedIn:false},'sign_in_required'],[{appsEnabled:false},'apps_disabled'],[{consentKey:''},'account_identity_required'],[{secureStorageAvailable:false},'secure_storage_unavailable'],[{},null]])assert.equal(flowConsentUnavailableReason({...good,...patch}),reason);
});
