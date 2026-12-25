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
function assertCleanBuildIdentity(value) {
  if (!value || value.dirty !== false || typeof value.commit !== 'string' || !SHA.test(value.commit)) throw Error('Packaging requires exact clean source identity.');
  return value;
}
async function beforePack(context) {
  // Use the actual application directory, not the calling shell or environment SHA.
  const directory = context.packager?.info?.appDir || context.appDir;
  if (!directory) throw Error('Missing application directory.');
  assertCleanBuildIdentity(makeBuildIdentity({directory}));
  require('./release-source-evidence.cjs').sourceEvidence(directory);
  // Production signer and independently verified paired backend release trust are absent.
  // No Test label or ambient environment can authorize packaging under this release policy.
  throw Error('Packaging unavailable pending separately approved release trust and isolated QA profile.');

}
module.exports = beforePack;
module.exports.makeBuildIdentity = makeBuildIdentity;
module.exports.readGit = readGit;

module.exports.assertCleanBuildIdentity = assertCleanBuildIdentity;
