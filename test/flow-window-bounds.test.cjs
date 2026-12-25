'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const mainPath=path.join(__dirname,'../main.js'),modulePath=path.join(__dirname,'../flow-window-bounds.js');
const monitors=[{x:0,y:0,width:1920,height:1080},{x:-1600,y:-200,width:1600,height:900},{x:1920,y:100,width:1280,height:720},{x:-400,y:1080,width:640,height:400}];
// Characterization oracle: exact arithmetic from baseline fad40dcd main.js,
// captured before extraction. Do not normalize its coercion or rounding.
function oldDefault({workArea}){
 const width=Math.min(workArea.width,Math.max(720,Math.min(940,workArea.width-40)));
 const height=Math.min(workArea.height,Math.max(500,Math.min(680,workArea.height-40)));
 return {width,height,x:workArea.x+Math.round((workArea.width-width)/2),y:workArea.y+Math.round((workArea.height-height)/2)};
}
function oldClamp(b,screen){
 const width=Math.max(720,Math.round(Number(b.width)||940));
 const height=Math.max(500,Math.round(Number(b.height)||680));
 const center={x:Math.round((b.x??0)+width/2),y:Math.round((b.y??0)+height/2)};
 const {workArea}=screen.getDisplayNearestPoint(center);
 const w=Math.min(width,workArea.width),h=Math.min(height,workArea.height);
 const x=Math.min(Math.max(Math.round(b.x??workArea.x+workArea.width-w-24),workArea.x),workArea.x+workArea.width-w);
 const y=Math.min(Math.max(Math.round(b.y??workArea.y+70),workArea.y),workArea.y+workArea.height-h);
 return {x,y,width:w,height:h};
}
const fixtures=[
 {x:500,y:200,width:800,height:550},{x:-1700.4,y:-250.8,width:1200.8,height:700.4},
 {x:9000,y:9999,width:300,height:200},{x:1800,y:-100,width:1111,height:500},
 {x:0,y:0},{x:2,y:3,width:'800.5',height:'510.5'},{x:-10,y:-20,width:-3,height:0},
 {x:NaN,y:Infinity,width:Infinity,height:null},{width:null,height:''},{x:null,y:null,width:false,height:'invalid'},
 {x:1,y:2,width:2.5,height:2.5}
];
function screenFixture(area,calls,{nearestError=null}={}){
 return {getPrimaryDisplay(){calls.push(['primary']);return {workArea:area};},getDisplayNearestPoint(point){calls.push(['nearest',Object.fromEntries(Object.entries(point))]);if(nearestError)throw nearestError;return {workArea:area};}};
}
const own=value=>Object.fromEntries(Object.entries(value));
function mainFunctions({area=monitors[0],raw,readError,nearestError}={}){
 const calls=[],source=fs.readFileSync(mainPath,'utf8');
 const section=source.slice(source.indexOf('function getDefaultBounds()'),source.indexOf('function saveWindowBounds()'));
 assert.ok(section.includes('function loadWindowBounds()'));
 // The baseline has inline arithmetic; the extracted version receives the
 // imported pure helpers through exactly the production wrapper names.
 const helpers=fs.existsSync(modulePath)?require(modulePath):{};
 const context=vm.createContext({...helpers,screen:screenFixture(area,calls,{nearestError}),fs:{readFileSync(file,encoding){calls.push(['read',file,encoding]);if(readError)throw readError;return raw;}},boundsFile:()=> 'fixture-only-bounds.json'});
 vm.runInContext(section,context);
 return {calls,defaultBounds:()=>own(context.getDefaultBounds()),clamp:b=>own(context.clampBoundsToWorkArea(b)),load:()=>own(context.loadWindowBounds())};
}
test('actual main defaults, persisted geometry and invalid-cache fallback keep exact baseline behavior',()=>{
 assert.deepEqual(mainFunctions().defaultBounds(),{width:940,height:680,x:490,y:200});
 assert.deepEqual(mainFunctions({area:{x:-800,y:-50,width:800,height:600}}).defaultBounds(),{width:760,height:560,x:-780,y:-30});
 assert.deepEqual(mainFunctions({area:monitors[3]}).defaultBounds(),{width:640,height:400,x:-400,y:1080});
 for(const area of monitors){
  for(const b of fixtures){
   const expected=[],actual=mainFunctions({area});
   assert.deepEqual(actual.clamp(b),oldClamp(b,screenFixture(area,expected)));
   assert.deepEqual(actual.calls,expected);
  }
  for(const raw of [undefined,'','{}','null','[]','{"x":"1","y":2}','{"x":null,"y":2}','{"x":2}','bad json']){
   const main=mainFunctions({area,raw});
   assert.deepEqual(main.load(),oldDefault({workArea:area}));assert.deepEqual(main.calls,[['read','fixture-only-bounds.json','utf8'],['primary']]);
  }
  const readFailure=mainFunctions({area,readError:new Error('fixture read failure')});assert.deepEqual(readFailure.load(),oldDefault({workArea:area}));
  for(const b of [{x:-1200,y:-400},{x:8000,y:8000,width:'720.5',height:'500.5'},{x:0,y:0,width:'bad',height:null}]){
   const raw=JSON.stringify(b),actual=mainFunctions({area,raw}),calls=[];
   assert.deepEqual(actual.load(),oldClamp(b,screenFixture(area,calls)));
   assert.deepEqual(actual.calls,[['read','fixture-only-bounds.json','utf8'],...calls]);
  }
  let fallback=mainFunctions({area,raw:'{"x":0,"y":0}',nearestError:new Error('fixture display unavailable')});
  assert.deepEqual(fallback.load(),oldDefault({workArea:area}));
  assert.throws(()=>fallback.clamp(null),{name:'TypeError'});
 }
});
test('extracted pure bounds contract exactly matches original and calls nearest only once with the unclamped rounded center',()=>{
 const {defaultWindowBounds,clampWindowBounds}=require(modulePath);
 for(const area of monitors){
  assert.deepEqual(defaultWindowBounds(area),oldDefault({workArea:area}));
  for(const b of fixtures){
   const calls=[],expected=[];
   const actual=clampWindowBounds(b,point=>{calls.push(['nearest',point]);return area;});
   assert.deepEqual(actual,oldClamp(b,screenFixture(area,expected)));
   assert.deepEqual(calls,expected);
  }
 }
 const b={x:-1700.4,y:-250.8,width:1200.8,height:700.4},points=[];
 assert.deepEqual(clampWindowBounds(b,p=>{points.push(p);return monitors[1];}),{x:-1600,y:-200,width:1201,height:700});
 assert.deepEqual(points,[{x:-1100,y:99}]);
 const error=new Error('nearest fixture refused');assert.throws(()=>clampWindowBounds({x:0,y:0},()=>{throw error;}),e=>e===error);
 assert.throws(()=>clampWindowBounds(null,()=>monitors[0]),{name:'TypeError'});
});
test('nearest lookup selects among negative and offset synthetic monitors without moving the rounding policy',()=>{
 const {clampWindowBounds}=require(modulePath);
 const nearest=point=>monitors.reduce((best,area)=>{
  const dx=Math.max(area.x-point.x,0,point.x-(area.x+area.width));
  const dy=Math.max(area.y-point.y,0,point.y-(area.y+area.height));
  const distance=dx*dx+dy*dy;return !best||distance<best.distance?{area,distance}:best;
 },null).area;
 for(const b of [{x:-1800,y:-400,width:1500,height:800},{x:1850,y:0,width:900,height:700},{x:-500,y:1100,width:720,height:500},{x:0,y:0,width:9999,height:9999}]){
  const centers=[],actual=clampWindowBounds(b,point=>{centers.push(point);return nearest(point);});
  assert.deepEqual(actual,oldClamp(b,{getDisplayNearestPoint:point=>({workArea:nearest(point)})}));
  assert.equal(centers.length,1);
 }
 const main=fs.readFileSync(mainPath,'utf8');
 const section=main.slice(main.indexOf('function getDefaultBounds()'),main.indexOf('function saveWindowBounds()'));
 assert.match(section,/return defaultWindowBounds\(workArea\)/);
 assert.match(section,/return clampWindowBounds\(b, center =>/);
});
