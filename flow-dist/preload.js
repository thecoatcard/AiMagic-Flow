"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
let privateRevision=null,privateRevisionKnown=false,privateRevisionSequence=0;
electron_1.ipcRenderer.on('auth:session-changed',(_e,status)=>{const next=status?.privateStorageRevision??null;if(!privateRevisionKnown||next!==privateRevision)privateRevisionSequence++;privateRevisionKnown=true;privateRevision=next;});
const initialPrivateRevision=()=>{
  if(privateRevisionKnown)return Promise.resolve(privateRevision);
  const sequence=privateRevisionSequence;
  return Promise.resolve(electron_1.ipcRenderer.invoke('owner:revision')).then(value=>{
    if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
    privateRevisionKnown=true;privateRevision=value??null;return privateRevision;
  });
};
const invokeOwned=async(channel,...args)=>{
  const sequence=privateRevisionSequence,revision=await initialPrivateRevision();
  if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
  const result=await electron_1.ipcRenderer.invoke(channel,revision,...args);
  if(sequence!==privateRevisionSequence)throw Error('Private storage session changed.');
  return result;
};
electron_1.contextBridge.exposeInMainWorld('flowApi', {
    audio: {
        onStart: (cb) => electron_1.ipcRenderer.on('audio:start', (_e, deviceId) => cb(deviceId)),
        onStop: (cb) => electron_1.ipcRenderer.on('audio:stop', () => cb()),
        onList: (cb) => electron_1.ipcRenderer.on('audio:list', () => cb()),
        onCue: (cb) => electron_1.ipcRenderer.on('audio:cue', (_e, kind) => cb(kind)),
        onPlay: (cb) => electron_1.ipcRenderer.on('audio:play', (_e, buf, epoch) => cb(buf, epoch)),
        onFlush: (cb) => electron_1.ipcRenderer.on('audio:flush', () => cb()),
        onMute: (cb) => electron_1.ipcRenderer.on('audio:mute', (_e, muted) => cb(muted)),
        idle: (epoch) => electron_1.ipcRenderer.send('audio:idle', epoch),
        devices: (list) => electron_1.ipcRenderer.send('audio:devices', list),
        sendChunk: (chunk) => electron_1.ipcRenderer.send('audio:chunk', chunk),
        started: () => electron_1.ipcRenderer.send('audio:started'),
        stopped: () => electron_1.ipcRenderer.send('audio:stopped'),
        failed: (channel, message) => electron_1.ipcRenderer.send('audio:failed', channel, message),
    },
    overlay: {
        onStatus: (cb) => electron_1.ipcRenderer.on('overlay:status', (_e, s) => cb(s)),
        onLevel: (cb) => electron_1.ipcRenderer.on('overlay:level', (_e, v) => cb(v)),
        dragStart: () => electron_1.ipcRenderer.send('overlay:drag-start'),
        drag: (dx, dy) => electron_1.ipcRenderer.send('overlay:drag', { dx, dy }),
        dragEnd: () => electron_1.ipcRenderer.send('overlay:drag-end'),
        click: () => electron_1.ipcRenderer.send('overlay:click'),
        // The width of the pill, so the part of the window that takes the mouse matches what is drawn.
        pill: (width) => electron_1.ipcRenderer.send('overlay:pill', width),
        onWake: (cb) => electron_1.ipcRenderer.on('overlay:wake', () => cb()),
    },
    answer: {
        onReview: (cb) => electron_1.ipcRenderer.on('answer:review', () => cb()),
        onShow: (cb) => electron_1.ipcRenderer.on('answer:show', (_e, d) => cb(d)),
        onFade: (cb) => electron_1.ipcRenderer.on('answer:fade', () => cb()),
        onPointer: (cb) => electron_1.ipcRenderer.on('answer:pointer', (_e, inside) => cb(inside)),
        onOrigin: (cb) => electron_1.ipcRenderer.on('answer:origin', (_e, o) => cb(o)),
        rect: (box) => electron_1.ipcRenderer.send('answer:rect', box),
        copyText: (text) => electron_1.ipcRenderer.send('answer:copy-text', text),
        dragStart: (rect) => electron_1.ipcRenderer.send('answer:drag-start', rect),
        drag: (dx, dy) => electron_1.ipcRenderer.send('answer:drag', { dx, dy }),
        dragEnd: () => electron_1.ipcRenderer.send('answer:drag-end'),
        reminderDone: () => electron_1.ipcRenderer.send('reminder:done'),
        reminderSnooze: () => electron_1.ipcRenderer.send('reminder:snooze'),
        onSpeechEnd: (cb) => electron_1.ipcRenderer.on('answer:speech-end', () => cb()),
        copy: () => electron_1.ipcRenderer.send('answer:copy'),
        speak: () => electron_1.ipcRenderer.send('answer:speak'),
        stop: () => electron_1.ipcRenderer.send('answer:stop'),
        close: () => electron_1.ipcRenderer.send('answer:close'),
    },
    settings: {
        getStatus: () => electron_1.ipcRenderer.invoke('dictation:status'),
        onStatus: (cb) => {
            const listener = (_event, status) => cb(status);
            electron_1.ipcRenderer.on('dictation:status', listener);
            return () => electron_1.ipcRenderer.removeListener('dictation:status', listener);
        },
        copyLast: () => invokeOwned('dictation:copy-last'),
        retryLast: () => invokeOwned('dictation:retry-last'),
        discardRetry: () => invokeOwned('dictation:discard-retry'),
        stopKeyTest: () => electron_1.ipcRenderer.invoke('keytest:stop'),
        recordDebug: (seconds) => invokeOwned('debug:record', seconds),
        permissions: () => electron_1.ipcRenderer.invoke('permissions:check'),
        get: () => invokeOwned('settings:get'),
        set: (patch) => invokeOwned('settings:set', patch),
        listMics: () => electron_1.ipcRenderer.invoke('mics:list'),
        learnStyle: (samples) => invokeOwned('style:learn', samples),
        exportPersonal: () => invokeOwned('personal:export'),
        importPersonal: () => invokeOwned('personal:import'),
        onLevel: (cb) => electron_1.ipcRenderer.on('mic:level', (_e, v) => cb(v)),
        usage: () => invokeOwned('usage:get'),
        getPersonal: () => invokeOwned('personal:get'),
        setPersonal: (patch) => invokeOwned('personal:set', patch),
        openPermission: (name) => electron_1.ipcRenderer.invoke('permissions:open', name),
        testCue: () => electron_1.ipcRenderer.invoke('cue:test'),
        startKeyTest: () => electron_1.ipcRenderer.invoke('keytest:start'),
        onKeyTest: (cb) => electron_1.ipcRenderer.on('keytest:event', (_e, p) => cb(p)),
        getPrivateStorageStatus:()=>electron_1.ipcRenderer.invoke('owner:status'),
    getMemory: () => invokeOwned('memory:get'),
        removeNote: (id) => invokeOwned('memory:remove-note', id),
        removeReminder: (id) => invokeOwned('memory:remove-reminder', id),
        listHistory: (query) => invokeOwned('history:list', query),
        copyHistory: (id) => invokeOwned('history:copy', id),
        removeHistory: (id) => invokeOwned('history:remove', id),
        clearHistory: () => invokeOwned('history:clear'),
        correctHistory: (id, text) => invokeOwned('history:correct', id, text),
        getUpdate: () => electron_1.ipcRenderer.invoke('update:get'),
        checkUpdate: () => electron_1.ipcRenderer.invoke('update:check'),
        installUpdate: () => electron_1.ipcRenderer.invoke('update:install'),
        onUpdate: (cb) => electron_1.ipcRenderer.on('update:status', (_e, s) => cb(s)),
        onPage: (cb) => electron_1.ipcRenderer.on('settings:page', (_e, p) => cb(p)),
    },
});
//# sourceMappingURL=preload.js.map
