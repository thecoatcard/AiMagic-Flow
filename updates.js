const NOTES_LIMIT = 4000;

// electron-updater gives release notes as an HTML string, or as a list of { version, note }.
// The page shows plain text only, so strip tags and decode the few entities GitHub uses.
function notesToText(notes) {
  const raw = Array.isArray(notes)
    ? notes.map((item) => (item && item.note) || '').join('\n\n')
    : typeof notes === 'string' ? notes : '';
  return raw
    .replace(/<\s*(br|\/p|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, NOTES_LIMIT);
}

function startUpdates(app, ipcMain, _send, {isTrusted=()=>false}={}) {
  // No independently installed production trust root exists in this release.
  // Do not import the updater, attach listeners, check, download or auto-install.
  const status=Object.freeze({state:'unavailable',version:app.getVersion(),build:require('./build-identity').loadBuildIdentity(app),checkedAt:null,latest:null,releaseDate:null,notes:'',size:null,message:'Updates require a verified release promotion. Automatic updates are unavailable.'});
  const guarded=event=>isTrusted(event)===true?status:null;
  for(const channel of ['update:get','update:check','update:install'])ipcMain.handle(channel,guarded);
}
module.exports = { startUpdates, notesToText };
