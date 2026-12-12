/* global AudioWorkletProcessor, registerProcessor */
// Runs on the audio thread. Context is created at 16 kHz, so no resampling is needed here.
// The live renderer requests 40 ms frames. Keep the original default for older renderers.

class Pcm16Chunker extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.samples = options?.processorOptions?.chunkSamples === 640 ? 640 : 1600;
    this.buf = new Int16Array(this.samples);
    this.n = 0;
    this.flushed = false;
    this.port.onmessage = (event) => {
      if (event.data !== 'flush' || this.flushed) return;
      this.flushed = true;
      const tail = this.buf.slice(0, this.n).buffer;
      this.port.postMessage({ tail }, [tail]);
    };
  }

  process(inputs) {
    if (this.flushed) return false;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.samples) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(this.samples);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm16-chunker', Pcm16Chunker);
