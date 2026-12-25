'use strict';
// Alternate fixed-host public RSS search. RSS index timestamps on generic web
// search are NOT publication or event dates; preserve them only for news RSS.
const HOST='https://www.bing.com';
function rssText(value){return String(value||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]+>/g,' ').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,key)=>{const known={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};if(known[key.toLowerCase()]!==undefined)return known[key.toLowerCase()];const cp=key.toLowerCase().startsWith('#x')?parseInt(key.slice(2),16):Number(key.slice(1));return Number.isInteger(cp)&&cp>0&&cp<=0x10ffff?String.fromCodePoint(cp):' ';}).replace(/\s+/g,' ').trim();}
const tag=(xml,name)=>rssText(xml.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i'))?.[1]||'');
function directLink(raw,news){
 try{let url=new URL(raw);if(news&&['www.bing.com','bing.com'].includes(url.hostname)&&url.pathname.toLowerCase()==='/news/apiclick.aspx'){url=new URL(url.searchParams.get('url')||'');}
 if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443')||!url.hostname.includes('.')||/(?:^|\.)(?:localhost|local|internal|lan|home)$/.test(url.hostname)||/^\[|^\d+(?:\.\d+){3}$/.test(url.hostname)||/(?:^|\.)bing\.com$/i.test(url.hostname))return null;
 url.hash='';return url.href;}catch{return null;}
}
function parseBingRss(xml,{news=false,limit=12}={}){
 if(!/<rss\b/i.test(String(xml||'')))return {results:[],status:'unavailable'};
 const results=[],seen=new Set();let rawCount=0;
 for(const [_,item] of String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)){
  rawCount++;const title=tag(item,'title').slice(0,240),url=directLink(tag(item,'link'),news),snippet=tag(item,'description').slice(0,700);
  if(!title||!url||seen.has(url))continue;seen.add(url);
  if(news){const timestamp=Date.parse(tag(item,'pubDate')),publisher=tag(item,'News:Source').slice(0,100);if(!Number.isFinite(timestamp)||!publisher)continue;results.push({title,url,snippet,publisher,publishedAt:new Date(timestamp).toISOString()});}
  else results.push({title,url,snippet});
  if(results.length>=Math.max(1,Math.min(15,limit)))break;
 }
 return {results,status:results.length?'ok':rawCount?'insufficient':'no_results'};
}
async function searchBingRss(query,{news=false,fetchImpl=globalThis.fetch,signal,timeoutMs=4000,limit=12,region,withStatus=true}={}){
 // Deferred require avoids the news parser module cycle during startup.
 if(!require('./chat-query-plan').publicQueryAllowed(query))throw Error('Only public search queries are allowed.');
 const text=String(query||'').trim().slice(0,300);if(!text)return withStatus?{results:[],status:'no_results'}:[];
 const controller=new AbortController(),abort=()=>controller.abort(signal?.reason),timer=setTimeout(()=>controller.abort(),Math.max(100,Math.min(timeoutMs,10000)));
 signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 try{
  const url=new URL(news?'/news/search':'/search',HOST);url.searchParams.set('q',text);url.searchParams.set('format','rss');
  if(/^[a-z]{2}-[a-z]{2}$/.test(region||'')){const [country,language]=region.split('-');url.searchParams.set('mkt',language+'-'+country.toUpperCase());}
  const response=await fetchImpl(url.href,{signal:controller.signal,redirect:'error',headers:{accept:'application/rss+xml, application/xml;q=0.9,text/xml;q=0.8','user-agent':'AiMagicFlow/1.0 (public RSS search)'}});
  if(!response.ok)throw Error('Public RSS search HTTP '+response.status);
  // Avoid a second network or publisher fetch. Limit reads even without a declared content length.
  const declared=Number(response.headers?.get?.('content-length'));if(Number.isFinite(declared)&&declared>750000)throw Error('RSS response exceeds size limit');
  let xml;if(response.body?.getReader){const reader=response.body.getReader(),parts=[];let count=0;try{for(;;){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>750000){await reader.cancel();throw Error('RSS response exceeds size limit');}parts.push(Buffer.from(value));}xml=Buffer.concat(parts).toString('utf8');}finally{reader.releaseLock?.();}}
  else{xml=await response.text();if(Buffer.byteLength(xml)>750000)throw Error('RSS response exceeds size limit');}
  const outcome=parseBingRss(xml,{news,limit});return withStatus?outcome:outcome.results;
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
module.exports={parseBingRss,searchBingRss};
