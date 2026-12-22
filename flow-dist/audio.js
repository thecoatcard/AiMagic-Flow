"use strict";
// Hidden renderer: mic -> 16 kHz mono PCM16, 40 ms per chunk -> main process.
(() => {
    let current = null;
    // Live Voice mute: the track stays open (the call owns the mic) but carries silence.
    let muted = false;
    async function getInput(deviceId) {
        const audio = (id) => ({
            deviceId: id ? { exact: id } : undefined,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
        });
        try {
            return await navigator.mediaDevices.getUserMedia({ audio: audio(deviceId) });
        }
        catch (e) {
            // Saved mic was unplugged: use the system default rather than failing.
            if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(e?.name))
                throw e;
            return navigator.mediaDevices.getUserMedia({ audio: audio() });
        }
    }
    async function start(deviceId) {
        if (current) await stop();
        const ctx = new AudioContext({ sampleRate: 16000 });
        const run = current = { ctx };
        // Load the processor while Windows opens the device. If either fails, both
        // settle before teardown so even a late permission grant releases its track.
        const [input, loaded, resumed] = await Promise.allSettled([
            getInput(deviceId),
            Promise.resolve().then(() => ctx.audioWorklet.addModule('audio-worklet.js')),
            Promise.resolve().then(() => ctx.state === 'suspended' ? ctx.resume() : undefined),
        ]);
        if (input.status === 'rejected') throw input.reason;
        run.stream = input.value;
        if (loaded.status === 'rejected') throw loaded.reason;
        if (resumed.status === 'rejected') throw resumed.reason;
        if (ctx.state !== 'running' || (ctx.sampleRate && ctx.sampleRate !== 16000))
            throw new Error('Microphone audio context is unavailable');
        const track = run.stream.getAudioTracks?.()[0] ?? run.stream.getTracks()[0];
        if (!track || track.readyState === 'ended') throw new Error('Microphone stream ended');
        track.enabled = !muted;
        const node = run.node = new AudioWorkletNode(ctx, 'pcm16-chunker', {
            processorOptions: { chunkSamples: 640 },
        });
        const failed = (message) => {
            if (run !== current || run.failed) return;
            run.failed = true;
            if (run.finishFlush) run.finishFlush(new Error(message));
            else {
                flowApi.audio.failed('audio:stream', message);
                void stop(false).catch(() => {});
            }
        };
        track.onended = () => failed('Microphone disconnected');
        node.onprocessorerror = () => failed('Microphone audio processor failed');
        node.port.onmessage = ({ data }) => {
            if (run !== current || run.failed) return;
            if (data instanceof ArrayBuffer) flowApi.audio.sendChunk(data);
            else if (data?.tail instanceof ArrayBuffer && run.finishFlush) {
                if (data.tail.byteLength) flowApi.audio.sendChunk(data.tail);
                run.finishFlush();
            }
        };
        run.source = ctx.createMediaStreamSource(run.stream);
        run.source.connect(node);
        run.live = true;
    }
    async function stop(flush = true) {
        const run = current;
        if (!run) return;
        try {
            if (flush && run.live) {
                await new Promise((resolve, reject) => {
                    const deadline = setTimeout(() => run.finishFlush(new Error('Microphone flush timed out')), 250);
                    run.finishFlush = (error) => {
                        clearTimeout(deadline);
                        run.finishFlush = null;
                        if (error) reject(error);
                        else resolve();
                    };
                    try {
                        run.node.port.postMessage('flush');
                    }
                    catch (e) {
                        run.finishFlush(e);
                    }
                });
            }
        }
        finally {
            if (current === run) current = null;
            run.stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
            if (run.node) {
                run.node.port.onmessage = null;
                run.node.onprocessorerror = null;
            }
            if (run.ctx.state !== 'closed') await run.ctx.close();
        }
    }
    // Live Voice playback: 24 kHz PCM16 mono from the gateway, scheduled back to back so replies play without gaps.
    // flush drops everything queued at once (interruption). The context closes with the call, releasing the speaker.
    let player = null;
    function playChunk(buf, epoch) {
        if (!Number.isSafeInteger(epoch) || epoch <= 0 || !(buf instanceof ArrayBuffer) || buf.byteLength < 2 || buf.byteLength % 2) return;
        const run = player ??= { ctx: new AudioContext({ sampleRate: 24000 }), next: 0, sources: new Set(), epoch: 0 };
        if (epoch <= run.epoch) return;
        run.epoch = epoch;
        if (run.ctx.state === 'suspended') void run.ctx.resume();
        const pcm = new Int16Array(buf);
        const clip = run.ctx.createBuffer(1, pcm.length, 24000);
        const out = clip.getChannelData(0);
        for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
        const src = run.ctx.createBufferSource();
        src.buffer = clip;
        src.connect(run.ctx.destination);
        const at = Math.max(run.ctx.currentTime + 0.03, run.next);
        src.start(at);
        run.next = at + clip.duration;
        run.sources.add(src);
        src.onended = () => {
            if (!run.sources.delete(src)) return;
            if (!run.sources.size && player === run) flowApi.audio.idle?.(run.epoch);
        };
    }
    function flushPlayback() {
        const run = player;
        if (!run) return;
        for (const src of run.sources) {
            src.onended = null;
            try { src.stop(); } catch { /* already ended */ }
        }
        run.sources.clear();
        run.next = 0;
    }
    async function closePlayback() {
        const run = player;
        player = null;
        if (!run) return;
        for (const src of run.sources) {
            src.onended = null;
            try { src.stop(); } catch { /* already ended */ }
        }
        run.sources.clear();
        if (run.ctx.state !== 'closed') await run.ctx.close();
    }
    flowApi.audio.onPlay?.(playChunk);
    flowApi.audio.onFlush?.(flushPlayback);
    flowApi.audio.onMute?.((value) => {
        muted = value === true;
        current?.stream?.getTracks().forEach((track) => { track.enabled = !muted; });
    });
    // Start and stop tones: a short two-note bell chime. Rising (G5 to D6) means "listening", falling
    // (D6 to G5) means "done". The first note is short and accented, the last slightly longer, in the
    // register where speakers are clearest, and the stop chime is a little softer than the start.
    let cueCtx = null;
    function bell(ctx, freq, at, len, peak) {
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, at);
        env.gain.exponentialRampToValueAtTime(peak, at + 0.006);
        env.gain.exponentialRampToValueAtTime(0.0001, at + len + 0.09);
        env.connect(ctx.destination);
        // A fundamental plus two quiet overtones gives a soft bell rather than a bare beep.
        for (const [mult, amp] of [
            [1, 1],
            [2, 0.28],
            [3, 0.08],
        ]) {
            const osc = ctx.createOscillator();
            const part = ctx.createGain();
            part.gain.value = amp / 1.36;
            osc.type = 'sine';
            osc.frequency.value = freq * mult;
            osc.connect(part).connect(env);
            osc.start(at);
            osc.stop(at + len + 0.12);
        }
    }
    function cue(kind) {
        cueCtx ??= new AudioContext();
        void cueCtx.resume();
        const t = cueCtx.currentTime + 0.01;
        if (kind === 'start') {
            bell(cueCtx, 784, t, 0.07, 0.34);
            bell(cueCtx, 1175, t + 0.075, 0.16, 0.3);
        }
        else {
            bell(cueCtx, 1175, t, 0.07, 0.27);
            bell(cueCtx, 784, t + 0.075, 0.16, 0.23);
        }
    }
    flowApi.audio.onCue(cue);
    flowApi.audio.onList(() => {
        void (async () => {
            try {
                // Labels are blank until the page has had mic access once.
                if (!current) {
                    (await navigator.mediaDevices.getUserMedia({ audio: true }))
                        .getTracks()
                        .forEach((t) => t.stop());
                }
            }
            catch {
                // fall through: list without labels
            }
            const all = await navigator.mediaDevices.enumerateDevices();
            flowApi.audio.devices(all
                .filter((d) => d.kind === 'audioinput' &&
                d.deviceId !== 'default' &&
                d.deviceId !== 'communications')
                .map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' })));
        })().catch((e) => flowApi.audio.failed('audio:devices', String(e)));
    });
    // A quick release may arrive while getUserMedia is still pending.
    let commands = Promise.resolve();
    flowApi.audio.onStart((deviceId) => {
        commands = commands.then(() => start(deviceId)).then(() => flowApi.audio.started(), async (e) => {
            await stop(false).catch(() => {});
            flowApi.audio.failed('audio:started', String(e));
        });
    });
    flowApi.audio.onStop(() => {
        commands = commands.then(async () => {
            try {
                await stop();
            }
            finally {
                muted = false;
                await closePlayback().catch(() => {});
            }
        }).then(() => flowApi.audio.stopped(), (e) => {
            flowApi.audio.failed('audio:stopped', String(e));
        });
    });
})();
//# sourceMappingURL=audio.js.map
