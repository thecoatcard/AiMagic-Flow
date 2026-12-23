'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {makeStore,generateArtifact,downloadHandler,parsePlan,artifactIntent} = require('../chat-artifacts');
const table = {headers:['Topic'],rows:[['Java']]};
const documentPlan = {title:'Java',sections:[{heading:'Basics',paragraphs:['Java basics'],tables:[table]}]};
const samples = {docx:documentPlan,pdf:documentPlan,xlsx:{title:'Java',sheets:[{name:'Notes',...table}]},
 pptx:{title:'Java',theme:'navy',slides:[{title:'Java',body:'Java basics'}]},csv:table,txt:{text:'Java'},json:{data:{topic:'Java'}}};
test('validated file creation, account switch, cancel, save and no replacement', async t=>{
 const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'flow-doc-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 let account='alice';
 const store=makeStore({root,owner:()=>account});
 const win={webContents:{mainFrame:{}},isFocused:()=>true,isVisible:()=>true};
 const event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 for(const [format,sample] of Object.entries(samples)){
  const filename='notes.'+format;
  const stream=async params=>{assert.deepEqual(params.tools,[]);return {text:JSON.stringify({filename,...sample})}};
  const {card}=await generateArtifact({format,stream,store});
  account='bob';assert.equal(await store.read(card.id),null);account='alice';
  const filePath=path.join(root,filename);
  const save=downloadHandler({store,getWindow:()=>win,getGeneration:()=>1,getDownloadsPath:()=>root,showSaveDialog:async()=>({filePath})});
  assert.equal((await save(event,card.id)).ok,true,format);
  assert.equal((await save(event,card.id)).ok,false);
  if(process.env.FLOW_DOC_FIXTURES)await fs.copyFile(filePath,path.join(process.env.FLOW_DOC_FIXTURES,filename),fs.constants.COPYFILE_EXCL);
  assert.equal(await generateArtifact({format,stream,store,signal:AbortSignal.abort()}),null);
 }
 assert.throws(()=>parsePlan('{"filename":"../x.txt","text":"x"}','txt'));
 assert.equal(artifactIntent('Create a spreadsheet in Google Sheets'),null);
 assert.equal(artifactIntent('Make a PDF of Java notes'),'pdf');
});
