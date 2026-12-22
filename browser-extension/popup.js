'use strict';
const byId = id => document.getElementById(id);
const button = byId('action');
let tab, sharing = false, pending = false;
function render(state) {
  const valid = /^https?:/.test(tab?.url || '');
  sharing = !!state.tabId;
  byId('state').classList.toggle('live', sharing);
  byId('state').textContent = sharing ? (state.tabId === tab.id ? 'Sharing this tab' : 'Sharing another tab') : 'Not sharing';
  byId('site').textContent = state.origin || (valid ? new URL(tab.url).host : 'Open a website');
  byId('hint').textContent = sharing ? 'Only this site is shared. Changing sites or stopping here disconnects Flow.'
    : valid ? 'In Flow, choose Browser and Use current tab first. Then share this tab to let Flow read and interact with it.'
    : 'Browser settings, new tabs and local files cannot be shared.';
  button.classList.toggle('stop', sharing);
  button.textContent = sharing ? 'Stop sharing' : 'Share this tab';
  button.disabled = pending || state.changing || (!sharing && !valid);
  if (state.error) byId('error').textContent = state.error;
}
async function update(cmd) {
  if (pending) return;
  pending = true;
  button.disabled = true;
  const wasSharing = sharing;
  try {
    if (!tab) [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    const result = await chrome.runtime.sendMessage({cmd, tabId:tab.id, url:tab.url});
    pending = false;
    render(result);
    if (cmd === 'status' && wasSharing && !sharing)
      byId('error').textContent = 'Disconnected. Check that Flow is open in Use current tab mode.';
  } catch {
    pending = false;
    byId('error').textContent = 'Could not connect. Reopen this panel and try again.';
  }
}
button.onclick = () => {
  byId('error').textContent = '';
  void update(sharing ? 'stop' : 'share');
};
void update('status');
setInterval(() => void update('status'), 1200);
