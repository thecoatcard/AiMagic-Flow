'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{createOwnerSession}=require('../flow-owner-session');
test('actual main engine gateway config captures exact owner and refreshes once without forwarding to a switched account',async()=>{
 const source=fs.readFileSync(require.resolve('../main.js'),'utf8');const part=source.slice(source.indexOf('function getGatewayAuth()'),source.indexOf('function normalizeUsage('));
 let identity={issuer:'https://fixture.invalid',accountId:'A',installationId:'device-A'},gen=1,signingOut=false,release,refreshed=0,fetches=0;
 const engineOwnerSession=createOwnerSession({identity:()=>identity}),a=engineOwnerSession.sync(),gatewayAuth={baseUrl:identity.issuer,installationId:identity.installationId,accessToken:'token-A'},sessionGuard={current:()=>gen,isCurrent:g=>g===gen};
 const refreshGatewayAccessToken=lease=>{assert.equal(lease,a);refreshed++;return new Promise(resolve=>release=resolve);};const scope={engineOwnerSession,gatewayAuth,sessionGuard,signingOut,refreshGatewayAccessToken,hasGatewayAuth:()=>true,SIGN_IN_REQUIRED_MSG:'Sign in',fetch:async()=>{fetches++;return {status:401};}};
 const api=Function(...Object.keys(scope),part+'\nreturn {getGatewayAuth,getEngineGatewayConfig,requireSignedInGatewayAuth};')(...Object.values(scope));const auth=api.getGatewayAuth(),config=api.getEngineGatewayConfig();assert.equal(config.getAccessToken(),'token-A');assert.equal(await config.onUnauthorizedRefresh(null),null);assert.equal(refreshed,0);
 assert.equal((await config.fetch('https://fixture.invalid',{})).status,401);assert.equal(fetches,1);assert.equal(refreshed,0);
 const pending=auth.onUnauthorizedRefresh('token-A');assert.equal(refreshed,1);gen++;engineOwnerSession.revoke();identity={...identity,accountId:'B',installationId:'device-B'};engineOwnerSession.sync();gatewayAuth.accessToken='token-B';release('token-A-rotated');assert.equal(await pending,null);assert.equal(config.getAccessToken(),'');assert.equal(config.isCurrent(),false);assert.equal(await auth.onUnauthorizedRefresh('token-A'),null);assert.equal(refreshed,1);
 const b=api.getGatewayAuth();assert.equal(b.accessToken,'token-B');gatewayAuth.accessToken='token-B-rotated';assert.equal(await b.onUnauthorizedRefresh('token-B'),'token-B-rotated');assert.equal(refreshed,1);
});
