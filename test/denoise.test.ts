// The noise model and the worklet in front of it, joined here as the worker does it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NoiseModel, type DeepFilterAssets } from '../src/lib/audio/denoise-model.ts';

type Message = Record<string, any>;
interface Port { onmessage: ((e: { data: unknown }) => void) | null; posted: Message[]; postMessage(m: Message): void }
interface Processor { port: Port; process(i: Float32Array[][], o: Float32Array[][]): boolean }

class StubProcessor {
  port: Port = { onmessage: null, posted: [], postMessage(m) { this.posted.push(m); } };
}
let Worklet: new (o: unknown) => Processor;
Object.assign(globalThis, {
  AudioWorkletProcessor: StubProcessor,
  registerProcessor: (_: string, ctor: typeof Worklet) => { Worklet = ctor; }
});
await import('../src/lib/audio/denoise.worklet.ts');

// Answers are delivered between calls of process(), after as many calls as `late` says
function joined(answer: (pcm: Float32Array) => Float32Array, burst = 0) {
  const p = new Worklet({ processorOptions: { burst } });
  const waiting: { at: number; data: Message }[] = [];
  const line = { late: 0, at: 0 };
  const model = { onmessage: null as ((e: { data: unknown }) => void) | null, close() {},
    postMessage(m: Message) { waiting.push({ at: line.at + line.late, data: { ...m, pcm: Float32Array.from(answer(m.pcm)) } }); } };
  p.port.onmessage!({ data: { model } });
  const real = p.process.bind(p);
  p.process = (i, o) => {
    line.at++;
    while (waiting.length && waiting[0].at < line.at) model.onmessage!({ data: waiting.shift()!.data });
    return real(i, o);
  };
  return Object.assign(p, { line });
}

const wasm = readFileSync(new URL('../vendor/deepfilternet/df.wasm', import.meta.url));
const modelFile = readFileSync(new URL('../vendor/deepfilternet/DeepFilterNet3_onnx.bin', import.meta.url));
const model = modelFile.buffer.slice(modelFile.byteOffset, modelFile.byteOffset + modelFile.length);
const module = await WebAssembly.compile(wasm);
class Denoise {
  constructor({ processorOptions }: { processorOptions: DeepFilterAssets }) {
    const posted: Message[] = [];
    const noise = new NoiseModel(processorOptions, m => posted.push(m));
    const p = joined(f => noise.process(f));
    p.port.posted.unshift(...posted);
    posted.push = (...m) => p.port.posted.push(...m);
    return Object.assign(p, { noise }) as unknown as Denoise;
  }
}
interface Denoise extends Processor { noise: { df: { process(f: Float32Array): Float32Array } | null } }
const rms = (a: number[]) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

// A worklet has neither of these, and the wasm must start without them
function withoutWindowApis<T>(fn: () => T): T {
  const saved = ['TextDecoder', 'crypto'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)!] as const);
  for (const [k] of saved) delete (globalThis as Record<string, unknown>)[k];
  try { return fn(); } finally { for (const [k, d] of saved) Object.defineProperty(globalThis, k, d); }
}

