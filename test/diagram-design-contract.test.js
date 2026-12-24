'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {explicitFlowchartAnswer,repairCompletedVisual}=require('../chat-visual-regeneration');
const {parseDiagramSpec,renderDiagramSpec}=require('../chat-diagram-spec');
const {validateSvg}=require('../chat-asset-download');
const exact='Create a four-box horizontal SVG flowchart: Start \u2192 Validate \u2192 Ship \u2192 Done. Use a cream, burgundy and olive color theme, with readable labels and balanced margins. Render it inline in chat and provide the downloadable SVG, not source code.';
test('reported flowchart request produces real horizontal custom-palette nodes and arrows',()=>{
 const answer=explicitFlowchartAnswer(exact);assert.ok(answer);
 const raw=JSON.parse(answer.split('\n')[1]),graph=parseDiagramSpec(raw),svg=renderDiagramSpec(raw);
 assert.equal(graph.orientation,'horizontal');assert.deepEqual(graph.palette,{surface:'#fffdd0',primary:'#800020',terminal:'#808000'});
 assert.deepEqual(raw.nodes.map(n=>n.label),['Start','Validate','Ship','Done']);assert.equal(raw.edges.length,3);
 assert.ok(validateSvg(svg));
 const rects=[...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="224" height="86"[^>]*fill="(#[a-f0-9]+)"/g)];
 assert.equal(rects.length,4);assert.equal(new Set(rects.map(r=>r[2])).size,1);assert.deepEqual(rects.map(r=>Number(r[1])),[42,356,670,984]);
 assert.deepEqual(rects.map(r=>r[3]),['#808000','#800020','#800020','#808000']);
 assert.equal(explicitFlowchartAnswer(exact.replace('olive','mysterious-color')),null);
 assert.equal(explicitFlowchartAnswer(exact+' Email this file to my colleague.'),null);
 const custom=explicitFlowchartAnswer(exact.replace('cream, burgundy and olive','#f8f4ed, #114477 and #aa3311'));
 assert.deepEqual(JSON.parse(custom.split('\n')[1]).palette,{surface:'#f8f4ed',primary:'#114477',terminal:'#aa3311'});
});
test('known presentation constraints repair valid semantic graph without provider calls or changed relationships',async()=>{
 const spec={type:'diagram',title:'Review process',nodes:[{id:'first',label:'Alpha',role:'primary'},{id:'last',label:'Beta',role:'terminal'}],edges:[{from:'first',to:'last',label:'Checks'}]};
 const answer='```flow-svg\n'+JSON.stringify(spec)+'\n```';
 const request='Explain a horizontal SVG diagram of the review process. Use a cream, burgundy and olive palette.';
 const result=await repairCompletedVisual({answer,request,auth:{},stream:async()=>{throw Error('must not call provider')}});
 assert.equal(result.recovered,true);
 const repaired=JSON.parse(result.text.split('\n')[1]);assert.deepEqual(repaired.nodes,spec.nodes);assert.deepEqual(repaired.edges,spec.edges);
 assert.equal(repaired.orientation,'horizontal');assert.deepEqual(repaired.palette,{surface:'#fffdd0',primary:'#800020',terminal:'#808000'});
});
test('complete captured hierarchy multiline labels render; controls, unsafe colors and geometry remain rejected',()=>{
 const rows=[['object','java.lang.Object\n(Root Class)','terminal'],['collection_iface','Collection<E>\n(Interface)','primary'],['map_iface','Map<K,V>\n(Interface)','primary'],['list_iface','List<E>\n(Interface)','primary'],['set_iface','Set<E>\n(Interface)','primary'],['queue_iface','Queue<E>\n(Interface)','primary'],['arraylist','ArrayList<E>\n(Class)','storage'],['hashset','HashSet<E>\n(Class)','storage'],['hashmap','HashMap<K,V>\n(Class)','storage']];
 const pairs=[['object','collection_iface','extends/root'],['object','map_iface','extends/root'],['collection_iface','list_iface','subinterface'],['collection_iface','set_iface','subinterface'],['collection_iface','queue_iface','subinterface'],['list_iface','arraylist','implements'],['set_iface','hashset','implements'],['map_iface','hashmap','implements']];
 // Captured shape: grammar regression, not an endorsement of Java relationship claims.
 const spec={type:'diagram',title:'Java Class and Interface Hierarchy',nodes:rows.map(([id,label,role])=>({id,label,role})),edges:pairs.map(([from,to,label])=>({from,to,label})),legend:[{role:'terminal',label:'Root Class'},{role:'primary',label:'Core Interface'},{role:'storage',label:'Concrete Implementation'}]};
 const parsed=parseDiagramSpec(spec),svg=renderDiagramSpec(spec);assert.ok(parsed);assert.ok(validateSvg(svg));assert.match(svg,/Collection&lt;E&gt;/);assert.match(svg,/Map&lt;K,V&gt;/);assert.match(svg,/\(Interface\)/);
 assert.equal((svg.match(/<polygon /g)||[]).length,8);assert.equal((svg.match(/<rect [^>]*rx="12"/g)||[]).length,9);
 for(const bad of ['A\n\nB','A\tB','A\rB','A\u0000B','A\nB\nC\nD'])assert.equal(renderDiagramSpec({...spec,nodes:[{...spec.nodes[0],label:bad},...spec.nodes.slice(1)]}),null);
 for(const palette of [{surface:'#ffffff',primary:'url(https://evil.test)',terminal:'#123456'},{surface:'#ffffff',primary:'#123456',terminal:'#000000',style:'whatever'},{surface:'#fff',primary:'#123456',terminal:'#000000'},{surface:'#ffffff'}])assert.equal(renderDiagramSpec({...spec,palette}),null);
 assert.equal(renderDiagramSpec({...spec,orientation:'rotate(45)'}),null);
});
