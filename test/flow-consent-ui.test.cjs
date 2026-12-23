'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
if (!process.versions.electron) {
  require('node:test')('isolated consent modal: nine themes, denied foreign IPC, explicit allow and safe cancellation', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(tmp, 'flow-consent-ui-test-'));
    const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const r = require('node:child_process').spawnSync(require('electron'), [__filename, profile], {env, encoding:'utf8', windowsHide:true, timeout:60000});
      if (r.error) throw r.error;
      assert.equal(r.status, 0, r.stdout+r.stderr);
    } finally {
      if(path.dirname(fs.realpathSync(profile))===tmp && path.basename(profile).startsWith('flow-consent-ui-test-')) fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
} else {
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  const {showAutoConsentDialog}=require('../flow-consent-dialog');
  app.setPath('userData',process.argv[2]);
  app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const parent = new BrowserWindow({show:false,width:760,height:520,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    await parent.loadURL('about:blank');
    for (const theme of ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']) {
      let settled = false;
      const promise = showAutoConsentDialog({BrowserWindow,ipcMain,parent,theme}).then(value=>{settled=true;return value});
      const child = parent.getChildWindows()[0];
      assert.ok(child && child.isModal()); assert.equal(child.webContents.getLastWebPreferences().sandbox,true);
      await new Promise((resolve,reject)=>{
        if (!child.webContents.isLoading() && child.webContents.getURL()) return resolve();
        child.webContents.once('did-finish-load',resolve);
        child.webContents.once('did-fail-load',(_e,code)=>reject(Error('Child load error '+code)));
      });
      const run = source=>child.webContents.executeJavaScript(source);
      const v = await run(`(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);const root=document.documentElement,c=document.getElementById('cancel'),a=document.getElementById('enable'),p=document.querySelector('.dlg'),ref=document.createElement('span');ref.style.backgroundColor='var(--panel)';document.body.append(ref);return {theme:root.dataset.palette||root.className,focus:document.activeElement===c,surface:getComputedStyle(p).backgroundColor,expected:getComputedStyle(ref).backgroundColor,actions:!!a && !!c,privileged:typeof window.api!=='undefined'||typeof window.require!=='undefined',detail:document.getElementById('consent-detail').textContent}})()`);
      assert.equal(v.theme,theme==='dark'||theme==='light'?'theme-'+theme:theme==='system'?'':theme); assert.equal(v.surface,v.expected,theme+' modal surface matches active palette'); assert.equal(v.actions,true);assert.equal(v.privileged,false);assert.equal(v.focus,true,'Cancel has default focus');assert.match(v.detail,/Until turned off/);assert.match(v.detail,/sensitive actions/);
      const snapshotDir=process.env.AIMAGIC_UI_SNAPSHOT_DIR;
      if(snapshotDir&&['coatcard-dark','coatcard-light'].includes(theme)){const dest=fs.realpathSync(snapshotDir);assert.ok(dest.startsWith(fs.realpathSync(os.tmpdir())+path.sep));await sleep(200);const png=await child.webContents.capturePage();fs.writeFileSync(path.join(dest,'consent-'+theme+'.png'),png.toPNG());}
      ipcMain.emit('consent:auto-answer',{sender:parent.webContents,senderFrame:parent.webContents.mainFrame},true);
      ipcMain.emit('consent:auto-answer',{sender:child.webContents,senderFrame:parent.webContents.mainFrame},true);
      await sleep(20); assert.equal(settled,false,'foreign sender or frame cannot approve');
      if(theme==='monokai-like') child.close();
      else if(theme==='high-contrast') await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))").catch(()=>{});
      else if(theme==='coatcard-light') await run("document.getElementById('enable').click()").catch(()=>{});
      else await run("document.getElementById('cancel').click()").catch(()=>{});
      assert.equal(await promise,theme==='coatcard-light',theme);
      assert.equal(ipcMain.listenerCount('consent:auto-answer'),0);
    }
    parent.destroy();app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1)});
}
