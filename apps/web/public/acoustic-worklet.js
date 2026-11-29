/* global AudioWorkletProcessor, sampleRate, registerProcessor */
class SiteTwinAcoustic extends AudioWorkletProcessor {
  constructor({processorOptions}) {
    super();
    this.samples = new Float32Array(Math.round(sampleRate * processorOptions.seconds));
    this.offset = 0;
  }

  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    const segment = mono.subarray(0, this.samples.length - this.offset);
    this.samples.set(segment, this.offset);
    this.offset += segment.length;
    if (this.offset < this.samples.length) return true;
    this.port.postMessage(this.samples, [this.samples.buffer]);
    return false;
  }
}
registerProcessor("sitetwin-acoustic", SiteTwinAcoustic);
