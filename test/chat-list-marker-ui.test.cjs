'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  require('node:test')('real chat ordered-list markers stay within message clipping bounds', { skip: process.platform !== 'win32' }, () => {
    const tmp = fs.realpathSync(os.tmpdir()), profile = fs.mkdtempSync(path.join(tmp, 'flow-list-marker-fixture-'));
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], { env, encoding: 'utf8', windowsHide:true, timeout: 30000 });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally {
      if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('flow-list-marker-fixture-')) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.argv[2]); app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_s,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    let externalRequests=0;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_d,reply)=>{externalRequests++;reply({cancel:true});});
    const win = new BrowserWindow({ show: false, width: 740, height: 540, webPreferences: {
      preload: path.join(root,'preload.js'), sandbox:true, contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true,
    }});
    win.webContents.setFrameRate(60);
    win.webContents.on('paint', () => {});
    win.webContents.startPainting();
    const settings={app:{mode:'hold',hotkey:'F23',micDeviceId:'',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    for(const [channel, fn] of Object.entries({
      'auth:session-status':()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},privateStorageRevision:1,baseUrl:'https://fixture.invalid'}),
      'settings:get':()=>settings,'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),'approval:auto-status':()=>({ok:true,available:true,enabled:false}),
      'dictation:status':()=>({state:'hidden'}),'capture:list-windows':()=>({ok:true,items:[]}),
      'tasks:list':()=>({ok:true,items:[]}),'approval:pending':()=>({ok:true,items:[]}),
    })) ipcMain.handle(channel,fn);
    await win.loadFile(path.join(root,'index.html'));
    const run=source=>win.webContents.executeJavaScript(source);
    const wait=async source=>{const end=Date.now()+5000;while(!await run(source)){assert.ok(Date.now()<end,source);await delay(15);}};
    await wait("document.getElementById('aiMagic-chat-input').checkVisibility()");
    assert.equal(await run('loadChatMarkdown().then(value=>!!value)'),true);
    const fixture = '1. One\n2. Two\n\n## Continued questions\n\n76. Alpha\n77. Beta\n\n## Triple digits\n\n99. Long text that wraps on narrower windows without colliding with the marker.\n100. Final item\n\n## Nested\n\n1. Outer item\n\n   100. Nested item\n   101. Second nested item\n\n## Large starting number\n\n999999998. First\n999999999. Second\n\n- Unordered item';
    const scan = `(() => {
      const body=document.querySelector('#list-fixture'), cr=body.getBoundingClientRect(), canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      const lists=[...body.querySelectorAll('ol')];
      return lists.map(ol=>{
        const lis=[...ol.children].filter(li=>li.tagName==='LI'), last=ol.start+lis.length-1;
        const li=lis.at(-1), marker=getComputedStyle(li,'::marker'), st=getComputedStyle(ol), box=li.getBoundingClientRect();
        ctx.font=marker.font || marker.fontWeight+' '+marker.fontSize+' '+marker.fontFamily;
        const width=ctx.measureText(last+'. ').width;
        const gutter=Number.parseFloat(st.paddingInlineStart);
        return {start:ol.start,last,gutter,width,within:box.left-width>=cr.left-0.5,available:gutter>=width+2,native:st.listStylePosition==='outside'&&st.listStyleType==='decimal',textFits:box.right<=cr.right+1};
      });
    })()`;
    await run(`(()=>{const msg=document.createElement('div');msg.className='aiMagic-chat-message ai';const body=document.createElement('div');body.className='aiMagic-chat-message-content';body.id='list-fixture';msg.append(body);document.getElementById('aiMagic-chat-messages').append(msg);window.listFixture=body;})()`);
    for (const width of [740,480]) {
      win.setContentSize(width,540); await delay(120);
      for (const theme of ['light','dark','system','coatcard-light','coatcard-dark','dark-modern-like','solarized-dark-like','monokai-like','high-contrast']) {
        await run(`applyTheme(${JSON.stringify(theme)})`);
        for (const streaming of [true,false]) {
          await run(`paintChatMarkdown(window.listFixture,${JSON.stringify(fixture)},${streaming})`);
          await delay(40);
          const rows=await run(scan);
          assert.deepEqual(rows.map(r=>r.start),[1,76,99,1,100,999999998]);
          for (const row of rows) assert.ok(row.within&&row.available&&row.native&&row.textFits, `${width}/${theme}/${streaming}: ${JSON.stringify(row)}`);
          assert.equal(await run("document.querySelector('#list-fixture ul').textContent.trim()"),'Unordered item');
        }
      }
    }
    win.destroy(); app.exit(0);
  }).catch(error=>{console.error(error);app.exit(1);});
}