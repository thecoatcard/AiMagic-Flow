'use strict';
const {ToolActivityModel}=require('./chat-activity');
const validTurn=id=>typeof id==='string'&&/^\d{1,12}:\d{1,12}$/.test(id);
// Host-only native receipts. No raw transcript, query, tool arguments or model
// reasoning is collected. A completed turn is bound to its exact voice call.
function createNativeActivityHistory({isCurrent,persist}){
 let active=null;
 function reset(){active=null;}
 function observe(lease,scope,e){
  if(!lease||!isCurrent(lease)||!scope?.chatId||scope.chatId!==e?.chatId||!scope.conversationId||!validTurn(e?.turnId))return null;
  if(!active||active.lease!==lease||active.chatId!==scope.chatId||active.conversationId!==scope.conversationId)active={lease,chatId:scope.chatId,conversationId:scope.conversationId,turns:new Map(),finished:new Set()};
  if(active.finished.has(e.turnId))return null;
  if(e.type==='tool-activity'){
   let model=active.turns.get(e.turnId);if(!model){if(active.turns.size>=8)return null;model=new ToolActivityModel();active.turns.set(e.turnId,model);}model.tool(e);return null;
  }
  if(e.type!=='tool-turn-complete')return null;
  const model=active.turns.get(e.turnId);active.turns.delete(e.turnId);active.finished.add(e.turnId);if(active.finished.size>180)active.finished.delete(active.finished.values().next().value);
  if(!model?.steps.length||!isCurrent(lease))return null;
  const outcome=model.steps.some(x=>['failed','unknown'].includes(x.status))?'failed':model.steps.some(x=>x.status==='cancelled')?'cancelled':'done';model.finish(outcome);
  return persist(lease,scope,{type:'tool-turn-complete',turnId:e.turnId,activity:model.toJSON()});
 }
 return {observe,reset};
}
module.exports={createNativeActivityHistory};
