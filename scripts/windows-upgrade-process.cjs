'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

// The watcher opens a process handle only after checking the exact executable
// path. It never terminates or interacts with an installed app or user profile.
function watchInstallerExit(executable, { timeoutMs = 150_000 } = {}) {
  assert.equal(process.platform, 'win32');
  assert.ok(path.isAbsolute(executable));
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0);
  const script = `
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($env:AIMAGIC_TEST_INSTALLER_PATH)
$name = [IO.Path]::GetFileNameWithoutExtension($target)
$deadline = [DateTime]::UtcNow.AddMilliseconds([int]$env:AIMAGIC_TEST_INSTALLER_TIMEOUT)
[Console]::WriteLine('ARMED')
while ([DateTime]::UtcNow -lt $deadline) {
  foreach ($candidate in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      # Pin the process handle first so a short-lived process cannot cause PID reuse.
      $null = $candidate.Handle
      $actual = $candidate.Path
      if (!$actual -or ![string]::Equals([IO.Path]::GetFullPath($actual), $target, [StringComparison]::OrdinalIgnoreCase)) { continue }
    } catch { continue }
    [Console]::WriteLine("STARTED $($candidate.Id)")
    $remaining = [Math]::Max(1, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
    if (!$candidate.WaitForExit($remaining)) { throw "Verified installer process $($candidate.Id) did not exit" }
    [Console]::WriteLine("EXITED $($candidate.Id) $($candidate.ExitCode)")
    if ($candidate.ExitCode -ne 0) { throw "Verified installer returned exit code $($candidate.ExitCode)" }
    exit 0
  }
  Start-Sleep -Milliseconds 150
}
throw 'No process with the exact expected updater installer path was observed'
`;
  const runner = spawn('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {
    windowsHide:true, stdio:['ignore','pipe','pipe'], env:{...process.env,AIMAGIC_TEST_INSTALLER_PATH:executable,AIMAGIC_TEST_INSTALLER_TIMEOUT:String(timeoutMs)},
  });
  let output = '', errors = '', armedResolve, armedReject, doneResolve, doneReject, observed;
  const armed = new Promise((resolve,reject) => { armedResolve = resolve; armedReject = reject; });
  const done = new Promise((resolve,reject) => { doneResolve = resolve; doneReject = reject; });
  // A failed watcher can exit before the baseline finishes quitting. Attach a
  // rejection handler immediately; callers still await the original promises.
  armed.catch(()=>{}); done.catch(()=>{});
  const fail = error => { armedReject(error); doneReject(error); };
  const timer = setTimeout(() => { runner.kill(); fail(new Error('Installer observation watchdog expired')); }, timeoutMs+5000);
  runner.stdout.on('data',chunk => {
    output += chunk;
    if (/^ARMED\r?$/m.test(output)) armedResolve();
    const match = /^EXITED (\d+) (-?\d+)\r?$/m.exec(output);
    if (match) observed = { pid:Number(match[1]), exitCode:Number(match[2]) };
  });
  runner.stderr.on('data',chunk => { errors = (errors + chunk).slice(-4000); });
  runner.once('error',error => { clearTimeout(timer); fail(error); });
  runner.once('close',code => {
    clearTimeout(timer);
    if (code === 0 && observed?.exitCode === 0) doneResolve(observed);
    else fail(new Error('Installer observation failed: '+(output+' '+errors).trim()));
  });
  return { armed, done, cancel:()=>{clearTimeout(timer);runner.kill();} };
}

module.exports = { watchInstallerExit };
