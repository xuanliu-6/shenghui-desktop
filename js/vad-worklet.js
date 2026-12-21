// VAD 音频线程：512 帧一块（约 10.7ms）上报一次声压，主线程据此做秒断

class VadProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sum = 0;
    this.peak = 0;
    this.count = 0;
    this.blocks = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const v = channel[i];
      this.sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
    }
    this.count += channel.length;
    this.blocks++;

    if (this.blocks >= 4) {
      const rms = Math.sqrt(this.sum / this.count);
      this.port.postMessage({
        rms,
        peak: this.peak,
        blockMs: (this.count / sampleRate) * 1000,
      });
      this.sum = 0;
      this.peak = 0;
      this.count = 0;
      this.blocks = 0;
    }
    return true;
  }
}

registerProcessor('vad-processor', VadProcessor);
