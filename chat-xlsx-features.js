'use strict';
// The model selects data references and bounded operations, never Excel source
// code. Every expression below is constructed locally from validated cells in
// this workbook. This prevents workbook links, external functions and DDE.
const AGGREGATES=new Set(['countif','counta','count','sum','average','min','max']);
const ARITHMETIC={add:'+',subtract:'-',multiply:'*',divide:'/'};
const OPERATORS=new Set(['equal','notEqual','greaterThan','greaterThanOrEqual','lessThan','lessThanOrEqual']);
const COLORS={success:'DFF4E8',warning:'FFF1CB',error:'FCE1E1',info:'DCEAFE',neutral:'E5E7EB'};
const NUMFMT={integer:'0',decimal:'0.00',percent:'0.0%'};
const limits={formulas:200,rules:100,charts:6,points:100,cells:10000,reads:250000};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const fields=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const validValue=v=>Number.isFinite(v)||typeof v==='string'&&v.length<=150&&!/[\u0000-\u001f\u007f]/.test(v);
const lex=(a,b)=>typeof a==='string'&&typeof b==='string'?a.toLowerCase()===b.toLowerCase():a===b;
function failure(){throw Error('Invalid local workbook feature specification.');}
function columnNumber(value){
 let n=0;for(const char of value.toUpperCase())n=n*26+(char.charCodeAt(0)-64);
 return n;
}
function address(sheet,value){
 const match=typeof value==='string'&&/^([A-Z]{1,2})([1-9]\d{0,3})$/i.exec(value);
 if(!match)failure();
 const col=columnNumber(match[1]),row=Number(match[2]);
 if(row<2||row>sheet.rows.length+1||col<1||col>sheet.headers.length)failure();
 return {row,col,cell:match[1].toUpperCase()+row};
}
function area(sheet,value){
 const split=typeof value==='string'?value.split(':'):[];
 if(!split.length||split.length>2)failure();
 const start=address(sheet,split[0]),end=address(sheet,split[1]??split[0]);
 if(start.row>end.row||start.col>end.col||(end.row-start.row+1)*(end.col-start.col+1)>limits.cells)failure();
 return {start,end,range:start.cell+':'+end.cell};
}
const literal=value=>typeof value==='number'?String(value):'"'+value.replaceAll('"','""')+'"';
const sheetName=name=>"'"+name.replaceAll("'","''")+"'";
const excelRef=(sheet,local)=>sheetName(sheet.name)+'!'+local;
const countCriterion=value=>typeof value==='string'?'='+value.replaceAll('~','~~').replaceAll('*','~*').replaceAll('?','~?'):value;
const valueId=(sheet,cell)=>sheet.name.toLowerCase()+'\0'+cell;
// Parse and compile from a table schema that has already validated scalar
// rows, bounds and unique sheet names. Formula target cells must be
// existing empty/numeric data cells. No model-supplied formulas/cached values.
function compileWorkbookFeatures(sheets){
 const byName=new Map(sheets.map(s=>[s.name.toLowerCase(),s]));
 const all=new Map(),normalized=[],rules=[],charts=[];let work=0;
 const findSheet=name=>{const found=typeof name==='string'&&byName.get(name.toLowerCase());if(!found)failure();return found;};
 for(const sheet of sheets){
  const next={...sheet};delete next.formulas;delete next.conditionalFormats;delete next.charts;
  if(sheet.formulas!==undefined){
   if(!Array.isArray(sheet.formulas)||sheet.formulas.length>limits.formulas)failure();
   const rows=[];
   for(const f of sheet.formulas){
    if(!fields(f,['cell','operation','source','criterion','refs','display'])||all.size>=limits.formulas)failure();
    const target=address(sheet,f.cell),id=valueId(sheet,target.cell),base=sheet.rows[target.row-2][target.col-1];
    if(all.has(id)||base!==null&&typeof base!=='number')failure();
    if(f.display!==undefined&&!Object.hasOwn(NUMFMT,f.display))failure();
    const item={cell:target.cell,operation:f.operation,...(f.display&&{display:f.display})};
    let source,refs;
    if(AGGREGATES.has(f.operation)){
     if(!fields(f.source,['sheet','range'])||f.refs!==undefined)failure();
     const other=findSheet(f.source.sheet);source={sheet:other,area:area(other,f.source.range)};
     item.source={sheet:other.name,range:source.area.range};
     if(f.operation==='countif'){
      if(!validValue(f.criterion))failure();
      // Numeric-looking text, wildcards and comparison operators must not
      // change the requested exact matching semantics at Excel calculation.
      if(typeof f.criterion==='string'&&(!f.criterion.trim()||!Number.isNaN(Number(f.criterion.trim()))||/^[<>=]/.test(f.criterion)))failure();
      item.criterion=f.criterion;
     }else if(f.criterion!==undefined)failure();
    }else if(Object.hasOwn(ARITHMETIC,f.operation)){
     if(f.source!==undefined||f.criterion!==undefined||!Array.isArray(f.refs)||f.refs.length!==2)failure();
     refs=f.refs.map(ref=>{if(!fields(ref,['sheet','cell']))failure();const other=findSheet(ref.sheet);return {sheet:other,address:address(other,ref.cell)};});
     item.refs=refs.map(ref=>({sheet:ref.sheet.name,cell:ref.address.cell}));
    }else failure();
    rows.push(item);all.set(id,{sheet,target,item,source,refs});
   }
   if(rows.length)next.formulas=rows;
  }
  if(sheet.conditionalFormats!==undefined){
   if(!Array.isArray(sheet.conditionalFormats)||sheet.conditionalFormats.length>limits.rules)failure();
   const entries=[];
   for(const rule of sheet.conditionalFormats){
    if(rules.length>=limits.rules||!fields(rule,['range','operator','value','color'])||!OPERATORS.has(rule.operator)||!validValue(rule.value)||!Object.hasOwn(COLORS,rule.color))failure();
    if(!['equal','notEqual'].includes(rule.operator)&&typeof rule.value!=='number')failure();
    const range=area(sheet,rule.range).range;
    const item={range,operator:rule.operator,value:rule.value,color:rule.color};
    entries.push(item);rules.push({sheet:sheet.name,range,operator:item.operator,value:item.value,color:COLORS[item.color]});
   }
   if(entries.length)next.conditionalFormats=entries;
  }
  normalized.push(next);
 }
 const running=new Set(),resolved=new Map();
 const read=(sheet,row,col)=>{
  if(++work>limits.reads)failure();
  const column=col<=26?String.fromCharCode(64+col):'A'+String.fromCharCode(64+col-26);
  const id=valueId(sheet,column+row);
  return all.has(id)?resolve(id).result:sheet.rows[row-2][col-1];
 };
 function resolve(id){
  if(resolved.has(id))return resolved.get(id);
  if(running.has(id)||running.size>limits.formulas)failure();
  const {sheet,target,item,source,refs}=all.get(id);
  running.add(id);
  let formula,result;
  if(source){
   const {start,end,range}=source.area,values=[];
   for(let row=start.row;row<=end.row;row++)for(let col=start.col;col<=end.col;col++)values.push(read(source.sheet,row,col));
   const nums=values.filter(Number.isFinite);
   formula=item.operation.toUpperCase()+'('+excelRef(source.sheet,range)+(item.operation==='countif'?','+literal(countCriterion(item.criterion)):'')+')';
   if(item.operation==='countif')result=values.filter(v=>lex(v,item.criterion)||(Number.isFinite(item.criterion)&&typeof v==='string'&&v.trim()!==''&&Number(v)===item.criterion)).length;
   else if(item.operation==='counta')result=values.filter(v=>v!==null).length;
   else if(item.operation==='count')result=nums.length;
   else if(item.operation==='sum')result=nums.reduce((a,b)=>a+b,0);
   else if(item.operation==='average')result=nums.reduce((a,b)=>a+b,0)/nums.length;
   else if(item.operation==='min')result=nums.length?Math.min(...nums):0;
   else result=nums.length?Math.max(...nums):0;
  }else{
   const [a,b]=refs.map(ref=>read(ref.sheet,ref.address.row,ref.address.col));
   if(!Number.isFinite(a)||!Number.isFinite(b))failure();
   formula=refs.map(ref=>excelRef(ref.sheet,ref.address.cell)).join(ARITHMETIC[item.operation]);
   result=item.operation==='add'?a+b:item.operation==='subtract'?a-b:item.operation==='multiply'?a*b:a/b;
  }
  if(!Number.isFinite(result))failure();
  running.delete(id);
  const compiled={sheet:sheet.name,cell:target.cell,formula,result,...(item.display&&{numFmt:NUMFMT[item.display]})};
  resolved.set(id,compiled);return compiled;
 }
 for(const id of all.keys())resolve(id);
 const chartText=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&v.isWellFormed()&&!/[\u0000-\u001f\u007f\uFFFE\uFFFF]/u.test(v);
 function points(ref,kind){
  if(!fields(ref,['sheet','range']))failure();
  const sheet=findSheet(ref.sheet),a=area(sheet,ref.range),values=[];
  if(a.start.row!==a.end.row&&a.start.col!==a.end.col)failure();
  for(let row=a.start.row;row<=a.end.row;row++)for(let col=a.start.col;col<=a.end.col;col++)values.push(read(sheet,row,col));
  if(values.length<2||values.length>limits.points)failure();
  if(kind==='series'&&!values.every(Number.isFinite))failure();
  if(kind==='category'&&!values.every(v=>Number.isFinite(v)||chartText(v,150)))failure();
  return {sheet:sheet.name,range:a.range,values};
 }
 for(let i=0;i<sheets.length;i++){
  const sheet=sheets[i];
  if(sheet.charts===undefined)continue;
  if(!Array.isArray(sheet.charts)||sheet.charts.length>limits.charts)failure();
  const items=[];
  for(const chart of sheet.charts){
   if(charts.length>=limits.charts||!fields(chart,['kind','title','categories','series'])||
      !['column','bar','line'].includes(chart.kind)||!chartText(chart.title,120)||!Array.isArray(chart.series)||chart.series.length<1||chart.series.length>3)failure();
   const categories=points(chart.categories,'category'),series=[];
   for(const s of chart.series){
    if(!fields(s,['name','source'])||!chartText(s.name,80))failure();
    const src=points(s.source,'series');
    if(src.values.length!==categories.values.length)failure();
    series.push({name:s.name,...src});
   }
   if(new Set(series.map(s=>s.name.toLowerCase())).size!==series.length)failure();
   items.push({kind:chart.kind,title:chart.title,categories:{sheet:categories.sheet,range:categories.range},
    series:series.map(s=>({name:s.name,source:{sheet:s.sheet,range:s.range}}))});
   charts.push({sheetIndex:i+1,anchorColumn:sheet.headers.length+1,kind:chart.kind,title:chart.title,categories,series});
  }
  if(items.length)normalized[i].charts=items;
 }
 return {sheets:normalized,formulas:[...resolved.values()],rules,charts};
}
function applyWorkbookFeatures(book,compiled,{readableConditionalText=false}={}){
 for(const item of compiled.formulas){
  const cell=book.getWorksheet(item.sheet).getCell(item.cell);
  cell.value={formula:item.formula,result:item.result};
  if(item.numFmt)cell.numFmt=item.numFmt;
 }
 for(const item of compiled.rules){
  book.getWorksheet(item.sheet).addConditionalFormatting({ref:item.range,rules:[{
    type:'cellIs',operator:item.operator,formulae:[literal(item.value)],
    style:{fill:{type:'pattern',pattern:'solid',fgColor:{argb:'FF'+item.color},bgColor:{argb:'FF'+item.color}},...(readableConditionalText&&{font:{color:{argb:'FF111827'}}})}
  }]});
 }
 if(compiled.formulas.length)book.calcProperties.fullCalcOnLoad=true;
}
function workbookFeatures(value){
 if(value?.xlsxFeatures)return value.xlsxFeatures;
 return {formulaCount:(value?.sheets||[]).reduce((n,s)=>n+(Array.isArray(s.formulas)?s.formulas.length:0),0),
  conditionalFormatCount:(value?.sheets||[]).reduce((n,s)=>n+(Array.isArray(s.conditionalFormats)?s.conditionalFormats.length:0),0),
  chartCount:(value?.sheets||[]).reduce((n,s)=>n+(Array.isArray(s.charts)?s.charts.length:0),0)};
}
const WORKBOOK_FEATURE_GUIDE='Optional validated fields on a sheet: formulas:[{cell:"B2",operation:"countif",source:{sheet:"Tasks",range:"B2:B13"},criterion:"Done",display:"integer"}]. Supported aggregate operations countif (criterion exact word/number), counta, count, sum, average, min, max; each requires source sheet and range. Arithmetic operations add, subtract, multiply, divide require refs:[{sheet:"Dashboard",cell:"B2"},{sheet:"Dashboard",cell:"B3"}] instead of source/criterion. Optional display integer, decimal or percent (ratio values, not 0–100). Formula targets must be existing blank or numeric data cells, references must be existing data cells or ranges, no cycles, no divide-by-zero, no headers. All formula strings and numeric cached results are generated locally. Conditional formatting: conditionalFormats:[{range:"B2:B13",operator:"equal",value:"Done",color:"success"}]; operators equal, notEqual, greaterThan, greaterThanOrEqual, lessThan, lessThanOrEqual (numeric comparison only for order); colors success, warning, error, info, neutral. At most 200 formulas and 100 rules across the workbook. Optional native charts: charts:[{kind:"column",title:"Status breakdown",categories:{sheet:"Dashboard",range:"A2:A4"},series:[{name:"Tasks",source:{sheet:"Dashboard",range:"B2:B4"}}]}]. kind column, bar or line; categories and numeric series must refer to existing 1D internal ranges with equal length 2–100, 1–3 series, at most 6 charts in the workbook. The renderer auto places charts to the right of data; use the most useful chart only, avoid duplicating irrelevant data. Never insert raw Excel formulas, XML, macros, external references or arbitrary expressions.';
module.exports={compileWorkbookFeatures,applyWorkbookFeatures,workbookFeatures,WORKBOOK_FEATURE_GUIDE};

