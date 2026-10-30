class SandboxMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = [];
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (const value of channel) this.samples.push(Math.max(-1, Math.min(1, value)));
      if (this.samples.length >= 4096) {
        const pcm = new ArrayBuffer(this.samples.length * 2);
        const view = new DataView(pcm);
        this.samples.forEach((value, index) => {
          view.setInt16(index * 2, value < 0 ? value * 32768 : value * 32767, true);
        });
        this.port.postMessage(pcm, [pcm]);
        this.samples = [];
      }
    }
    return true;
  }
}

registerProcessor('sandbox-microphone', SandboxMicrophone);
