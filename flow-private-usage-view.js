'use strict';
// Private account usage is available only for the server's bound receipt ledger.
// Historical unbound email records and local estimates are never merged here.
const count=v=>Number.isSafeInteger(v)&&v>=0;
const text=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max?v:null;
const coverage='bound-receipts-only';
const counters=['input_tokens','output_tokens','total_tokens'];
const bucket=b=>{if(!b||!count(b.event_count)||!b.counters||typeof b.counters!=='object'||Array.isArray(b.counters))return null;const values={};for(const key of counters){const v=b.counters[key];if(v!==undefined&&!count(v))return null;values[key]=v??(b.event_count===0?0:null);}return {attempts:b.event_count,...values};};
function summarizeBoundUsage(raw){
 if(raw?.coverage!==coverage||!count(raw.request_count)||!count(raw.attempt_count)||!count(raw.missing?.event_count))return null;
 const observed=bucket(raw.observed),estimated=bucket(raw.estimated);if(!observed||!estimated||observed.attempts+estimated.attempts+raw.missing.event_count!==raw.attempt_count)return null;
 return {coverage,requests:raw.request_count,attempts:raw.attempt_count,observed,estimated,missingAttempts:raw.missing.event_count};
}
function boundUsageEvents(raw){
 if(raw?.coverage!==coverage||!Array.isArray(raw.events)||raw.events.length>100)return null;
 const events=[];
 for(const e of raw.events){
  const operation=text(e?.operation,64),status=text(e?.status,32),occurred_at=text(e?.occurred_at,40);if(!operation||!status||!occurred_at)return null;
  const source=['observed','estimated','missing'].includes(e.usage?.source)?e.usage.source:'missing';const usage={source};
  for(const key of counters){if(e.usage?.[key]!==undefined){if(!count(e.usage[key]))return null;if(source!=='missing')usage[key]=e.usage[key];}}
  events.push({operation,status,occurred_at,usage});
 }
 return events;
}
module.exports={summarizeBoundUsage,boundUsageEvents};
