import type { AcousticPattern, AcousticProfile, GPS } from "./contracts";

const RATE = 16000;
const FFT_SIZE = 4096;
const dbfs = (value: number) => Math.max(-120, Math.min(0, 20 * Math.log10(value || 1e-6)));

export type AcousticCapture = {
  profile: AcousticProfile;
  displayBars: number[];
  peakDb: number;
  bands: [number, number, number];
  pattern: "Quiet" | "Steady" | "Variable / rattling" | "High-frequency / hiss";
};
export const acousticPatternLabels = {
  quiet: "Quiet", steady: "Steady", rattling: "Variable / rattling", hiss: "High-frequency / hiss",
} as const;

function resample(samples: Float32Array, sampleRate: number) {
  const result = new Float64Array(Math.floor(samples.length * RATE / sampleRate));
  const step = sampleRate / RATE;
  const cutoff = Math.min(1, RATE / sampleRate) * 0.96;
  for (let i = 0; i < result.length; i++) {
    const center = i * step;
    const start = Math.max(0, Math.ceil(center - 16));
    const end = Math.min(samples.length - 1, Math.floor(center + 16));
    let value = 0, weightSum = 0;
    for (let index = start; index <= end; index++) {
      const offset = index - center;
      const angle = Math.PI * cutoff * offset;
      const weight = cutoff * (offset === 0 ? 1 : Math.sin(angle) / angle) *
        (0.5 + 0.5 * Math.cos(Math.PI * offset / 16));
      value += samples[index] * weight;
      weightSum += weight;
    }
    result[i] = value / weightSum;
  }
  return result;
}

function spectrum(samples: Float64Array, start: number) {
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  let reversed = 0;
  for (let i = 0; i < FFT_SIZE; i++) {
    real[reversed] = samples[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
    let bit = FFT_SIZE >> 1;
    while (reversed & bit) { reversed ^= bit; bit >>= 1; }
    reversed ^= bit;
  }
  for (let length = 2; length <= FFT_SIZE; length *= 2) {
    for (let slot = 0; slot < length / 2; slot++) {
      const angle = -2 * Math.PI * slot / length;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      for (let i = slot; i < FFT_SIZE; i += length) {
        const j = i + length / 2;
        const re = real[j] * cos - imaginary[j] * sin;
        const im = real[j] * sin + imaginary[j] * cos;
        real[j] = real[i] - re; imaginary[j] = imaginary[i] - im;
        real[i] += re; imaginary[i] += im;
      }
    }
  }
  return real.slice(0, FFT_SIZE / 2 + 1).map((re, i) => re * re + imaginary[i] ** 2);
}

// Group bins on a logarithmic frequency scale for the display only.
function displaySpectrum(binCount: number, binHz: number, strength: (bin:number)=>number) {
  const limit=Math.min(binCount,Math.floor(8000/binHz)+1);
  return Array.from({length:32},(_,index)=>{
    const start=Math.floor(limit ** (index/32));
    const end=Math.min(limit,Math.max(start+1,Math.floor(limit ** ((index+1)/32))));
    let peak=0;
    for(let bin=start;bin<end;bin++) peak=Math.max(peak,strength(bin));
    return peak;
  });
}

export function acousticFeatures(raw: Float32Array, sampleRate: number): AcousticCapture {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || raw.length / sampleRate < 2.9 || raw.length / sampleRate > 3.1) {
    throw new Error("A three-second acoustic capture is required.");
  }
  let sum = 0, peak = 0, clipped = 0;
  for (const value of raw) {
    const magnitude = Math.abs(value);
    peak = Math.max(peak, magnitude);
    if (magnitude >= 0.99) clipped++;
    sum += value ** 2;
  }
  const rms = Math.sqrt(sum / raw.length);
  const samples = resample(raw, sampleRate);
  const mean = samples.reduce((total, value) => total + value, 0) / samples.length;
  const energy = new Float64Array(FFT_SIZE / 2 + 1);
  const levels: number[] = [];
  for (let i = 0; i < samples.length; i++) samples[i] -= mean;
  for (let start = 0; start + FFT_SIZE <= samples.length; start += FFT_SIZE / 2) {
    const window = samples.subarray(start, start + FFT_SIZE);
    levels.push(dbfs(Math.sqrt(window.reduce((total, value) => total + value ** 2, 0) / FFT_SIZE)));
    spectrum(samples, start).forEach((value, bin) => { energy[bin] += value; });
  }
  let totalEnergy = 0, weighted = 0, strongest = 1;
  const bands: [number, number, number] = [0, 0, 0];
  for (let i = 1; i < energy.length; i++) {
    const frequency = i * RATE / FFT_SIZE;
    totalEnergy += energy[i];
    weighted += frequency * energy[i];
    bands[frequency < 250 ? 0 : frequency < 2000 ? 1 : 2] += energy[i];
    if (energy[i] > energy[strongest]) strongest = i;
  }
  const quiet = rms <= 1e-6 || totalEnergy < 1e-8;
  for (let i = 0; i < bands.length; i++) bands[i] = quiet ? 0 : bands[i] / totalEnergy;
  let pattern: AcousticPattern = "steady";
  if (quiet) pattern = "quiet";
  else if (bands[2] > .55) pattern = "hiss";
  else if (Math.max(...levels) - Math.min(...levels) > 10) pattern = "rattling";
  const peakDb = dbfs(peak);
  return {
    profile: {
      duration_seconds: raw.length / sampleRate, rms_dbfs: dbfs(rms),
      dominant_frequency_hz: quiet ? null : strongest * RATE / FFT_SIZE,
      spectral_centroid_hz: quiet ? null : weighted / totalEnergy,
      clipping_ratio: clipped / raw.length,
      peak_dbfs: peakDb, band_energy: bands, pattern,
    },
    displayBars: displaySpectrum(energy.length, RATE/FFT_SIZE, bin => quiet ? 0 : Math.max(0, 1 + 10*Math.log10(energy[bin]/energy[strongest])/60)),
    peakDb,
    bands,
    pattern: acousticPatternLabels[pattern],
  };
}

