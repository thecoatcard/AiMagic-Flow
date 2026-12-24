const test=require('node:test'),assert=require('node:assert/strict'),ExcelJS=require('exceljs'),JSZip=require('jszip');
const a=require('../chat-artifacts'),{streamFlowChat}=require('../gateway-client');
const first='You are helping a small SaaS team budget its cloud infrastructure. Use ONLY this hypothetical pricing: compute $0.05 per instance-hour, storage $0.12 per GB-month, database $0.08 per hour, egress $0.09 per GB. For 720 hours compare Basic (2 compute instances, 100 GB storage, 1 database, 250 GB egress) and Growth (4 compute instances, 300 GB storage, 1 database, 800 GB egress). Calculate each component, monthly total, annual total and percent growth from Basic to Growth. Then create a downloadable XLSX with an Inputs sheet, a formula-driven Comparison sheet, and a clear visual chart. Keep currency in USD and show the assumptions. Do not search the web or use connected apps.';
const second='Create a downloadable XLSX workbook using exactly the hypothetical cloud cost inputs and calculations in your previous answer. I need two sheets named Inputs and Comparison, with actual Excel formulas referencing editable input cells, monthly and yearly totals, percentage increase, and an embedded chart comparing the tiers. No web search or connected apps.';
const round=n=>Math.round(n*100)/100;
const basic=[2*720*.05,100*.12,1*720*.08,250*.09].map(round),growth=[4*720*.05,300*.12,1*720*.08,800*.09].map(round);
const basicMonthly=round(basic.reduce((a,b)=>a+b)),growthMonthly=round(growth.reduce((a,b)=>a+b)),basicAnnual=round(basicMonthly*12),growthAnnual=round(growthMonthly*12),percent=round((growthMonthly-basicMonthly)/basicMonthly*100);
const plan={filename:'Cloud-budget.xlsx',title:'Hypothetical USD cloud budget',theme:'teal',sheets:[
 {name:'Inputs',headers:['Assumption','Basic','Growth'],rows:[['USD compute per instance-hour',.05,.05],['USD storage per GB-month',.12,.12],['USD database per hour',.08,.08],['USD egress per GB',.09,.09],['Hours',720,720],['Instances',2,4],['Storage GB',100,300],['Databases',1,1],['Egress GB',250,800]]},
 {name:'Comparison',headers:['Component (USD)','Basic','Growth'],rows:[['Compute',basic[0],growth[0]],['Storage',basic[1],growth[1]],['Database',basic[2],growth[2]],['Egress',basic[3],growth[3]],['Monthly total',basicMonthly,growthMonthly],['Annual total',basicAnnual,growthAnnual],['Percent growth',null,percent]]}
]};
const priorText='Hypothetical USD prices: compute $0.05, storage $0.12, database $0.08, egress $0.09, 720 hours. Basic: 2 instances, 100 GB storage, 1 database, 250 GB egress. Growth: 4 instances, 300 GB storage, 1 database, 800 GB egress. Basic compute $72.00, storage $12.00, database $57.60, egress $22.50; monthly $164.10, annual $1,969.20. Growth compute $144.00, storage $36.00, database $57.60, egress $72.00; monthly $309.60, annual $3,715.20. Increase: 88.67%.';
test('exact staged budget and exact follow-up never select public search/connected app source despite negated web wording',()=>{
 const route=a.routeFiles(first);assert.deepEqual(route.formats,['xlsx']);assert.equal(route.source,'model');assert.equal(route.app,null);assert.equal(route.staged,true);
 const follow=a.routeFiles(second);assert.deepEqual(follow.formats,['xlsx']);assert.equal(follow.source,'history');assert.equal(follow.app,null);
 for(const prompt of ['Calculate 2+2. Then create a downloadable PDF.','Use hypothetical inputs. Do not search the web. Then create a PDF of current values.','Create a PDF from supplied hypothetical current pricing. No web search or connected apps.'])assert.equal(a.routeFiles(prompt).source,'model',prompt);
 assert.ok(a.routeFiles('Create a PDF of my inbox. No web search or connected apps.').error);
 assert.ok(a.routeFiles('Research the official release page. Then create a PDF. Do not search the web.').error);
 assert.ok(a.routeFiles('Send an email to a customer. Then create a PDF.').error);
 assert.equal(a.routeFiles('Explain Java. Then create a script to generate a PDF.'),null);
 assert.equal(a.routeFiles('Explain the phrase "Then create a downloadable PDF" in English.'),null);
});
function gatewayFixture(payload,check){
 return params=>streamFlowChat({...params,gatewayUrl:'https://fixture.example',accessToken:'fixture',fetchImpl:async(_url,opts)=>{
  const body=JSON.parse(opts.body);assert.deepEqual(body.tools,[]);check(body);
  const enc=new TextEncoder(),stream=new ReadableStream({start(c){for(const[event,data] of [['started',{request_id:'fixture'}],['delta',{text:JSON.stringify(payload)}],['completed',{state:'SUCCEEDED'}]])c.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));c.close();}});
  return{ok:true,status:200,body:stream};
 }});
}
async function verifyNative(store,result,exact=false){
 const {bytes}=await store.read(result.card.id),book=new ExcelJS.Workbook();await book.xlsx.load(bytes);
 assert.ok(book.getWorksheet('Inputs'));const comparison=book.getWorksheet('Comparison');
 assert.equal(comparison.getCell('B6').value,164.10);assert.equal(comparison.getCell('C6').value,309.60);
 assert.equal(comparison.getCell('B7').value,1969.20);assert.equal(comparison.getCell('C7').value,3715.20);
 assert.equal(comparison.getCell('C8').value,88.67);
 assert.equal(comparison.getCell('C6').formula,undefined,'literal values are not live formulas');
 if(exact){
  assert.equal(book.worksheets.length,2);assert.equal(comparison.getCell('E1').value,'Retrieved sources');assert.equal(comparison.getCell('E6').value,'Export limitations');
  assert.match(comparison.getCell('F8').value,/static numeric cells/);
  assert.match(comparison.getCell('F9').value,/no embedded Excel chart/);
 }else{
  const disclosure=book.getWorksheet('Export limitations');
  assert.match(disclosure.getCell('B2').value,/static numeric cells/);
  assert.match(disclosure.getCell('B3').value,/no embedded Excel chart/);
 }
 const zip=await JSZip.loadAsync(bytes);assert.ok(!Object.keys(zip.files).some(x=>/^xl\/charts\//.test(x)));
}
test('exact staged calculation preserves original hypothetical inputs, creates real native XLSX and discloses unsupported formulas/chart',async()=>{
 const route=a.routeFiles(first),store=a.makeStore({owner:()=> 'fixture'});
 assert.equal(basicMonthly,164.10);assert.equal(growthMonthly,309.60);assert.equal(percent,88.67);
 const result=await a.generateArtifact({format:route.formats[0],prompt:first,store:{create:(raw,format,opts)=>store.create(a.annotateArtifactLimitations(raw,format,first),format,opts)},stream:gatewayFixture(plan,body=>{
  assert.equal(body.input.text,first);assert.match(body.input.systemInstruction,/bounded structured formulas/);assert.match(body.input.systemInstruction,/native column\/bar\/line charts/);
 })});
 await verifyNative(store,result);
});
test('no-search prior-answer workbook receives only the real calculations and rejects substituted web numbers',async()=>{
 const route=a.routeFiles(second),evidence=a.historyArtifactEvidence([{role:'user',text:first},{role:'model',text:priorText}]);
 const grounded=structuredClone(plan);grounded.sheets[0].rows.push(['Prior calculation [S1]',null,null]);
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateHistoryArtifact({format:route.formats[0],prompt:second,evidence,synthesize:route.synthesize,store:{create:(raw,format,opts)=>{
  a.validateExactHistoryWorkbook(raw,second,evidence);
  return store.create(a.annotateArtifactLimitations(raw,format,second),format,opts);
 }},stream:gatewayFixture(grounded,body=>{
  const request=JSON.parse(body.input.text);assert.equal(request.sourceData.length,1);assert.equal(request.sourceData[0].text,priorText);
  assert.doesNotMatch(JSON.stringify(request.sourceData),/1500|2200/);assert.deepEqual(body.input.history||[],[]);
 })});
 await verifyNative(store,result,true);
 const bad=structuredClone(grounded);bad.sheets[1].rows[4]=['Monthly total',1500,2200];
 assert.throws(()=>a.validateExactHistoryWorkbook(JSON.stringify(bad),second,evidence),{code:'FLOW_ARTIFACT_EVIDENCE_INVALID'});
});
