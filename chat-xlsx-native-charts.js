'use strict';
// Build minimal native SpreadsheetML drawing/chart parts for the fresh
// ExcelJS workbook generated in this application, never edit external XLSX.
// Model input is a validated chart spec, not XML or relationship URLs.
const JSZip=require('jszip');
const C='http://schemas.openxmlformats.org/drawingml/2006/chart';
const A='http://schemas.openxmlformats.org/drawingml/2006/main';
const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const P='http://schemas.openxmlformats.org/package/2006/relationships';
const XDR='http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&apos;");
const reference=(name,range)=>"'"+name.replaceAll("'","''")+"'!"+range.replace(/([A-Z]+)(\d+)/g,'$$$1$$$2');
function stringCache(values){return '<c:strCache><c:ptCount val="'+values.length+'"/>'+values.map((v,i)=>'<c:pt idx="'+i+'"><c:v>'+escape(v)+'</c:v></c:pt>').join('')+'</c:strCache>';}
function numberCache(values){return '<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="'+values.length+'"/>'+values.map((v,i)=>'<c:pt idx="'+i+'"><c:v>'+v+'</c:v></c:pt>').join('')+'</c:numCache>';}
const hex=value=>typeof value==='string'&&/^[0-9A-F]{6}$/.test(value)?value:null;
function chartPalette(value){
 if(value===undefined||value===null)return null;
 if(!hex(value.paper)||!hex(value.ink)||!Array.isArray(value.chartColors)||value.chartColors.length<1||value.chartColors.length>3||!value.chartColors.every(hex))throw Error('Invalid chart palette.');
 return {paper:value.paper,ink:value.ink,colors:[...value.chartColors]};
}
const solid=color=>'<a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill>';
const textProps=palette=>palette?'<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr>'+solid(palette.ink)+'</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>':'';
function chartSeries(chart,palette){
 return chart.series.map((series,i)=>{
  const cat='<c:cat><c:strRef><c:f>'+escape(reference(chart.categories.sheet,chart.categories.range))+'</c:f>'+stringCache(chart.categories.values)+'</c:strRef></c:cat>';
  const val='<c:val><c:numRef><c:f>'+escape(reference(series.sheet,series.range))+'</c:f>'+numberCache(series.values)+'</c:numRef></c:val>';
  const marker=chart.kind==='line'?'<c:marker><c:symbol val="none"/></c:marker>':'';
  const color=palette?.colors[i%palette.colors.length];
  const shape=color?'<c:spPr>'+(chart.kind==='line'?'<a:ln w="25400">'+solid(color)+'</a:ln>':solid(color))+'</c:spPr>':'';
  return '<c:ser><c:idx val="'+i+'"/><c:order val="'+i+'"/><c:tx><c:v>'+escape(series.name)+'</c:v></c:tx>'+shape+marker+cat+val+'</c:ser>';
 }).join('');
}
function axes(chart,x,y,palette){
 const sideways=chart.kind==='bar',catPos=sideways?'l':'b',valPos=sideways?'b':'l';
 return '<c:catAx><c:axId val="'+x+'"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="'+catPos+'"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>'+textProps(palette)+'<c:crossAx val="'+y+'"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>'+
 '<c:valAx><c:axId val="'+y+'"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="'+valPos+'"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>'+textProps(palette)+'<c:crossAx val="'+x+'"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>';
}
function chartXml(chart,index,palette){
 const x=10000+index*2,y=x+1,group=chart.kind==='line'?'lineChart':'barChart';
 const prefix=group==='lineChart'?'<c:grouping val="standard"/><c:varyColors val="0"/>':'<c:barDir val="'+(chart.kind==='bar'?'bar':'col')+'"/><c:grouping val="clustered"/><c:varyColors val="0"/>';
 const suffix=group==='barChart'?'<c:gapWidth val="150"/><c:overlap val="0"/>':'';
 const title='<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US">'+(palette?solid(palette.ink):'')+'</a:rPr><a:t>'+escape(chart.title)+'</a:t></a:r></a:p></c:rich></c:tx><c:layout/><c:overlay val="0"/></c:title>';
 return XML+'<c:chartSpace xmlns:c="'+C+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><c:lang val="en-US"/><c:chart>'+title+'<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:'+group+'>'+prefix+chartSeries(chart,palette)+suffix+'<c:axId val="'+x+'"/><c:axId val="'+y+'"/></c:'+group+'>'+axes(chart,x,y,palette)+'</c:plotArea>'+
 '<c:legend><c:legendPos val="b"/><c:layout/><c:overlay val="0"/>'+textProps(palette)+'</c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/></c:chart>'+(palette?'<c:spPr>'+solid(palette.paper)+'</c:spPr>'+textProps(palette):'')+'</c:chartSpace>';
}
function drawingAnchor(chart,id,idx){
 const col=chart.anchorColumn,row=1+idx*29;
 return '<xdr:oneCellAnchor><xdr:from><xdr:col>'+col+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+row+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>'+
 '<xdr:ext cx="6750000" cy="4250000"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="'+id+'" name="Flow Chart '+id+'"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="'+C+'"><c:chart xmlns:c="'+C+'" xmlns:r="'+R+'" r:id="rId'+id+'"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>';
}
const relationship=(id,type,target)=>'<Relationship Id="'+id+'" Type="'+R+'/'+type+'" Target="'+target+'"/>';
// OPC assigns different fixed media types to the spreadsheet drawing and
// chart parts. They do not share the same drawingml prefix. Excel validates
// this even when an XML reader can follow a relationship and parse the chart.
const PART_TYPES=Object.freeze({drawing:'application/vnd.openxmlformats-officedocument.drawing+xml',chart:'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'});
const overrides=(path,type)=>'<Override PartName="/'+path+'" ContentType="'+PART_TYPES[type]+'"/>';
async function attachNativeCharts(buffer,charts,palette){
 const style=chartPalette(palette);
 const zip=await JSZip.loadAsync(buffer),grouped=new Map();
 const original=await zip.file('xl/styles.xml').async('string');
 // ExcelJS emits name before size. Order only the generated font records,
 // tolerating whitespace and attributes while failing closed on unknown children.
 const order='b i strike outline shadow condense extend u vertAlign sz color name family charset scheme'.split(' ');
 const styles=original.replace(/<font(\s+[^<>]*)?>([^]*?)<\/font>/g,(font,attrs,body)=>{
  if(!body.trim())return font;
  const parts=[];let cursor=0;
  while(cursor<body.length){
   const rest=body.slice(cursor);
   const ws=/^\s+/.exec(rest);
   if(ws){cursor+=ws[0].length;continue;}
   const self=/^<(\w+)(?:\s+[^<>]*)?\/>/.exec(rest);
   if(self){
    if(!order.includes(self[1]))throw Error('Unexpected workbook font.');
    parts.push({tag:self[1],raw:self[0]});cursor+=self[0].length;continue;
   }
   const pair=/^<(\w+)(?:\s+[^<>]*)?>[^<]*<\/\1>/.exec(rest);
   if(pair){
    if(!order.includes(pair[1]))throw Error('Unexpected workbook font.');
    parts.push({tag:pair[1],raw:pair[0]});cursor+=pair[0].length;continue;
   }
   throw Error('Unexpected workbook font.');
  }
  parts.sort((a,b)=>order.indexOf(a.tag)-order.indexOf(b.tag));
  return '<font'+(attrs||'')+'>'+parts.map(p=>p.raw).join('')+'</font>';
 });
 if(styles!==original)zip.file('xl/styles.xml',styles);
 else if(!charts.length)return buffer;
 if(charts.length>6)throw Error('Too many workbook charts.');
 for(let i=0;i<charts.length;i++){const chart=charts[i],list=grouped.get(chart.sheetIndex)||[];list.push({chart,id:i+1});grouped.set(chart.sheetIndex,list);}
 let types=await zip.file('[Content_Types].xml')?.async('string');
 if(!types||!types.endsWith('</Types>')||/application\/vnd\.openxmlformats-officedocument\.drawing(?:ml\.(?:chart|drawing))?\+xml/.test(types))throw Error('Unexpected workbook chart container.');
 let additions='';
 for(const [index,items] of grouped){
  const worksheet='xl/worksheets/sheet'+index+'.xml',sheetRels='xl/worksheets/_rels/sheet'+index+'.xml.rels';
  const drawing='xl/drawings/drawing'+index+'.xml',drawingRels='xl/drawings/_rels/drawing'+index+'.xml.rels';
  const xml=await zip.file(worksheet)?.async('string');
  // Newly created local workbook only: never collide with existing drawings
  // or relationships which may originate from a later renderer feature.
  if(!xml||!xml.endsWith('</worksheet>')||/<drawing\b/.test(xml)||zip.file(sheetRels)||zip.file(drawing)||zip.file(drawingRels))throw Error('Unexpected workbook drawing relationship.');
  const rels=[],anchors=[];
  for(const [{chart,id},offset] of items.map((v,i)=>[v,i])){
   const part='xl/charts/chart'+id+'.xml';
   if(zip.file(part))throw Error('Duplicate workbook chart part.');
   zip.file(part,chartXml(chart,id,style));additions+=overrides(part,'chart');
   rels.push(relationship('rId'+id,'chart','../charts/chart'+id+'.xml'));
   anchors.push(drawingAnchor(chart,id,offset));
  }
  zip.file(drawing,XML+'<xdr:wsDr xmlns:xdr="'+XDR+'" xmlns:a="'+A+'">'+anchors.join('')+'</xdr:wsDr>');
  additions+=overrides(drawing,'drawing');
  zip.file(drawingRels,XML+'<Relationships xmlns="'+P+'">'+rels.join('')+'</Relationships>');
  zip.file(sheetRels,XML+'<Relationships xmlns="'+P+'">'+relationship('rIdFlowDrawing','drawing','../drawings/drawing'+index+'.xml')+'</Relationships>');
  zip.file(worksheet,xml.replace('</worksheet>','<drawing r:id="rIdFlowDrawing"/></worksheet>'));
 }
 zip.file('[Content_Types].xml',types.replace('</Types>',additions+'</Types>'));
 return await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
}
module.exports={attachNativeCharts};

