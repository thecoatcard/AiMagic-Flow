'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chatFailureMessage}=require('../chat-error-policy');
test('unresolved text chat reports missing confirmation, not internal state',()=>{
  const result=chatFailureMessage({code:'OUTCOME_UNKNOWN',state:'UNRESOLVED'},'Raw technical message');
  assert.equal(result.retrySafe,true);
  assert.match(result.message,/complete answer/);
  assert.doesNotMatch(result.message,/UNRESOLVED|Request state/);
});
test('never encourages replay of pending or potentially completed app writes',()=>{
  assert.equal(chatFailureMessage({code:'REQUEST_PENDING'},'raw').retrySafe,false);
  const result=chatFailureMessage({code:'OUTCOME_UNKNOWN'},'raw',true);
  assert.equal(result.retrySafe,false);
  assert.match(result.message,/Check the earlier app actions/);
  assert.equal(chatFailureMessage({code:'TIMEOUT'},'raw',true).retrySafe,false);
});
test('other actionable failures preserve their original explanation',()=>{
  assert.deepEqual(chatFailureMessage({code:'QUOTA_EXCEEDED'},'Quota exceeded'), {message:'Quota exceeded',retrySafe:true});
  assert.match(chatFailureMessage({code:'GATEWAY_START_TIMEOUT'},'raw').message,/too long/);
});
test('stopping an already dispatched external action retains a caution instead of allowing easy replay',()=>{
  const result=chatFailureMessage({code:'REQUEST_CANCELLED'},'Stopped before confirmation.',true);
  assert.equal(result.retrySafe,false);
  assert.match(result.message,/Check the earlier app actions/);
  const main=require('node:fs').readFileSync(require.resolve('../main.js'),'utf8');
  assert.match(main,/\(controller\.signal\.aborted \|\| response\.aborted\) && potentialWrite/);
  assert.match(main,/e\.name === 'AbortError'\) \{\s*if \(potentialWrite\)/);
});