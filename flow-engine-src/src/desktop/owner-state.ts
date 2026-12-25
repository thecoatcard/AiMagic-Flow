// Rewritten for AiMagic Flow: owner-isolated protected local state.
import { randomUUID } from 'node:crypto';
import { defaultConfig, migrateConfig, type FlowConfig } from '../core/config';
import { emptyMemory, type MemoryData } from '../core/memory';
import { addUsage, emptyUsage, monthKey } from '../core/usage';
import { ConfigStore } from './config-store';
import {createUsageReceiptLedger,usageReceiptValid,validUsageDelta} from './usage-receipts';

type Lease = any;
type OwnerHost = {session:{capture():Lease,isCurrent(lease:Lease):boolean,requireCurrent(lease:Lease):Lease,revision():number|null,effect(current:()=>boolean,work:()=>Promise<any>):Promise<any>,cleanup(work:()=>Promise<any>):Promise<any>,transitioning():boolean},storage:{exportOwned(lease:Lease,target:string,bytes:Buffer,options?:{canPublish?:()=>boolean}):Promise<boolean>,bind(lease:Lease,kind:string,validate:(value:any)=>boolean):any},isTrustedFrame(event:any):boolean};
const isObj=(v:any)=>!!v&&typeof v==='object'&&!Array.isArray(v);
const isDate=(v:any)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const bounded=(v:any,max=100000)=>typeof v==='string'&&v.length<=max;
const identified=(v:any)=>isObj(v)&&bounded(v.id,128)&&!!v.id&&bounded(v.text);
const memoryValid=(v:any)=>isObj(v)&&Array.isArray(v.notes)&&v.notes.length<=200&&v.notes.every((n:any)=>identified(n)&&isDate(n.at))&&
  Array.isArray(v.reminders)&&v.reminders.length<=100&&v.reminders.every((r:any)=>identified(r)&&isDate(r.due)&&isDate(r.createdAt)&&['none','daily','weekly'].includes(r.repeat)&&(!r.snoozedUntil||isDate(r.snoozedUntil)));
