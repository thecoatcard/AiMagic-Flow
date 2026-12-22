'use strict';
const { spawn } = require('node:child_process');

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

// Offline Windows text-to-speech into the same 24 kHz PCM16 playback path as
// the voice model. No user data or model strings are passed to this process.
function synthesizeProgress(phrase, signal) {
  if (!Object.values(PROGRESS_PHRASES).includes(phrase) || signal?.aborted || process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(resolve => {
    let child, timer, done = false, size = 0;
    const chunks = [];
    const finish = (value = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try { if (child && child.exitCode == null) child.kill(); } catch {}
      resolve(value);
    };
    const abort = () => finish(null);
    const command = [
      '$ErrorActionPreference=\'Stop\';',
      '$s=New-Object -ComObject SAPI.SpVoice;',
      '$m=New-Object -ComObject SAPI.SpMemoryStream;',
      '$f=New-Object -ComObject SAPI.SpAudioFormat;',
      // SpeechAudioFormatType.SAFT24kHz16BitMono = 26. Raw PCM, not a wave file.
      '$f.Type=26;$m.Format=$f;$s.AudioOutputStream=$m;',
      '$null=$s.Speak($env:FLOW_PROGRESS_SPEECH);',
      '$m.Seek(0,0)|Out-Null;[byte[]]$bytes=$m.GetData();',
      '$o=[Console]::OpenStandardOutput();$o.Write($bytes,0,$bytes.Length);$o.Flush();',
    ].join('');
    try {
      child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command], {
        env: { ...process.env, FLOW_PROGRESS_SPEECH: phrase },
        windowsHide: true, stdio: ['ignore','pipe','ignore'],
      });
      child.stdout.on('data', bytes => { size += bytes.length; if (size > 480000) finish(null); else chunks.push(bytes); });
      child.once('error', abort);
      child.once('close', code => finish(code === 0 && size > 0 && size % 2 === 0 ? Buffer.concat(chunks) : null));
      timer = setTimeout(abort,8000);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    } catch { finish(null); }
  });
}
module.exports = { FOLLOWUP_RESEARCH_NOTE, progressPhrase, synthesizeProgress };
