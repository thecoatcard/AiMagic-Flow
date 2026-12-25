// Rewritten for AiMagic Flow: distinct local activity and authoritative receipt references.
import { createHash } from 'node:crypto';
import {addUsage,emptyUsage,monthKey,type UsageTotals} from '../core/usage';
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX=10000;
const fields=['audioSeconds','inputTokens','outputTokens','dictations'] as const;
const object=(v:any)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const digest=(v:any)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const iso=(v:any)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export const validUsageDelta=(v:any)=>object(v)&&Object.keys(v).length>0&&Object.keys(v).every(k=>(fields as readonly string[]).includes(k)&&typeof v[k]==='number'&&Number.isFinite(v[k])&&v[k]>=0&&v[k]<=1e9&& (k==='audioSeconds'||Number.isSafeInteger(v[k])));
const normalizedDelta=(v:any)=>Object.fromEntries(fields.filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]));
const validRef=(v:any)=>object(v)&&Object.keys(v).length===8&&/^attempt-final:[a-f0-9-]{36}$/i.test(v.eventId??'')&&UUID.test(String(v.eventId).slice(14))&&UUID.test(v.requestId??'')&&
  /^[a-f0-9]{24}$/.test(v.accountId??'')&&ID.test(v.installationId??'')&&v.product==='flow'&&['SUCCEEDED','FAILED','CANCELLED','UNRESOLVED'].includes(v.status)&&iso(v.occurredAt)&&
  (v.usage===null||object(v.usage)&&Object.keys(v.usage).length===2&&['observed','estimated'].includes(v.usage.source)&&object(v.usage.counters)&&Object.keys(v.usage.counters).length>0&&Object.entries(v.usage.counters).every(([k,n])=>['input_tokens','output_tokens','total_tokens','cached_input_tokens','reasoning_tokens','audio_input_bytes','audio_output_bytes','audio_input_duration_ms','audio_output_duration_ms'].includes(k)&&Number.isSafeInteger(n)&&Number(n)>=0));
const blank=()=>({version:1,activity:[] as any[],server:[] as any[]});
export function usageReceiptValid(v:any){
 return object(v)&&Object.keys(v).length===3&&v.version===1&&Array.isArray(v.activity)&&Array.isArray(v.server)&&v.activity.length+v.server.length<=MAX&&
  v.activity.every((r:any)=>object(r)&&Object.keys(r).length===4&&ID.test(r.id??'')&&iso(r.occurredAt)&&validUsageDelta(r.delta)&&r.digest===digest([r.id,r.occurredAt,normalizedDelta(r.delta)]))&&
  v.server.every((r:any)=>object(r)&&Object.keys(r).length===4&&typeof r.id==='string'&&r.id.startsWith('attempt-final:')&&UUID.test(r.id.slice(14))&&iso(r.occurredAt)&&['observed','estimated','missing'].includes(r.source)&&/^[a-f0-9]{64}$/.test(r.digest??''))&&
  new Set(v.activity.map((r:any)=>r.id)).size===v.activity.length&&new Set(v.server.map((r:any)=>r.id)).size===v.server.length;
}
export function createUsageReceiptLedger({isCurrent,bind,now=()=>new Date()}:{isCurrent:(lease:any)=>boolean,bind:(lease:any)=>any,now?:()=>Date}){
 const record=(lease:any)=>isCurrent(lease)?bind(lease):null;
 function addActivity(delta:Partial<UsageTotals>,lease:any,identity:any){
  if(!identity||!ID.test(identity.activityId??'')||!iso(identity.occurredAt)||!validUsageDelta(delta))return false;
  const storage=record(lease);if(!storage)return false;const value=storage.get()??blank(),normalized=normalizedDelta(delta),hash=digest([identity.activityId,identity.occurredAt,normalized]);
  const prior=value.activity.find((r:any)=>r.id===identity.activityId);if(prior)return prior.digest===hash;
  if(value.activity.length+value.server.length>=MAX||!isCurrent(lease))return false;
  storage.put({...value,activity:[...value.activity,{id:identity.activityId,occurredAt:identity.occurredAt,delta:normalized,digest:hash}]});return true;
 }
 function recordServerReceipt(receipt:any,lease:any){
  if(!validRef(receipt)||receipt.accountId!==lease?.accountId)return false;
  const storage=record(lease);if(!storage)return false;const value=storage.get()??blank();
  const usage=receipt.usage===null?null:{source:receipt.usage.source,counters:Object.fromEntries(Object.entries(receipt.usage.counters).sort(([a],[b])=>a.localeCompare(b)))};
  const hash=digest([receipt.eventId,receipt.requestId,receipt.accountId,receipt.installationId,receipt.product,receipt.status,receipt.occurredAt,usage]);
  const prior=value.server.find((r:any)=>r.id===receipt.eventId);if(prior)return prior.digest===hash;
  if(value.activity.length+value.server.length>=MAX||!isCurrent(lease))return false;
  storage.put({...value,server:[...value.server,{id:receipt.eventId,occurredAt:receipt.occurredAt,source:usage?.source??'missing',digest:hash}]});return true;
 }
 function current(lease:any){
  const month=monthKey(now()),storage=record(lease),value=storage?.get()??blank();let activityTotals=emptyUsage();
  for(const r of value.activity)if(monthKey(new Date(r.occurredAt))===month)activityTotals=addUsage(activityTotals,r.delta);
  const serverReceiptCounts={observed:0,estimated:0,missing:0};for(const r of value.server)if(monthKey(new Date(r.occurredAt))===month)serverReceiptCounts[r.source as keyof typeof serverReceiptCounts]++;
  return {month,activityTotals,serverReceiptCounts,source:'local-device-estimate' as const};
 }
 return {addActivity,recordServerReceipt,current};
}
