// The DeepFilterNet worklet, run outside a browser with the globals a worklet really has
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

interface Port { onmessage: ((e: { data: unknown }) => void) | null; posted: Record<string, unknown>[]; postMessage(m: Record<string, unknown>): void }
interface Processor { port: Port; process(i: Float32Array[][], o: Float32Array[][]): boolean }

class StubProcessor {
  port: Port = { onmessage: null, posted: [], postMessage(m) { this.posted.push(m); } };
}
let Denoise: new (o: unknown) => Processor;
Object.assign(globalThis, {
  AudioWorkletProcessor: StubProcessor,
  registerProcessor: (_: string, ctor: typeof Denoise) => { Denoise = ctor; },
  currentTime: 0
});
await import('../src/lib/audio/denoise.worklet.ts');

const wasm = readFileSync(new URL('../vendor/deepfilternet/df.wasm', import.meta.url));
const modelFile = readFileSync(new URL('../vendor/deepfilternet/DeepFilterNet3_onnx.bin', import.meta.url));
const model = modelFile.buffer.slice(modelFile.byteOffset, modelFile.byteOffset + modelFile.length);
const module = await WebAssembly.compile(wasm);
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
  const i = new Float32Array(128).fill(0.25), o = new Float32Array(128);
  p.process([[i]], [[o]]);
  assert.deepEqual(o, i);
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
  const state = p as unknown as { df: { process(f: Float32Array): Float32Array } };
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
  const state = p as unknown as { df: { process(f: Float32Array): Float32Array } };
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

test('in the background one slow second is reported, and the model stays', () => {
  const p = withoutWindowApis(() => new Denoise({ processorOptions: { module, model } }));
  const state = p as unknown as { df: { process(f: Float32Array): Float32Array } | null };
  const real = Date.now;
  let clock = 0;
  Date.now = () => clock;
  try {
    // 6 ms for each 10 ms of audio
    state.df!.process = f => { clock += 6; return new Float32Array(f.length).fill(0.1); };
    feed(p, 1600);
    assert.deepEqual(p.port.posted, [{ ready: true }], 'fast enough in the foreground');
    p.port.onmessage!({ data: { background: true } });
    feed(p, 400);
    assert.deepEqual(p.port.posted.at(-1), { slow: true });
    assert.ok(state.df, 'kept for when the app is back');
  } finally { Date.now = real; }
});
