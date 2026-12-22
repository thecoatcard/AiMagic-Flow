'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { watchInstallerExit } = require('../scripts/windows-upgrade-process.cjs');

// Use a harmless disposable process, never real installers or app profiles.
test('Windows installer observer ignores a same-name process from another path and waits for the exact process exit', {skip:process.platform!=='win32'}, async()=>{
  const temp = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(temp,'flow-updater-observer-'));
  const name = 'flow-upgrade-' + randomUUID() + '.exe';
  const expected = path.join(scratch,'expected path',name), other = path.join(scratch,'other path',name);
  const ping = path.join(process.env.SystemRoot,'System32','ping.exe');
  let observer, wrong, correct;
  try {
    await fs.mkdir(path.dirname(expected)); await fs.mkdir(path.dirname(other));
    await fs.copyFile(ping,expected); await fs.copyFile(ping,other);
    observer=watchInstallerExit(expected,{timeoutMs:12_000});
    await observer.armed;
    wrong=spawn(other,['-n','7','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
    await sleep(650);
    correct=spawn(expected,['-n','3','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
    const observed=await observer.done;
    assert.deepEqual(observed,{pid:correct.pid,exitCode:0});
    assert.notEqual(observed.pid,wrong.pid);
  } finally {
    observer?.cancel();
    for(const child of [correct,wrong]) if(child?.exitCode===null){const done=new Promise(resolve=>child.once('close',resolve));child.kill();await done;}
    const actual=await fs.realpath(scratch);
    assert.equal(path.dirname(actual),temp);
    assert.ok(path.basename(actual).startsWith('flow-updater-observer-'));
    await fs.rm(actual,{recursive:true,force:true,maxRetries:5});
  }
});

test('Windows installer observer fails closed when it cannot observe the exact installer process', {skip:process.platform!=='win32'}, async()=>{
  const never = path.join(os.tmpdir(),'missing-flow-installer-' + randomUUID() + '.exe');
  const observer = watchInstallerExit(never,{timeoutMs:900});
  try {
    await observer.armed;
    await assert.rejects(observer.done,/No process with the exact expected updater installer path was observed/);
  } finally { observer.cancel(); }
});
