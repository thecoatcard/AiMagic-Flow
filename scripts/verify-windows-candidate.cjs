'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { load } = require('js-yaml');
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
  console.log('Verified installer, blockmap presence, and manifest for ' + version);
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