test('removes steady noise, without gaps, and closes', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  assert.deepEqual(p.port.posted, [{ ready: true }]);
  let seed = 12345, low = 0;
  const sample = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const white = seed / 0x3fffffff - 1;
    low = 0.97 * low + 0.03 * white;
    return low * 1.2 + white * 0.0075;
  };
  const input: number[] = [], output: number[] = [];
  const state = p as unknown as { started: boolean };
  let wasStarted = false, underruns = 0, zeroRun = 0, longestZeroRun = 0;
  for (let q = 0; q < 1500; q++) {
    const i = Float32Array.from({ length: 128 }, sample), o = new Float32Array(128);
    assert.equal(p.process([[i]], [[o]]), true);
    if (wasStarted && !state.started) underruns++;
    wasStarted = state.started;
    if (q > 400) {
      input.push(...i);
      output.push(...o);
      for (const v of o) longestZeroRun = Math.max(longestZeroRun, zeroRun = v === 0 ? zeroRun + 1 : 0);
    }
  }
  assert.ok(wasStarted);
  assert.equal(underruns, 0, 'no gaps in the output');
  // libDF's SNR gate replaces frames it takes for noise with exact silence, which also cuts quiet
  // speech; the model's own gains never reach zero, so a silent 10 ms frame means the gate is back
  assert.ok(longestZeroRun < 480, `no frame of exact silence (longest run ${longestZeroRun} samples)`);
  const reduction = 20 * Math.log10(rms(input) / (rms(output) + 1e-9));
  assert.ok(reduction > 15, `reduced by ${reduction.toFixed(1)} dB`);

  p.port.onmessage!({ data: { close: true } });
  assert.equal(p.process([[new Float32Array(128)]], [[new Float32Array(128)]]), false);
});

// libDF has a second way to exact silence: input below -70 dBFS, counted over some frames. With the gate
// off, every frame resets that count (tract.rs), so it never happens. The voice engine relies on it: exact
// silence from the model would make every quiet room look like a microphone that gives nothing.
test('the noise of a quiet room never becomes exact silence', () => {
  for (const level of [1e-4, 3e-5]) {
    const p = new Denoise({ processorOptions: { module, model } });
    let zeroRun = 0, longest = 0;
    for (let q = 0; q < 1200; q++) {
      const i = Float32Array.from({ length: 128 }, () => (Math.random() * 2 - 1) * level * Math.sqrt(3)), o = new Float32Array(128);
      p.process([[i]], [[o]]);
      if (q > 100) for (const v of o) longest = Math.max(longest, zeroRun = v === 0 ? zeroRun + 1 : 0);
    }
    assert.ok(longest < 480, `${20 * Math.log10(level)} dBFS: ${longest} samples of exact silence`);
  }
});

test('a module it cannot start reports the failure and passes audio through', () => {
  // A valid wasm module importing a function nothing provides
  const bad = new WebAssembly.Module(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 97, 1, 98, 0, 0]));
  const p = new Denoise({ processorOptions: { module: bad, model } });
  assert.ok(p.port.posted[0].failed);
  assert.ok(feed(p, 100).slice(-4800).every(Number.isFinite));
  const f = new Float32Array(480).fill(0.25);
  assert.deepEqual(new NoiseModel({ module: bad, model }, () => {}).process(f), f);
});

// Two seconds of a room's noise, then two of a voice over it, 10 dB louder: a buzz with three
// formants, in syllables. Returns by how many dB the voice comes out quieter than it went in.
function lost(dbfs: number): number {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const start = 2 * 48000, voice: number[] = [], out: number[] = [];
  let phase = 0, seed = 4242, low = 0;
  for (let i = 0; i < start; i++) {
    const t = i / 48000, syllable = t % 0.31, pitch = 130 * (1 + 0.03 * Math.sin(2 * Math.PI * 5 * t));
    phase += pitch / 48000;
    let v = 0;
    for (let h = 1; h < 25 && syllable < 0.25; h++) {
      const near = (formant: number) => 1 / (1 + ((h * pitch - formant) / 120) ** 2);
      v += (near(500) + 0.4 * near(1500) + 0.2 * near(2500)) * Math.sin(2 * Math.PI * h * phase);
    }
    voice.push(v * Math.sqrt(Math.max(0, Math.sin(Math.PI * syllable / 0.25))));
  }
  const level = 10 ** (dbfs / 20), gain = level / rms(voice);
  for (let i = 0; i < 2 * start; i += 128) {
    const block = Float32Array.from({ length: 128 }, (_, k) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      const white = seed / 0x3fffffff - 1;
      low = 0.97 * low + 0.03 * white;
      return (voice[i + k - start] ?? 0) * gain + (low + white * 0.006) * 4.4 * level;
    });
    const o = new Float32Array(128);
    p.process([[block]], [[o]]);
    out.push(...o);
  }
  return 20 * Math.log10(level / rms(out.slice(start)));
}

