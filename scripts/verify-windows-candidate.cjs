'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { load } = require('js-yaml');
const { listPackage, extractFile, statFile } = require('@electron/asar');
const {spawnSync}=require('node:child_process');
const {packagePath,readPackageInventory}=require('./release-package-evidence.cjs');
const {sourceEvidence}=require('./release-source-evidence.cjs');
const { FILE, validateBuildIdentity } = require('../build-identity');
const { readGit } = require('./write-build-identity.cjs');
const { version } = require('../package.json');
const candidateName = 'AiMagic-Flow-Setup-' + version + '-x64.exe';
const dist = resolve('dist');

async function verify() {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const lock = require('../package-lock.json');
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  const yaml = load(await fs.readFile(join(dist, 'latest.yml'), 'utf8'));
  const exe = join(dist, candidateName);
  const sum = createHash('sha512');
  for await (const chunk of createReadStream(exe)) sum.update(chunk);
  const sha512 = sum.digest('base64');
  assert.equal(yaml.version, version);
  assert.equal(yaml.path, candidateName);
  assert.equal(yaml.sha512, sha512);
  assert.equal(yaml.files?.length, 1);
  assert.equal(yaml.files[0].url, candidateName);
  assert.equal(yaml.files[0].size, (await fs.stat(exe)).size);
  assert.equal(yaml.files[0].sha512, sha512);
  assert.ok((await fs.stat(exe + '.blockmap')).size > 0);
  const archive = join(dist,'win-unpacked','resources','app.asar');
  const build = validateBuildIdentity(JSON.parse(extractFile(archive,FILE).toString()),version);
  assert.ok(build && build.commit && build.dirty===false, 'Missing clean packaged build identity.');
  assert.equal(readGit(resolve('.')).dirty,false,'Candidate checkout is dirty');
  const source=sourceEvidence(resolve('.'));
  for(const [name,expected] of [['flow-dist/flow-engine.js',source.engineBundleSha256],['flow-dist/chat-markdown-renderer.js',source.rendererBundleSha256],['flow-dist/chat-mermaid.js',source.mermaidBundleSha256]]) assert.equal(createHash('sha256').update(extractFile(archive,name,false)).digest('hex'),expected,'Packaged bundle differs from checked source: '+name);
  assert.equal(build.commit,readGit(resolve('.')).commit, 'Packaged build source checkout mismatch');
  if(process.env.AIMAGIC_BUILD_LABEL) assert.equal(build.label,process.env.AIMAGIC_BUILD_LABEL);
  console.log('Verified ASAR build identity: '+JSON.stringify(build));
  const entries=listPackage(archive).map(name=>name.replaceAll('\\','/').replace(/^\//,''));
  for(const name of ['flow-live-tools.js','flow-live-voice.js','live-voice-attachment.js','live-voice-attachment-ui.js','flow-voice-wiring.js','flow-google-read-scope.js','flow-skills.js','flow-general-skills.js','flow-skill-manifest.js','flow-skill-manifest.json','anthropic-skills.js','skills-ui.js','skills-ui.css','chat-artifacts.js','chat-artifact-palettes.js','chat-pptx-renderer.js','chat-title.js','document-skills/aimagic/visual-presentation/SKILL.md','chat-pdf-renderer.js','chat-artifact-news.js','chat-research-artifact.js','chat-artifact-semantic-intent.js','chat-artifact-bundle.js','chat-pptx-pdf-mirror.js','chat-public-rss.js','chat-artifact-open.js','flow-vault.js','document-skills/anthropic/NOTICE.md','flow-auto-approval.js','flow-approval-identity.js','flow-approvals.js','flow-chat-continuation.js','renderer.js','preload.js','flow-hig-polish.css','flow-read-provenance.js','flow-assistant-answer-policy.js','flow-dist/flow-engine.js','scheduled-tasks-device.js','chat-render-scheduler.js','chat-event-batcher.js','chat-performance.js','chat-error-policy.js','chat-activity.js','flow-composio-tools.js','chat-static-vector.mjs','chat-vector-repair.mjs','chat-chart-export.mjs','chat-visual-regeneration.js','svg-source-intent.js','flow-dist/chat-markdown-renderer.js','flow-dist/chat-mermaid.js','flow-dist/widget-frame.html'])
    assert.ok(entries.includes(name),'Missing runtime file: '+name);
  const {anthropicSkills}=require('../anthropic-skills');
  assert.equal(anthropicSkills.length,19);
  assert.ok(entries.includes('document-skills/anthropic/THIRD_PARTY_NOTICES.md'));
  for(const skill of anthropicSkills){
    if(skill.id==='anthropic-doc-coauthoring')continue;
    for(const file of ['SKILL.md','LICENSE.txt']){
      const required='document-skills/anthropic/'+skill.id.slice('anthropic-'.length)+'/'+file;
      assert.ok(entries.includes(required),'Missing skill reference: '+required);
    }
  }
  for(const name of ['.git','.agents','.claude','AGENTS.md','CLAUDE.md'])
    assert.ok(!entries.some(entry=>entry===name||entry.startsWith(name+'/')),'Unexpected development content: '+name);
  // Independently inspect every archive entry. Actual promotion additionally
  // requires trusted platform publisher proof and the signed full inventory.
  for(const name of entries){
    packagePath('asar/'+name);
    const stat=statFile(archive,name,false);
    assert.ok(stat&&!stat.link,'Archive link prohibited: '+name);
  }
  for(const name of ['flow-window-bounds.js','release-startup.js'])assert.ok(entries.includes(name),'Missing release runtime file: '+name);
  const inventory=readPackageInventory(archive,join(dist,'win-unpacked','resources'),['browser-extension','browser-host','playwright-browsers']);
  console.log('Observed complete package inventory hash: '+inventory.sha256);
  const blockCheck=spawnSync(process.platform==='win32'?'python':'python3',[resolve('scripts/verify-release-blockmap.py'),exe,exe+'.blockmap'],{encoding:'utf8',windowsHide:true,timeout:120000});
  assert.equal(blockCheck.status,0,'Block map byte verification unavailable or invalid');
  // No local fixture or checksum can establish a production signature or
  // independent backend compatibility. No approved publisher pin is shipped.
  throw Error('Package promotion unavailable: independently trusted publisher and paired backend proof are absent.');
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
