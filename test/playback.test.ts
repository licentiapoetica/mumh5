// The playback worklet, run outside a browser
import { test } from 'node:test';
import assert from 'node:assert/strict';

let Playback: new () => any;
Object.assign(globalThis, {
  sampleRate: 48000,
  AudioWorkletProcessor: class { port = { onmessage: null, sent: [] as unknown[], postMessage(m: unknown) { this.sent.push(m); } }; },
  registerProcessor: (_: string, ctor: typeof Playback) => { Playback = ctor; }
});
await import('../src/lib/audio/playback.worklet.ts');

function player(jitterMs = 60) {
  const p = new Playback();
  const send = (data: unknown) => p.port.onmessage({ data });
  send({ jitterMs });
  let phase = 0;
  return {
    p, send,
    push(ms: number, value: number) { for (let i = 0; i < ms / 20; i++) send({ session: 1, pcm: new Float32Array(960).fill(value) }); },
    sine(ms: number, peak: number, hz = 200, gap = 0) {
      phase += gap;
      send({ session: 1, gap, pcm: Float32Array.from({ length: ms * 48 }, () => peak * Math.sin(2 * Math.PI * hz * phase++ / 48000)) });
    },
    run(ms: number): number[] {
      const out: number[] = [];
      for (let i = 0; i < ms * 48 / 128; i++) { const o = [new Float32Array(128)]; p.process([], [o]); out.push(...o[0]); }
      return out;
    }
  };
}
const msOf = (a: number[], v: number) => Math.round(a.filter(x => Math.abs(x - v) < 1e-3).length / 48);
const steepest = (a: number[]) => a.reduce((m, v, i) => i ? Math.max(m, Math.abs(v - a[i - 1])) : 0, 0);

test('a transmission shorter than the buffer plays when it ends', () => {
  const x = player();
  x.push(40, 0.1); x.send({ end: 1 });
  assert.equal(msOf(x.run(80), 0.1), 40);
  x.push(200, 0.2);
  assert.equal(msOf(x.run(300), 0.1), 0, 'nothing old before the next one');
});

test('the rest after an underrun plays, also when the end got lost', () => {
  for (const end of [true, false]) {
    const x = player();
    x.push(100, 0.1); x.run(150); x.push(80, 0.3);
    if (end) x.send({ end: 1 });
    assert.equal(msOf(x.run(end ? 100 : 500), 0.3), 80);
  }
});

test('a pause after an ended transmission is not an underrun', () => {
  const x = player();
  x.push(100, 0.1); x.send({ end: 1 }); x.run(200); x.push(20, 0.1);
  assert.equal(x.p.jitter, 2880);
});

test('the limit has no jump, never passes 1 and counts the output volume', () => {
  const out = [0.5, 0.79, 0.81, 0.99, 1, 1.01, 1.5, 4].map(v => { const x = player(); x.push(200, v); return x.run(20)[100]; });
  assert.ok(Math.abs(out[0] - 0.5) < 1e-6, 'normal levels are untouched');
  for (let i = 1; i < out.length; i++) assert.ok(out[i] >= out[i - 1] && out[i] <= 1, `${out}`);
  assert.ok(out[5] - out[4] < 0.01);
  const x = player(); x.send({ volume: 2 }); x.push(200, 0.9);
  const loud = x.run(20)[900];
  assert.ok(loud > 0.95 && loud <= 1, `${loud}`);
});

test('an underrun never makes a large chosen buffer smaller', () => {
  const x = player(300);
  x.push(300, 0.1); x.run(400); x.push(20, 0.1);
  assert.equal(x.p.jitter, 14400);
});

test('delay left by a stall is taken out without clicks while someone keeps talking', () => {
  const x = player();
  for (let i = 0; i < 9; i++) x.sine(40, 0.5);
  const out: number[] = [];
  for (let i = 0; i < 250; i++) { out.push(...x.run(40)); x.sine(40, 0.5); }
  const queued = x.p.speakers.get(1).queued / 48;
  // The buffer, the 60 ms that are left alone and the packet that just came
  assert.ok(queued <= 160, `${queued} ms still wait`);
  assert.ok(steepest(out) < 0.03, `no click (${steepest(out)})`);   // the sine itself moves 0.013 a sample
  assert.ok(!out.slice(4800).some((_, i, a) => i > 200 && a.slice(i - 100, i).every(v => v === 0)), 'no hole');
});

test('a buffer raised for the network keeps what it has grown to, the slider does not', () => {
  const x = player();
  x.push(100, 0.1); x.run(150); x.push(20, 0.1);
  assert.equal(x.p.jitter, 90 * 48, 'grown after an underrun');
  x.send({ jitterMs: 70, network: true });
  assert.equal(x.p.jitter, 90 * 48);
  x.send({ jitterMs: 70 });
  assert.equal(x.p.jitter, 70 * 48);
});

test('steady speech is not shortened', () => {
  const x = player();
  for (let i = 0; i < 3; i++) x.sine(40, 0.5);
  let min = Infinity, max = 0;
  for (let i = 0; i < 125; i++) { x.run(40); x.sine(40, 0.5); const q = x.p.speakers.get(1).queued; min = Math.min(min, q); max = Math.max(max, q); }
  assert.equal(min, max);
});

test('a lost packet is covered without a click and keeps the timing', () => {
  const x = player();
  for (let i = 0; i < 4; i++) x.sine(20, 0.5);
  x.sine(20, 0.5, 200, 960);
  x.send({ end: 1 });
  const out = x.run(150);
  assert.equal(Math.round(out.reduce((last, v, i) => v ? i : last, 0) / 48), 120);
  assert.ok(steepest(out.slice(0, 119 * 48)) < 0.05, `${steepest(out.slice(0, 119 * 48))}`);
  assert.ok(Math.max(...out.slice(80 * 48, 100 * 48)) > 0.3, 'something is heard in the gap');
});

test('running dry in the middle of speech is reported, a pause is not', () => {
  const x = player();
  x.push(100, 0.1); x.run(150); x.push(20, 0.1);
  assert.deepEqual(x.p.port.sent, [{ underrun: true }]);
  const y = player();
  y.push(100, 0.1); y.send({ end: 1 }); y.run(200); y.push(20, 0.1);
  assert.deepEqual(y.p.port.sent, []);
});

test('a larger buffer for the background takes effect at once and goes again', () => {
  const x = player(90);
  x.send({ jitterMs: 190 });
  assert.equal(x.p.jitter, 190 * 48);
  x.send({ jitterMs: 90 });
  assert.equal(x.p.jitter, 90 * 48);
});
