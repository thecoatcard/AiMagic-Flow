'use strict';
const fs = require('node:fs');
const path = require('node:path');
const FILE = 'flow-build-metadata.json';
const LABEL = /^Test[1-9][0-9]{0,5}$/;
const SHA = /^[a-f0-9]{40}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function validateBuildIdentity(raw, version) {
  if (!raw || raw.schema !== 1 || raw.version !== version ||
      !(raw.label === null || LABEL.test(typeof raw.label === 'string' ? raw.label : '')) ||
      !(raw.commit === null || SHA.test(typeof raw.commit === 'string' ? raw.commit : '')) ||
      typeof raw.builtAt !== 'string' || !UTC.test(raw.builtAt) || !Number.isFinite(Date.parse(raw.builtAt)) ||
      typeof raw.dirty !== 'boolean' || (raw.label !== null && raw.commit === null)) return null;
  return { schema:1, version, label:raw.label, commit:raw.commit, builtAt:raw.builtAt, dirty:raw.dirty };
}
function loadBuildIdentity(app) {
  if (!app.isPackaged) return null;
  try { return validateBuildIdentity(JSON.parse(fs.readFileSync(path.join(app.getAppPath(),FILE),'utf8')),app.getVersion()); }
  catch { return null; }
}
module.exports = { FILE, LABEL, SHA, validateBuildIdentity, loadBuildIdentity };
