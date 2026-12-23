'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { FILE, LABEL, SHA, validateBuildIdentity } = require('../build-identity');
function readGit(directory) {
  const git = args => execFileSync('git', args, { cwd: directory, encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','ignore'] }).trim();
  try {
    const commit = git(['rev-parse','--verify','HEAD']);
    if (!SHA.test(commit)) throw Error('Unknown commit');
    return { commit, dirty: !!git(['status','--porcelain','--untracked-files=normal']) };
  } catch { return { commit:null, dirty:true }; }
}
function makeBuildIdentity({directory, env=process.env, now=()=>new Date(), git=readGit}) {
  const version = JSON.parse(fs.readFileSync(path.join(directory,'package.json'),'utf8')).version;
  const label = env.AIMAGIC_BUILD_LABEL || null;
  if (label !== null && (typeof label !== 'string' || !LABEL.test(label))) throw Error('AIMAGIC_BUILD_LABEL must be a Test number, for example Test6.');
  const {commit, dirty} = git(directory);
  const metadata = validateBuildIdentity({schema:1,version,label,commit,builtAt:now().toISOString(),dirty},version);
  if (!metadata) throw Error('Could not verify candidate build identity.');
  return metadata;
}
async function beforePack(context) {
  // Use the actual application directory, not the calling shell or environment SHA.
  const directory = context.packager?.info?.appDir || context.appDir;
  if (!directory) throw Error('Missing application directory.');
  const metadata = makeBuildIdentity({directory});
  fs.writeFileSync(path.join(directory,FILE),JSON.stringify(metadata)+'\n','utf8');
  console.log('Flow build identity: '+[metadata.version, metadata.label, metadata.commit?.slice(0,12), metadata.dirty?'modified source':null, metadata.builtAt].filter(Boolean).join(' / '));
}
module.exports = beforePack;
module.exports.makeBuildIdentity = makeBuildIdentity;
module.exports.readGit = readGit;