test('the voice of a quiet microphone is not taken for noise', () => {
  for (const dbfs of [-25, -40, -45]) {
    const db = lost(dbfs);
    assert.ok(db < 3, `a voice of ${dbfs} dBFS comes out ${db.toFixed(1)} dB quieter`);
  }
});

// A loud voice comes out worse when raised, and so does speech after a gain that moves between words
test('the model hears a quiet voice louder and a loud one as it is', () => {
  const Real = WebAssembly.Instance;
  let heard = 0;
  WebAssembly.Instance = function (m: WebAssembly.Module, imports: WebAssembly.Imports) {
    const w = new Real(m, imports).exports as Record<string, any>;
    return { exports: { ...w, df_process_frame(handle: number, ptr: number, length: number) {
      heard = rms([...new Float32Array(w.memory.buffer, ptr, length)]);
      return w.df_process_frame(handle, ptr, length);
    } } };
  } as unknown as typeof Real;
  try {
    const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
    // A tone of this level for so many seconds; by how much the model heard its end raised
    const raised = (level: number, seconds: number) => {
      for (let i = 0; i < seconds * 48000; i += 128) {
        p.process([[Float32Array.from({ length: 128 }, (_, k) => level * Math.SQRT2 * Math.sin(2 * Math.PI * (i + k) / 48))]], [[new Float32Array(128)]]);
      }
      return Math.round(heard / level * 10) / 10;
    };
    assert.equal(raised(0.005, 0.5), 4);
    assert.equal(raised(0.4, 0.5), 1);
    assert.ok(raised(0.005, 1) < 1.2, 'the gain holds after a loud word');
    assert.equal(raised(0.1, 14), 3.2);
    assert.equal(raised(0.005, 3), 4);
  } finally { WebAssembly.Instance = Real; }
});

// Steady noise in blocks of 128, with a sample that is not a number where `bad` says
function feed(p: Processor, blocks: number, bad: (q: number) => boolean = () => false): number[] {
  const out: number[] = [];
  let seed = 777;
  for (let q = 0; q < blocks; q++) {
    const i = Float32Array.from({ length: 128 }, () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed / 0x3fffffff - 1) * 0.1;
    });
    if (bad(q)) i[5] = NaN;
    const o = new Float32Array(128);
    p.process([[i]], [[o]]);
    out.push(...o);
  }
  return out;
}

test('a sample that is not a number does not spoil the model', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const out = feed(p, 600, q => q % 50 === 10);
  assert.ok(out.every(Number.isFinite), 'every output sample is a number');
  assert.ok(rms(out.slice(-4800)) > 0, 'and it still gives audio');
});

test('a model whose output became NaN is made anew, and gives up if it happens again at once', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const state = p.noise as { df: { process(f: Float32Array): Float32Array } };
  const spoil = () => { state.df.process = f => new Float32Array(f.length).fill(NaN); };
  feed(p, 100);
  spoil();
  const out = withoutWindowApis(() => feed(p, 400));
  assert.deepEqual(p.port.posted.at(-1), { restarted: 'output not a number' });
  assert.ok(out.every(Number.isFinite), 'nothing that is not a number gets out');
  assert.ok(rms(out.slice(-4800)) > 0, 'the new model gives audio');
  // Again within 10 s of the audio clock: it gives up, and the engine falls back to the browser's filter
  spoil();
  const after = feed(p, 50);
  assert.deepEqual(p.port.posted.at(-1), { failed: 'output not a number' });
  assert.ok(after.every(Number.isFinite));
});