type Monitor = (points: number[], remainingSeconds: number) => void;
export async function captureAudio(monitor: Monitor, signal: AbortSignal) {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") return null;
  let stream: MediaStream | undefined;
  let frame = 0;
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    const ready = context.resume();
    void ready.catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({audio: {
      channelCount: 1, echoCancellation: false, autoGainControl: false, noiseSuppression: false,
    }});
    if (signal.aborted) return null;
    await ready;
    await context.audioWorklet.addModule("/acoustic-worklet.js");
    if (signal.aborted) return null;
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = .55;
    const buffer = new Uint8Array(analyser.frequencyBinCount);
    const source = context.createMediaStreamSource(stream);
    const recorder = new AudioWorkletNode(context, "sitetwin-acoustic", {processorOptions: {seconds: 3}});
    const muted = context.createGain();
    muted.gain.value = 0;
    recorder.connect(muted).connect(context.destination);
    source.connect(analyser).connect(recorder);
    const clock=context;
    const started=clock.currentTime;
    const tick = () => {
      analyser.getByteFrequencyData(buffer);
      const points=displaySpectrum(buffer.length,clock.sampleRate/analyser.fftSize,bin=>buffer[bin]/255);
      monitor(points,Math.max(0,3-(clock.currentTime-started)));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const raw = await new Promise<Float32Array | null>((resolve) => {
      function finish(value: Float32Array | null) {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        recorder.port.onmessage = null;
        resolve(value);
      }
      const abort = () => finish(null);
      const timeout = setTimeout(abort, 5500);
      signal.addEventListener("abort", abort, {once: true});
      recorder.port.onmessage = ({data}) => finish(data as Float32Array);
      recorder.onprocessorerror = abort;
    });
    return raw ? acousticFeatures(raw, context.sampleRate) : null;
  } catch {
    return null;
  } finally {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((track) => track.stop());
    await context?.close().catch(() => undefined);
  }
}

export function captureGps(provider = typeof navigator === "undefined" ? undefined : navigator.geolocation): Promise<(GPS & {accuracy:number}) | null> {
  if (!provider) return Promise.resolve(null);
  return new Promise((resolve) => provider.getCurrentPosition(
    ({coords}) => resolve({lat: coords.latitude, lng: coords.longitude, accuracy:coords.accuracy}),
    () => resolve(null),
    {enableHighAccuracy: true, timeout: 8000, maximumAge: 0},
  )).catch(() => null) as Promise<(GPS & {accuracy:number}) | null>;
}
