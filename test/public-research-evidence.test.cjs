const test=require('node:test'),assert=require('node:assert/strict');
const {publicTopicAllowed,makeResearchEvidence,validateResearchEvidence}=require('../public-research-evidence');
test('strict public topic admission and public evidence cannot be promoted from metadata',()=>{
 for(const value of ['Java release','artificial intelligence','Python 3.13.0 release','renewable energy'])assert.equal(publicTopicAllowed(value),true,value);
 for(const value of ['Aadhaar 1234 5678 9012','employee payroll','private email','UnknownOrganization','Java account 123456','https://private.example'])assert.equal(publicTopicAllowed(value),false,value);
 const raw={kind:'opened_page',url:'https://publisher.example/2026/12/story',title:'Research article',publisher:'Publisher',provider:'fixture',subject:'artificial intelligence',retrievedAt:1,passage:'Published 2026-12-24. Verified statement.',dates:{publication:{day:'2026-12-24',span:'Published 2026-12-24.'}},claims:['Verified statement.']};
 const row=makeResearchEvidence(raw);assert.ok(row);assert.ok(validateResearchEvidence(row));
 assert.equal(makeResearchEvidence({...raw,claims:['Unrelated sentence.']}),null);
 assert.equal(makeResearchEvidence({...raw,kind:'feed_metadata',dates:{event:{day:'2026-12-24',span:'wrong'}}}),null);
 assert.equal(validateResearchEvidence({...row,claims:[{claimId:row.claims[0].claimId,span:'invented'}]}),false);
});
