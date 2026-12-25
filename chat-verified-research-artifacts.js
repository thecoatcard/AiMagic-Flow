'use strict';
const {createHash}=require('node:crypto');
const {parsePlan,renderBuffer}=require('./chat-artifacts');
const {artifactRequirements}=require('./artifact-requirements');
const {applyArtifactTheme,DEFAULT_THEME}=require('./chat-artifact-palettes');
const {validateArtifactBytes,extractGeneratedPdfText}=require('./artifact-native-validation');
const FORMATS=new Set(['pdf','docx','pptx','txt','json','xlsx']);
const fail=(code='FLOW_RESEARCH_EVIDENCE_UNAVAILABLE')=>Object.assign(Error('Verified research evidence could not be published in the requested format.'),{code});
const check=(ok,code)=>{if(!ok)throw fail(code);};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const roleLabel={publication:'Publication',event:'Event',updated:'Updated'};
const citation=(i,j)=>j===undefined?'[S'+(i+1)+']':'[S'+(i+1)+':C'+(j+1)+']';
function coverageText(packet){const c=packet.coverage;return 'Requested '+c.requested+' sources; verified '+c.verified+'; missing '+c.missing+'.'+(c.missing?' Partial coverage: unverified sources were excluded.':' All requested sources verified.');}
function metadata(source,index){return [citation(index)+' '+source.title,'Publisher: '+source.publisher,...Object.entries(source.dates).map(([role,date])=>roleLabel[role]+': '+date.day),'Source URL: '+source.canonicalUrl];}
function claimText(claim,index,j){return citation(index,j)+' '+claim.span;}
function sourceSections(packet,docx,req){
 const out=[{heading:'Research coverage',paragraphs:[coverageText(packet),'Only literal excerpts from opened, policy-approved source pages are reproduced; this is not a full source audit or an independently inferred analysis.',...(docx&&req.length?['Requested DOCX pagination is not verified by this renderer.']:[])]}];
 for(const [i,s] of packet.sources.entries())out.push({heading:citation(i)+' Verified source',paragraphs:[...metadata(s,i),...Object.entries(s.dates).map(([role,d])=>roleLabel[role]+' source span: '+d.span),...s.claims.map((c,j)=>claimText(c,i,j))]});
 return out;
}
function safeCell(value){check(typeof value==='number'||typeof value==='string'&&!/^\s*[=+\-@\t\r]/.test(value),'FLOW_RESEARCH_UNSAFE_CELL');return value;}
function workbook(packet,req){
 const count=req.length?.min??2;check(count>=1&&count<=3,'FLOW_RESEARCH_EXACT_COUNT');
 const sourceHeaders=['Reference','Title','Publisher','URL','Publication','Event','Updated'];
 const sourceRows=packet.sources.map((s,i)=>[citation(i),s.title,s.publisher,s.canonicalUrl,s.dates.publication?.day||'',s.dates.event?.day||'',s.dates.updated?.day||'']);
 const claimRows=packet.sources.flatMap((s,i)=>s.claims.map((c,j)=>[citation(i,j),c.span]));
 const combined=packet.sources.flatMap((s,i)=>s.claims.map((c,j)=>[...sourceRows[i],citation(i,j),c.span,coverageText(packet)]));
 const coverage={name:'Coverage',headers:['Requested','Verified','Missing','Status','Coverage statement'],rows:[[packet.coverage.requested,packet.coverage.verified,packet.coverage.missing,packet.coverage.reason,coverageText(packet)]]};
 const sheets=count===1?[{name:'Verified evidence',headers:[...sourceHeaders,'Claim citation','Literal claim','Coverage'],rows:combined}]:count===2?[{name:'Verified evidence',headers:[...sourceHeaders,'Claim citation','Literal claim','Coverage'],rows:combined},coverage]:[{name:'Sources',headers:sourceHeaders,rows:sourceRows},{name:'Claims',headers:['Claim citation','Literal claim'],rows:claimRows},coverage];
 return sheets.map(sheet=>({...sheet,rows:sheet.rows.map(row=>row.map(safeCell))}));
}
function pptPlan(packet,req){
 const content=[];
 for(const [i,s] of packet.sources.entries()){
  const dates=Object.entries(s.dates).map(([role,d])=>roleLabel[role]+': '+d.day).join(' | ');
  const label=citation(i),fullTitle=s.title.length<=75?s.title:'Verified source '+label;
  for(const [j,claim] of s.claims.entries()){
   const body=claimText(claim,i,j),bullets=[label+' Publisher: '+s.publisher,dates||'No exact date asserted.',s.canonicalUrl];
   if(fullTitle!==s.title)bullets.unshift(s.title);
   check(body.length<=230&&fullTitle.length<=75&&bullets.length<=4&&bullets.every(x=>x.length<=150),'FLOW_RESEARCH_EXACT_COUNT');
   content.push({title:fullTitle,body,bullets,notes:[claim.claimId,...Object.entries(s.dates).map(([role,d])=>roleLabel[role]+' source span: '+d.span)].join('\n')});
  }
 }
 const refs=packet.sources.map((s,i)=>citation(i)+' '+s.publisher+' | '+Object.entries(s.dates).map(([role,d])=>roleLabel[role]+' '+d.day).join(' | ')+' | '+s.canonicalUrl);
 check(refs.every(x=>x.length<=150),'FLOW_RESEARCH_EXACT_COUNT');
 const appendix=[];for(let i=0;i<refs.length;i+=4)appendix.push({title:'Sources and coverage'+(i?' '+(i/4+1):''),body:coverageText(packet),bullets:refs.slice(i,i+4)});
 const base=[...content,...appendix],overview={title:'Verified public research',body:coverageText(packet),bullets:['Literal opened source excerpts; no inferred or invented claims.']};
 let slides=req.length?base.length>=req.length.min&&base.length<=req.length.max?base:base.length+1>=req.length.min&&base.length+1<=req.length.max?[overview,...base]:null:[overview,...base];
 check(slides&&slides.length<=40,'FLOW_RESEARCH_EXACT_COUNT');return slides;
}
function noJsonHooks(){check(!Object.getOwnPropertyDescriptor(Array.prototype,'toJSON')&&!Object.getOwnPropertyDescriptor(Object.prototype,'toJSON'),'FLOW_RESEARCH_EVIDENCE_INVALID');}
function construct(packet,format,prompt,requirements){
 const filename='Verified Public Research.'+format,title='Verified research: '+packet.scope.publicTopic;let plan;
 if(format==='pdf'||format==='docx')plan={filename,title,sections:sourceSections(packet,format==='docx',requirements)};
 else if(format==='txt')plan={filename,text:sourceSections(packet,false,requirements).map(s=>s.heading+'\n'+s.paragraphs.join('\n')).join('\n\n')};
 else if(format==='json')plan={filename,data:{schema:packet.schema,coverage:packet.coverage,coverageText:coverageText(packet),sources:packet.sources.map((s,i)=>({citation:citation(i),...s,claims:s.claims.map((c,j)=>({citation:citation(i,j),...c}))}))}};
 else if(format==='xlsx')plan={filename,title,sheets:workbook(packet,requirements)};
 else if(format==='pptx')plan={filename,title,theme:DEFAULT_THEME,slides:pptPlan(packet,requirements)};
 else throw fail('FLOW_RESEARCH_FORMAT_UNSUPPORTED');
 return applyArtifactTheme(plan,format,prompt);
}
function visibleStrings(plan,format){
 const strings=[];function walk(v){if(typeof v==='string')strings.push(v);else if(Array.isArray(v))v.forEach(walk);else if(v&&typeof v==='object')Object.entries(v).forEach(([k,value])=>{if(k!=='notes')walk(value);});}
 walk(plan);return strings;
}
function proveVisible(plan,packet,format){
 const text=visibleStrings(plan,format),has=value=>text.some(row=>row.includes(value));
 // JSON carries typed role names/day values; XLSX carries role-specific
 // columns and literal values rather than a prose date label.
 check(has(coverageText(packet))||format==='json'&&has(packet.coverage.reason),'FLOW_RESEARCH_EVIDENCE_INVALID');
 for(const [i,s] of packet.sources.entries()){
  check(has(s.publisher)&&has(s.canonicalUrl)&&has(citation(i)),'FLOW_RESEARCH_EVIDENCE_INVALID');
  for(const [role,date] of Object.entries(s.dates))check(has(date.day)&&(format==='json'||format==='xlsx'||has(roleLabel[role])),'FLOW_RESEARCH_EVIDENCE_INVALID');
  for(const [j,c] of s.claims.entries())check(has(c.span)&&has(citation(i,j)),'FLOW_RESEARCH_EVIDENCE_INVALID');
 }
 return true;
}
function proveNativeContent(bytes,format,plan,expectedPdfRuns){
 if(format==='txt'||format==='json'){
  noJsonHooks();const expected=Buffer.from(format==='txt'?plan.text:JSON.stringify(plan.data,null,2)+'\n','utf8');
  check(bytes.equals(expected),'FLOW_RESEARCH_EVIDENCE_INVALID');
 }else if(format==='pdf'){
  const pages=extractGeneratedPdfText(bytes);
  // The native renderer knows the exact wrap, font-run and page boundaries.
  // Compare extracted glyph text with its independently rendered in-memory
  // reference, preserving every space and exact run positioning. Neither
  // normalization nor PDF ActualText metadata can substitute for these runs.
  check(Array.isArray(expectedPdfRuns)&&pages.length===expectedPdfRuns.length,'FLOW_RESEARCH_EVIDENCE_INVALID');
  for(const [i,runs] of pages.entries()){
   const expected=expectedPdfRuns[i];check(runs.length===expected.length,'FLOW_RESEARCH_EVIDENCE_INVALID');
   for(const [j,run] of runs.entries()){const want=expected[j];check(run.text===want.text&&run.x===want.x&&run.y===want.y&&run.size===want.size,'FLOW_RESEARCH_EVIDENCE_INVALID');}
  }
 }
 // Office native validation already compares actual XML/editable cells to plan.
}
async function renderVerifiedResearchArtifact({session,packet,format,prompt='',store,signal}){
 check(FORMATS.has(format)&&typeof prompt==='string'&&typeof session?.verifyPacket==='function'&&typeof session.claimFormat==='function'&&typeof store?.create==='function'&&typeof store?.read==='function'&&typeof store?.receipt==='function'&&typeof store?.reservePublication==='function','FLOW_RESEARCH_FORMAT_UNSUPPORTED');
 let proof=session.verifyPacket(packet);check(proof&&!signal?.aborted);
 const req=artifactRequirements({format,prompt,source:'public'});
 noJsonHooks();const raw=construct(packet,format,prompt,req),plan=parsePlan(JSON.stringify(raw),format,{trustedPalette:true});
 proveVisible(plan,packet,format);
 noJsonHooks();const planDigest=sha(Buffer.from(JSON.stringify(plan),'utf8'));
 proof=session.claimFormat(packet,format);check(proof&&!signal?.aborted);
 const targetPages=format==='pdf'&&req.length?[req.length.min,req.length.max]:undefined;
 // The reference is bounded local computation only: no second publication,
 // file reservation, model, or provider dispatch. Fail closed before storage
 // if this generated PDF profile cannot be read back exactly.
 const expectedPdfRuns=format==='pdf'?extractGeneratedPdfText(await renderBuffer(plan,format,{targetPages})):null;
 if(expectedPdfRuns){
  // Secondary coverage check ensures even the reference did not omit content.
  // This is NOT text equivalence: actual runs must still compare exactly below.
  const compact=text=>text.replace(/\s+/gu,''),body=[];
  for(const [i,page] of expectedPdfRuns.entries()){
   const runs=page.map(run=>run.text);
   check(runs.length>=3&&compact(runs.pop())===compact((i+1)+' / '+expectedPdfRuns.length)&&compact(runs.pop())===compact(plan.title),'FLOW_RESEARCH_EVIDENCE_INVALID');
   body.push(...runs);
  }
  check(compact(body.join(''))===compact([plan.title,...plan.sections.flatMap(section=>[section.heading,...section.paragraphs])].join('')),'FLOW_RESEARCH_EVIDENCE_INVALID');
 }
 check(session.verifyPacket(packet)&&!signal?.aborted);
 const publication=store.reservePublication();check(publication?.id&&session.verifyPacket(packet)&&!signal?.aborted);
 let card;
 try{noJsonHooks();card=await store.create(JSON.stringify(plan),format,{signal,requirements:req,publication,...(targetPages&&{targetPages})});}catch(error){throw error;}
 check(card?.id===publication.id&&card.format===format&&session.verifyPacket(packet)&&!signal?.aborted,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 const stored=await store.read(card.id);check(session.verifyPacket(packet)&&!signal?.aborted&&stored?.card?.id===card.id&&Buffer.isBuffer(stored.bytes)&&stored.planDigest===planDigest&&stored.requirementsDigest===req.digest,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 const native=validateArtifactBytes(stored.bytes,format,plan),sha256=sha(stored.bytes);
 proveNativeContent(stored.bytes,format,plan,expectedPdfRuns);
 check(native.sha256===sha256&&stored.validation?.sha256===sha256&&stored.card.bytes===stored.bytes.length,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 if(format==='pdf'&&targetPages)check(native.pageCount>=targetPages[0]&&native.pageCount<=targetPages[1],'FLOW_RESEARCH_EXACT_COUNT');
 if(format==='pptx')check(native.slideCount===plan.slides.length,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 if(format==='xlsx')check(native.sheetCount===plan.sheets.length&&native.formulaCount===0&&native.chartCount===0,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 const receipt=store.receipt(card.id,{sha256,planDigest,requirementsDigest:req.digest,manifestDigest:stored.manifestDigest});
 check(receipt?.artifactId===card.id&&receipt.format===format&&receipt.sha256===sha256&&receipt.planDigest===planDigest&&receipt.requirementsDigest===req.digest&&receipt.manifestDigest===stored.manifestDigest&&session.verifyPacket(packet)&&!signal?.aborted,'FLOW_RESEARCH_PUBLICATION_UNCONFIRMED');
 return {card:stored.card,receipt,packetDigest:proof.packetDigest,coverage:packet.coverage,status:packet.coverage.missing?'partial':'complete',format};
}
module.exports={renderVerifiedResearchArtifact};
