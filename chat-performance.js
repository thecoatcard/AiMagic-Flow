'use strict';

const { performance } = require('node:perf_hooks');

function measuredOutputRate(result, elapsedMs, sawText, sawToolCall) {
  // Gateway usage distinguishes observed candidate output from estimated
  // counts and from reasoning tokens. Never use character counts or guesses.
  const usage = result?.usage;
  const count = usage?.output_tokens ?? usage?.outputTokens;
  if (!sawText || sawToolCall || result?.aborted || result?.state !== 'SUCCEEDED' ||
      !result?.text?.trim() || result?.toolCalls?.length || usage?.source !== 'observed' ||
      !Number.isSafeInteger(count) || count <= 0 ||
      !Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const tokensPerSecond = count * 1000 / elapsedMs;
  if (!Number.isFinite(tokensPerSecond) || tokensPerSecond <= 0) return null;
  return { outputTokens: count, elapsedMs, tokensPerSecond };
}

const CANCELLED = new Set(['not_run', 'cancelled', 'declined', 'expired']);
const FAILED = new Set(['error', 'failed', 'blocked', 'unavailable']);
function toolOutcome(value) {
  const state = value?.status;
  return value?.aborted || CANCELLED.has(state) ? 'cancelled' : state === 'unknown' ? 'unknown'
    : FAILED.has(state) ? 'failed' : 'done';
}

const APP_NAMES = Object.freeze({
  GMAIL: 'Gmail', NOTION: 'Notion', GOOGLEDRIVE: 'Google Drive',
  GOOGLECALENDAR: 'Google Calendar', GITHUB: 'GitHub', SLACK: 'Slack',
});
function toolName(call) {
  switch(call?.name){
    case 'composio_search': return 'Find connected-app tools';
    case 'composio_propose_action': {
      const app = typeof call.args?.tool === 'string' && /^[A-Z][A-Z0-9_]{1,119}$/.test(call.args.tool)
        ? APP_NAMES[call.args.tool.split('_')[0]] : undefined;
      // Only fixed app labels; a model cannot supply arbitrary activity text.
      return app ? app + ' action' : 'Connected-app action';
    }
    case 'web_search': return 'Web search';
    case 'control_start': return 'Start browser or desktop control';
    default: return 'Tool call';
  }
}

function createChatPerformance({emit = () => {}, now = () => performance.now(), enabled = true} = {}) {
  let metrics = null, sequence = 0;
  const skills = new Set();
  function send(channel,value){ if(enabled) emit(channel,value); }

  // One measurement per completed visible answer-only model request. Includes
  // gateway/network/model time for that stream, not tool waiting or other
  // tool rounds. The latest completed answer supersedes earlier attempts.
  async function measureStream(stream, params) {
    if(!enabled) return stream(params);
    metrics = null;
    let sawText = false, sawToolCall = false;
    const start = now();
    const result = await stream({...params,
      onChunk: (...args) => { if(typeof args[0] === 'string' && args[0]) sawText = true; params.onChunk?.(...args); },
      onToolCall: (...args) => { sawToolCall = true; params.onToolCall?.(...args); }
    });
    metrics = measuredOutputRate(result,now()-start,sawText,sawToolCall);
    return result;
  }

  function sanitizeMeta(meta) {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
    const out = {};
    if (typeof meta.taskId === 'string' && meta.taskId.trim()) out.taskId = meta.taskId.trim().slice(0, 80);
    if (Number.isInteger(meta.workerSlot) && meta.workerSlot >= 0 && meta.workerSlot < 64) out.workerSlot = meta.workerSlot;
    if (Array.isArray(meta.dependsOn)) {
      const deps = meta.dependsOn.filter(d => typeof d === 'string' && d.trim()).map(d => d.trim().slice(0, 80)).slice(0, 16);
      if (deps.length) out.dependsOn = deps;
    }
    return Object.keys(out).length ? out : null;
  }

  async function trackTool(label, task, signal, meta) {
    if(!enabled) return task();
    if(signal?.aborted) return task();
    const id = 'tool-' + (++sequence), start = now();
    const extra = sanitizeMeta(meta);
    send('chat:tool-activity',{ id, label, phase:'start', ...(extra || {}) });
    const finish = (status,result) => {
      const searchLabel=(label==='Web search'||label==='Search current news'||label==='Search public sources'||label==='Research current news')&&['no_results','insufficient','unavailable'].includes(result?.status)?label+({no_results:' — no results',insufficient:' — insufficient evidence',unavailable:' — unavailable'}[result.status]):label;
      send('chat:tool-activity',{ id,label:searchLabel,phase:'finish',status,durationMs:Math.max(0,now()-start), ...(extra || {}) });
    };
    try {
      const result = await task();
      finish(signal?.aborted && toolOutcome(result) === 'done' ? 'cancelled' : toolOutcome(result),result);
      return result;
    } catch(error) {
      finish(signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed');
      throw error;
    }
  }

  // Provider-native tool evidence proves a result, but does not expose
  // actual tool timing. Do not fabricate a duration.
  function observedTool(label) {
    send('chat:tool-activity',{id:'tool-' + (++sequence),label,phase:'finish',status:'done'});
  }
  function appliedSkill(id,name) {
    if(typeof id!=='string'||!id||typeof name!=='string'||!name||skills.has(id))return;
    skills.add(id);send('chat:tool-activity',{id:'skill-'+id,label:'Skill selected: '+name,kind:'skill',phase:'finish',status:'done'});
  }
  function publishMetrics() { if(metrics) send('chat:metrics',metrics); }
  return { measureStream,trackTool,observedTool,appliedSkill,publishMetrics };
}

module.exports = { createChatPerformance, measuredOutputRate, toolName, toolOutcome };
