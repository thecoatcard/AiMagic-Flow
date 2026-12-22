'use strict';

// Shared policy across typed chat and delegated voice work. Extra gathering is
// intentionally limited to the current request and existing permission gates.
const FOLLOWUP_RESEARCH_NOTE = [
  'When using tools to answer an information request, gather the directly relevant context needed for a likely follow-up (such as a source date, current status or related detail).',
  'Do not delay a simple answer or make unrelated searches. Prefer information already retrieved. Only do additional read-only lookups that are narrowly related to the user\'s request; never inspect private apps, accounts or files beyond its scope.',
  'Never make additional writes, send messages or start control tasks to anticipate a follow-up. Keep all approvals and tool gates; report only what was actually retrieved or completed.',
].join(' ');

const PROGRESS_PHRASES = Object.freeze({
  'Requesting an answer': 'I am working on your request.',
  'Finding connected-app actions': 'I am checking the available connected-app actions.',
  'Preparing a connected-app action': 'I am preparing the connected-app action.',
  'Waiting for your approval': 'I am waiting for your approval in Flow.',
  'Searching the web': 'I am searching the web.',
  'Preparing browser or desktop control': 'I am preparing the control request.',
  'Received connected-app search results': 'I found available connected-app actions.',
  'No connected-app actions found': 'No connected-app actions were found.',
  'Received web search results': 'I have web search results.',
  'Web search found no results': 'The web search returned no results.',
  'Connected-app action finished': 'The connected-app action finished.',
  'Connected-app action failed': 'The connected-app action failed.',
  'Tool reported an error': 'One of the tool requests reported an error.',
  'Action outcome unconfirmed': 'The action outcome is not yet confirmed.',
  'Action was not run': 'The action was not run.',
  'Preparing the next response': 'I am reviewing the results.',
  'Writing the response': 'I am preparing the answer.',
  'Control task started; see task status': 'The control task has started.',
  'Checking a tool request': 'I am checking the tool request.',
  'Tool returned a response': 'I received a tool response.',
});
function progressPhrase(label) {
  if (typeof label !== 'string') return '';
  if (/^Received \d+ connected-app search results?$/.test(label)) return PROGRESS_PHRASES['Received connected-app search results'];
  if (/^Received \d+ web search results?$/.test(label)) return PROGRESS_PHRASES['Received web search results'];
  return Object.hasOwn(PROGRESS_PHRASES,label) ? PROGRESS_PHRASES[label] : '';
}

/** Validated RIFF/WAVE, 24 kHz mono PCM16, with only the audio data copied. */
function wavToPcm(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.length > 480000) return null;
  if (bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)+8!==bytes.length) return null;
  let format=false, pcm=null;
  for(let pos=12;pos+8<=bytes.length;) {
    const name=bytes.toString('ascii',pos,pos+4),size=bytes.readUInt32LE(pos+4),start=pos+8,end=start+size;
    if(end>bytes.length)return null;
    if(name==='fmt '){
      if(format||size<16||bytes.readUInt16LE(start)!==1||bytes.readUInt16LE(start+2)!==1||bytes.readUInt32LE(start+4)!==24000||bytes.readUInt32LE(start+8)!==48000||bytes.readUInt16LE(start+12)!==2||bytes.readUInt16LE(start+14)!==16)return null;
      format=true;
    }else if(name==='data'){
      if(pcm||!size||size%2)return null;
      pcm=Buffer.from(bytes.subarray(start,end));
    }
    pos=end+(size%2);
  }
  return format&&pcm?pcm:null;
}

// Use the same TTS engine as Read Aloud. Only fixed progress phrases may leave
// the device; no raw tool results, user text, or promises are voiced here.
async function synthesizeProgress(phrase, signal, {gateway}={}) {
  if (!Object.values(PROGRESS_PHRASES).includes(phrase)||signal?.aborted)return null;
  if(typeof gateway==='function'){
    const timeout=AbortSignal.timeout(8000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
    try{
      const clip=await gateway(phrase,combined);
      if(signal?.aborted)return null;
      const pcm=wavToPcm(clip);
      if(pcm&&!combined.aborted)return pcm;
    }catch{}
  }
  return null;
}
module.exports = { FOLLOWUP_RESEARCH_NOTE, progressPhrase, synthesizeProgress, wavToPcm };
