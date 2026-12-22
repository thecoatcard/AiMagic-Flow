'use strict';
// Own exactly one Read Aloud playback. Scope stop/end to the requesting view
// so a closed Alt+Q panel cannot stop a newly started chat response.
function createReadAloud({getEngine,liveActive=()=>false}){
  let active=null;
  function stop(owner){
    if(!active || (owner && active.owner!==owner))return false;
    const previous=active;active=null;
    try{getEngine()?.stopQuickAskSpeech?.();}catch{}
    try{previous.onEnd?.();}catch{}
    return true;
  }
  function start(owner,text,onEnd){
    if(liveActive()||typeof text!=='string'||!text.trim()||text.length>200000)return false;
    const engine=getEngine();
    if(!engine?.speakQuickAskAnswer)return false;
    stop();
    const request=active={owner,onEnd};
    const done=()=>{if(active!==request)return;active=null;try{onEnd?.();}catch{}};
    try{if(engine.speakQuickAskAnswer(text.slice(0,5000),done))return true;}catch{}
    if(active===request)active=null;
    return false;
  }
  return {start,stop};
}
module.exports={createReadAloud};