const historyValid=(v:any)=>Array.isArray(v)&&v.length<=300&&v.every(e=>identified(e)&&isDate(e.at)&&bounded(e.app,2048));
const usageValid=(v:any)=>isObj(v)&&Object.entries(v).every(([key,value])=>/^\d{4}-\d{2}$/.test(key)&&isObj(value)&&Object.values(value as any).every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0));
// These are device configuration only. Privacy-related preferences, app usage
// names, snippets and language/style are kept in the account's protected data.
const deviceFields=['hotkey','mode','micDeviceId','autostart','sttUsdPerHour','guideDismissed','keyTested','micChecked','tipsSeen','askHotkey','editSelection','soundCues','muteWhileDictating','overlay','overlayPos'];
const personalFields=['dictionary','appTones','defaultTone','cleanupLevel','hindiOutput','outputLanguage','smartFormatting','snippets','style'] as const;
const privateAppFields=['recentApps','keepHistory','askUsesNotes','useWindowContext'] as const;
function devicePart(c:FlowConfig):FlowConfig {
  const out=defaultConfig();
  for(const key of deviceFields)(out.app as any)[key]=(c.app as any)[key];
  out.models=c.models;
  return out;
}
function personalPart(c:FlowConfig){
  const out:any={app:{}};
  for(const key of personalFields)out[key]=c[key];
  for(const key of privateAppFields)out.app[key]=c.app[key];
  return out;
}
function personalValid(v:any){
  if(!isObj(v)||!isObj(v.app))return false;
  const valid=personalPart(migrateConfig(v));
  // Reject an invalid typed record rather than silently repairing and erasing it.
  return JSON.stringify(valid)===JSON.stringify(v);
}
export function createEngineOwnerState(host:OwnerHost|undefined,devicePath:string){
  const capture=()=>host?.session.capture()??null;
  const requireLease=(lease:Lease=capture())=>{
    if(!host||!lease||!host.session.isCurrent(lease))
      throw Object.assign(Error('Private storage is locked until your account identity is verified.'),{code:'FLOW_OWNER_CHANGED'});
    return lease;
  };
  const bind=(kind:string,validate:(value:any)=>boolean,lease:Lease)=>host!.storage.bind(requireLease(lease),kind,validate);
  const storageStatus=()=>{
    const lease=capture();if(!lease)return {available:false,reason:'Verified account identity required.'};
    try{for(const [kind,validator] of [['memory',memoryValid],['history',historyValid],['usage',usageValid],['usage-receipts',usageReceiptValid],['personal',personalValid]] as const)bind(kind,validator,lease).get();return {available:true};}
    catch{return {available:false,reason:'Secure local storage is unavailable or damaged. Existing data was preserved.'};}
  };
  const memoryListeners:Array<()=>void>=[];
  const memory={
    get(lease:Lease=capture()):MemoryData{return lease?(bind('memory',memoryValid,lease).get()??emptyMemory()):emptyMemory();},
    set(value:MemoryData,lease:Lease=capture()){bind('memory',memoryValid,lease).put(value);for(const cb of memoryListeners)cb();},
    onChange(cb:()=>void){memoryListeners.push(cb);},
  };
  const list=(query='',lease:Lease=capture())=>{
    if(!lease)return [];
    const data=bind('history',historyValid,lease).get()??[],q=query.trim().toLowerCase();
    return q?data.filter((e:any)=>e.text.toLowerCase().includes(q)||e.app.toLowerCase().includes(q)):data;
  };
  const history={
    list,get:(id:string,lease:Lease=capture())=>list('',lease).find((e:any)=>e.id===id),
    add(text:string,app='',lease:Lease=capture()){
      if(!lease||!text.trim())return false;
      const data=list('',lease);
      bind('history',historyValid,lease).put([{id:randomUUID(),at:new Date().toISOString(),text,app},...data].slice(0,300));return true;
    },
    update(id:string,text:string,lease:Lease=capture()){
      const data=list('',lease);if(!data.some((e:any)=>e.id===id)||!text.trim())return false;
      bind('history',historyValid,lease).put(data.map((e:any)=>e.id===id?{...e,text}:e));return true;
    },
    remove(id:string,lease:Lease=capture()){bind('history',historyValid,lease).put(list('',lease).filter((e:any)=>e.id!==id));},
    clear(lease:Lease=capture()){bind('history',historyValid,lease).put([]);},
  };
  const receipts=createUsageReceiptLedger({isCurrent:lease=>!!host&&host.session.isCurrent(lease),bind:lease=>bind('usage-receipts',usageReceiptValid,lease)});
  const usage={
    current(lease:Lease=capture()) {const current=receipts.current(lease),month=current.month,priorEstimateTotals=lease?(bind('usage',usageValid,lease).get()?.[month]??emptyUsage()):emptyUsage();return {...current,priorEstimateTotals,totals:addUsage(priorEstimateTotals,current.activityTotals)};},
    add(delta:any,lease:Lease,identity?:{activityId:string,occurredAt:string}){
      if(!lease||!host?.session.isCurrent(lease))return false;
      // New stable local host IDs are deduplicated. Older callers without IDs
      // retain only clearly labelled prior/unattributed device estimates.
      if(identity!==undefined)return receipts.addActivity(delta,lease,identity);
      const record=bind('usage',usageValid,lease),months=record.get()??{},month=monthKey(new Date());
      months[month]=addUsage(months[month]??emptyUsage(),delta);record.put(months);return true;},
    recordServerReceipt:receipts.recordServerReceipt,
  };
  // New device-only file. Never load the previous mixed-owner flow-config.json.
  const device=new ConfigStore(devicePath);
  let cachedLease:any=null,cachedPersonal:any=null,cachedError:any=null;
  const clearCache=()=>{cachedLease=null;cachedPersonal=null;cachedError=null;};
  const store={
    get(lease:Lease=capture(),strict=false):FlowConfig{
      const base=devicePart(device.get());
      if(!lease||!host?.session.isCurrent(lease))clearCache();
      else if(strict||cachedLease!==lease){clearCache();cachedLease=lease;try{cachedPersonal=bind('personal',personalValid,lease).get();}catch(error){cachedError=error;}}
      if(strict&&cachedError)throw cachedError;
      const personal=cachedPersonal;
      if(!personal)return {...base,app:{...base.app,...(!lease||cachedError?{keepHistory:false,askUsesNotes:false,useWindowContext:false}:{})}};
      return migrateConfig({...base,...personal,app:{...base.app,...personal.app}});
    },
    update(change:(config:FlowConfig)=>void,lease:Lease=capture()){
      const before=store.get(lease,true),next=structuredClone(before);change(next);
      const validated=migrateConfig(next),prior=personalPart(before),after=personalPart(validated);
      if(JSON.stringify(prior)!==JSON.stringify(after)){bind('personal',personalValid,requireLease(lease)).put(after);clearCache();}
      const oldDevice=devicePart(before),newDevice=devicePart(validated);
      if(JSON.stringify(oldDevice)!==JSON.stringify(newDevice))device.update((cfg:any)=>Object.assign(cfg,newDevice));
      return store.get(lease);
    }
  };
  return {capture,requireLease,memory,history,usage,store,storageStatus,clearCache};
}
