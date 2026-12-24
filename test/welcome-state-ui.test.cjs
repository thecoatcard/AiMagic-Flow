'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Render the real packaged HTML, CSS and preload. No account, network, capture,
// microphone or production data; only synthetic IPC replies and intercepted clicks.
if (!process.versions.electron) {
  require('node:test')('welcome action collection keeps theme contrast, responsive layout and accessible action semantics', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir());
    const profile = fs.mkdtempSync(path.join(tmp, 'flow-welcome-fixture-'));
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    if (env.AIMAGIC_WELCOME_SNAPSHOTS === '1') {
      env.AIMAGIC_WELCOME_SNAPSHOT_DIR = fs.mkdtempSync(path.join(tmp, 'flow-welcome-snapshots-'));
      console.log('SNAPSHOTS='+env.AIMAGIC_WELCOME_SNAPSHOT_DIR);
    }
    try {
      const out = require('node:child_process').spawnSync(require('electron'), [__filename, profile], { env, windowsHide: true, encoding: 'utf8', timeout: 90000 });
      if (out.error) throw out.error;
      assert.equal(out.status, 0, out.stdout + out.stderr);
      console.log(out.stdout);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-welcome-fixture-'))
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
  ipcMain.handle('owner:revision',()=>1);
    let external = 0;
    session.defaultSession.setPermissionRequestHandler((_w, _p, reply) => reply(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_d, reply) => { external++; reply({ cancel: true }); });
    const root = path.resolve(__dirname, '..');
    const win = new BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true,
      webPreferences: { preload: path.join(root, 'preload.js'), sandbox: true, contextIsolation: true, offscreen: true, backgroundThrottling: false } });
    const settings = { app: { mode: 'hold', hotkey: 'F23', guideDismissed: true, keepHistory: false }, hotkeys: [{ id: 'F23', label: 'Copilot' }], signedIn: true, packaged: true };
    for (const [channel, fn] of Object.entries({
      'auth:session-status': () => ({ authenticated: true, phase: 'authenticated', email:'preview@example.invalid',user:{accountId:'fixture-preview'},privateStorageRevision:1,baseUrl:'https://fixture.invalid' }),
      'settings:get': () => settings, 'personal:get': () => ({ recentApps: [], dictionary: [], snippets: [], appTones: [] }),
      'shortcuts:get': () => ({ shortcuts: { screenshotSolve: 'Ctrl+Alt+Z' } }),
      'window:is-maximized': () => false, 'update:get': () => ({ state: 'idle' }),
      'gates:get': () => ({ ok: true, gates: { apps: true, liveVoice: true } }),
      'approval:auto-status': () => ({ ok: true, available: true, enabled: false, expiresAt: null }),
      'dictation:status': () => ({ state: 'hidden' }), 'tasks:list': () => ({ ok: true, items: [] }),
    })) ipcMain.handle(channel, (_e, ...args) => fn(...args));
    const run = fn => win.webContents.executeJavaScript('(' + fn.toString() + ')()');
    const waitFor = async fn => { const end = Date.now() + 7000; while (!await run(fn)) { assert.ok(Date.now() < end, 'Timed out: ' + fn); await delay(25); } };
    await win.loadFile(path.join(root, 'index.html'));
    await waitFor(() => document.querySelector('.aiMagic-chat-welcome').checkVisibility() && !document.getElementById('auth-gate').checkVisibility());
    await waitFor(() => document.getElementById('aimagic-welcome-kbd').textContent === 'Ctrl+Alt+Z');
    const snapshotDir = process.env.AIMAGIC_WELCOME_SNAPSHOT_DIR;
    const screenshot = async name => {
      if (!snapshotDir) return;
      const dir = fs.realpathSync(snapshotDir), fixtureParent = path.dirname(fs.realpathSync(process.argv[2]));
      assert.ok(path.dirname(dir) === fixtureParent && path.basename(dir).startsWith('flow-welcome-snapshots-'));
      const pending = new Promise(resolve => win.webContents.once('paint', (_e, _dirty, image) => resolve(image)));
      win.webContents.invalidate();
      const image = await Promise.race([pending, delay(1200).then(() => win.webContents.capturePage())]);
      assert.ok(!image.isEmpty(), 'Screenshot unavailable');
      fs.writeFileSync(path.join(dir, name + '.png'), image.toPNG());
    };
    const measure = () => run(() => {
      const cs = getComputedStyle, canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const rgb = color => { ctx.clearRect(0,0,1,1); ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0,0,1,1); return [...ctx.getImageData(0,0,1,1).data].slice(0,3); };
      const lum = color => rgb(color).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((sum,v,i) => sum + v * [.2126,.7152,.0722][i],0);
      const ratio = (a,b) => { const nums = [lum(a),lum(b)].sort((x,y)=>x-y); return (nums[1]+.05)/(nums[0]+.05); };
      const rect = e => { const r = e.getBoundingClientRect(); return { left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height }; };
      const welcome = document.querySelector('.aiMagic-chat-welcome'), list = welcome.querySelector('.welcome-list'), frame = document.querySelector('.aimagic-frame');
      const pane = document.getElementById('aiMagic-chat-messages');
      const token = name => { const el = document.createElement('i'); el.style.color = 'var('+name+')'; frame.append(el); const color = cs(el).color; el.remove(); return color; };
      const canvasColor = token('--flow-ui-canvas');
      const buttons = [...list.querySelectorAll('button')].map(button => {
        const b = rect(button), icon = button.querySelector('.welcome-icon'), text = button.querySelector('.welcome-copy > span'), title = button.querySelector('strong'), meta = button.querySelector('.welcome-meta');
        const background = cs(button).backgroundColor === 'rgba(0, 0, 0, 0)' ? cs(list).backgroundColor : cs(button).backgroundColor;
        return { action: button.dataset.welcomeAction, rect:b, title:ratio(cs(title).color,background), body:ratio(cs(text).color,background), meta:ratio(cs(meta).color,background), icon:ratio(cs(icon).color,cs(icon).backgroundColor),
          clipped:[text,title,meta].some(e=>e.scrollWidth>e.clientWidth+1), inside:rect(icon).left>=b.left&&rect(meta).right<=b.right+1, visible:button.checkVisibility() };
      });
      return { width:innerWidth, height:innerHeight, welcome:rect(welcome), pane:rect(pane), list:rect(list), columns:cs(list).gridTemplateColumns.split(' ').filter(Boolean).length,
        overflow:document.documentElement.scrollWidth>innerWidth||pane.scrollWidth>pane.clientWidth+1,
        title:ratio(cs(welcome.querySelector('h2')).color,canvasColor), subtitle:ratio(cs(welcome.querySelector('p')).color,canvasColor), buttons };
    });
    const themes = ['dark','light','system','coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
    for (const [size,width,height,expectedColumns] of [['large',1440,900,3],['compact',720,500,1]]) {
      win.setContentSize(width,height); await delay(180);
      for (const theme of themes) {
        await win.webContents.executeJavaScript('applyTheme('+JSON.stringify(theme)+')'); await delay(110);
        const m = await measure(), tag=size+' '+theme;
        assert.equal(m.columns,expectedColumns,tag+' responsive columns '+JSON.stringify(m));
        assert.equal(m.overflow,false,tag+' horizontal overflow');
        assert.ok(m.title>=4.5 && m.subtitle>=4.5,tag+' heading contrast '+JSON.stringify(m));
        assert.deepEqual(m.buttons.map(b=>b.action),['capture','voice','dictation']);
        for (const b of m.buttons) {
          assert.ok(b.visible&&b.inside&&!b.clipped&&b.rect.width>=44&&b.rect.height>=44,tag+' inaccessible action '+JSON.stringify(b));
          assert.ok(b.rect.left>=m.pane.left-1&&b.rect.right<=m.pane.right+1,tag+' action outside chat column');
          for (const k of ['title','body','meta']) assert.ok(b[k]>=4.5,tag+' '+b.action+' '+k+' contrast '+b[k]);
          assert.ok(b.icon>=3,tag+' '+b.action+' icon contrast '+b.icon);
        }
        if (['light','dark','coatcard-light','coatcard-dark','high-contrast'].includes(theme)) await screenshot(size+'-'+theme);
      }
    }
    // Confirm a configured accelerator updates after initial render, and actual
    // native buttons delegate to existing target actions without live IPC.
    await run(() => {
      window.__welcomeCalls=[];
      for (const [id,action] of [['aiMagic-chat-camera-btn','capture'],['aiMagic-chat-mic-btn','voice']]) {
        document.getElementById(id).addEventListener('click', e => { e.preventDefault(); e.stopImmediatePropagation(); window.__welcomeCalls.push(action); }, true);
      }
      renderAppShortcuts({ screenshotSolve: 'Alt+Shift+Z' });
    });
    assert.equal(await run(()=>document.getElementById('aimagic-welcome-kbd').textContent),'Alt+Shift+Z');
    // The hidden Electron fixture cannot deliver OS keyboard presses, but
    // native button semantics remain keyboard-operable. Verify keyboard
    // focus styling and actual click delegation independently.
    const semantics = await run(()=>[...document.querySelectorAll('.welcome-list button')].map(b=>({tag:b.tagName,type:b.type,tabIndex:b.tabIndex,disabled:b.disabled})));
    assert.deepEqual(semantics,Array(3).fill({tag:'BUTTON',type:'button',tabIndex:0,disabled:false}));
    await run(()=>{
      const b=document.querySelector('[data-welcome-action="capture"]');
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true})); b.focus(); b.click();
    });
    await run(()=>{
      const b=document.querySelector('[data-welcome-action="voice"]');
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true})); b.focus(); b.click();
    });
    // Offscreen windows do not receive native focus modality. Force only
    // the real Chromium :focus-visible CSS pseudo state to inspect the ring.
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('DOM.enable');
    await win.webContents.debugger.sendCommand('CSS.enable');
    const {root:documentNode}=await win.webContents.debugger.sendCommand('DOM.getDocument');
    const {nodeId}=await win.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:documentNode.nodeId,selector:'[data-welcome-action="voice"]'});
    await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus','focus-visible']});
    const focus=await run(()=>{const b=document.querySelector('[data-welcome-action="voice"]'),s=getComputedStyle(b);return {outline:s.outlineStyle,outlineWidth:s.outlineWidth};});
    assert.deepEqual(focus,{outline:'solid',outlineWidth:'2px'});
    win.webContents.debugger.detach();
    assert.deepEqual(await run(()=>window.__welcomeCalls),['capture','voice']);
    await run(()=>document.querySelector('[data-welcome-action="dictation"]').click());
    await waitFor(()=>document.getElementById('page-dictation').checkVisibility());
    assert.equal(external,0,'Unexpected external network request');
    console.log('18 actual renderer combinations (nine themes x two sizes), theme contrast, native button and keyboard focus semantics, actual click delegation, mutable shortcut and dictation navigation.');
    win.destroy(); app.exit(0);
  }).catch(e=>{ console.error(e); app.exit(1); });
}