test('a model that gives exact silence for sound is made anew, but not for a silent microphone', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const state = p.noise as { df: { process(f: Float32Array): Float32Array } };
  feed(p, 100);
  // A noise gate or a mute button: ten seconds of exact zeros
  for (let q = 0; q < 3750; q++) p.process([[new Float32Array(128)]], [[new Float32Array(128)]]);
  const heard = feed(p, 200);
  assert.deepEqual(p.port.posted, [{ ready: true }], 'left alone');
  assert.ok(rms(heard.slice(-4800)) > 0, 'and gives sound again at once');
  state.df.process = f => new Float32Array(f.length);
  const out = withoutWindowApis(() => feed(p, 800));
  assert.deepEqual(p.port.posted.at(-1), { restarted: 'silence for sound' });
  assert.ok(rms(out.slice(-4800)) > 0, 'the new model gives audio');
});

test('a model that takes too much of the time says so', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const real = performance.now;
  let clock = 0;
  performance.now = () => clock;
  try {
    let cost = 6;   // ms for each 10 ms of audio
    p.noise.df!.process = f => { clock += cost; return new Float32Array(f.length).fill(0.1); };
    feed(p, 1600);
    assert.deepEqual(p.port.posted, [{ ready: true }]);
    cost = 8;
    feed(p, 1600);
    assert.deepEqual(p.port.posted, [{ ready: true }, { overloaded: true }]);
  } finally { performance.now = real; }
});

// Gaps in a constant signal, once it started
function gaps(p: ReturnType<typeof joined>, calls: number, each: (q: number) => void = () => {}): number {
  let count = 0, sounding = false;
  for (let q = 0; q < calls; q++) {
    each(q);
    const o = new Float32Array(128);
    p.process([[new Float32Array(128).fill(0.5)]], [[o]]);
    if (sounding && !o[0]) count++;
    sounding = !!o[0];
  }
  return count;
}

test('answers that take a while, or come in bursts, leave no gaps', () => {
  const steady = joined(f => f);
  steady.line.late = 3;     // 8 ms
  assert.equal(gaps(steady, 2000), 0);
  // An audio context that renders 1536 samples at once: nothing arrives in between
  const bursts = joined(f => f, 1536);
  assert.equal(gaps(bursts, 2400, q => { bursts.line.late = 11 - q % 12; }), 0);
});

test('a stall is one gap, after which the delay is no longer than the reserve', () => {
  const p = joined(f => f);
  const state = p as unknown as { queued: number; target: number };
  const count = gaps(p, 2000, q => { p.line.late = q >= 500 && q < 540 ? 540 - q : 1; });
  assert.ok(count >= 1 && count <= 2, `${count} gaps`);
  assert.ok(state.queued <= state.target + 480, `${state.queued} samples wait`);
});

test('a model that never answers leaves the microphone unfiltered, until resumed', () => {
  const p = joined(f => f.map(v => v / 2));
  p.line.late = 1e9;
  gaps(p, 400);
  assert.deepEqual(p.port.posted, [{ overloaded: true }]);
  const o = new Float32Array(128);
  p.process([[new Float32Array(128).fill(0.5)]], [[o]]);
  assert.equal(o[0], 0.5);
});

test('after a pause nothing from before it is heard', () => {
  const p = joined(f => f);
  const run = (v: number, calls: number) => {
    const out: number[] = [];
    for (let q = 0; q < calls; q++) { const o = new Float32Array(128); p.process([[new Float32Array(128).fill(v)]], [[o]]); out.push(...o); }
    return out;
  };
  p.line.late = 5;
  run(0.9, 200);
  p.port.onmessage!({ data: { paused: true } });
  assert.ok(run(0.2, 1).every(v => Math.abs(v - 0.2) < 1e-6), 'passes at once');
  p.port.onmessage!({ data: { paused: false } });
  const out = run(0.1, 200);
  assert.ok(out.every(v => v < 0.11), 'no old frame');
  assert.ok(Math.abs(out.at(-1)! - 0.1) < 1e-6);
});
