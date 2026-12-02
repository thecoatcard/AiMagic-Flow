"use strict";
// Hidden renderer: mic -> 16 kHz mono PCM16 100 ms chunks -> main process.
(() => {
    let stream = null;
    let ctx = null;
    let node = null;
    let finishFlush = null;
    async function start(deviceId) {
        await stop();
        const audio = (id) => ({
            deviceId: id ? { exact: id } : undefined,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
        });
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: audio(deviceId) });
        }
        catch (e) {
            // Saved mic was unplugged: use the system default rather than failing.
            if (!deviceId || !(e instanceof DOMException) || e.name !== 'OverconstrainedError')
                throw e;
            stream = await navigator.mediaDevices.getUserMedia({ audio: audio() });
        }
        const track = stream.getAudioTracks?.()[0];
        if (track && track.readyState === 'ended')
            throw new Error('Microphone stream ended');
        // A 16 kHz context makes the browser resample the mic for us.
        ctx = new AudioContext({ sampleRate: 16000 });
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function')
            await ctx.resume();
        await ctx.audioWorklet.addModule('audio-worklet.js');
        node = new AudioWorkletNode(ctx, 'pcm16-chunker');
        node.port.onmessage = ({ data }) => {
            if (data instanceof ArrayBuffer) flowApi.audio.sendChunk(data);
            else {
                if (data.tail.byteLength) flowApi.audio.sendChunk(data.tail);
                finishFlush?.();
            }
        };
        ctx.createMediaStreamSource(stream).connect(node);
    }
    async function stop() {
        const worklet = node;
        const input = stream;
        const context = ctx;
        node = stream = ctx = null;
        try {
            if (worklet) {
                await new Promise((resolve) => {
                    const deadline = setTimeout(resolve, 250);
                    finishFlush = () => {
                        clearTimeout(deadline);
                        resolve();
                    };
                    try {
                        worklet.port.postMessage('flush');
                    }
                    catch {
                        finishFlush();
                    }
                });
            }
        }
        finally {
            finishFlush = null;
            input?.getTracks().forEach((track) => track.stop());
            if (worklet) worklet.port.onmessage = null;
            if (context && context.state !== 'closed') await context.close();
        }
    }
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
                if (!stream) {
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
    flowApi.audio.onStart((deviceId) => {
        start(deviceId).then(() => flowApi.audio.started(), async (e) => {
            await stop().catch(() => {});
            flowApi.audio.failed('audio:started', String(e));
        });
    });
    flowApi.audio.onStop(() => {
        stop().then(() => flowApi.audio.stopped(), (e) => {
            flowApi.audio.failed('audio:stopped', String(e));
        });
    });
})();
//# sourceMappingURL=audio.js.map
