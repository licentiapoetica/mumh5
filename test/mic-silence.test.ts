import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicSilence, SILENT_MS, STEADY_MS, describeSamples } from '../src/lib/audio/mic-silence.ts';

// Frames every 10 ms from `from` to `to`, returning what the watcher said along the way
function run(w: MicSilence, rms: number, from: number, to: number): string[] {
  const said: string[] = [];
  for (let at = from; at < to; at += 10) {
    const r = w.frame(rms, at);
    if (r) said.push(r);
  }
  return said;
}

test('a quiet room is not silence: any sound at all keeps it calm', () => {
  const w = new MicSilence();
  assert.deepEqual(run(w, 1e-6, 0, 60_000), []);
});

// Silence from `from` on, through both steps, each answered by a microphone that is silent too
function silentThroughout(w: MicSilence, from: number): string[] {
  const said = run(w, 0, from, from + SILENT_MS + 10);
  for (const at of [10_000, 20_000]) {
    w.opened('mic');
    said.push(...run(w, 0, from + at, from + at + SILENT_MS + 10));
  }
  return [...said, ...run(w, 0, from + 30_000, from + 60_000)];
}

test('a microphone with a noise floor that falls silent is opened again, then the engine restarted, then stuck', () => {
  const w = new MicSilence();
  w.opened('mic');
  assert.deepEqual(run(w, 0.001, 0, STEADY_MS + 10), []);
  assert.deepEqual(silentThroughout(w, 40_000), ['reopen', 'rebuild', 'stuck']);
});

test('silence of a microphone without a known noise floor is no fault, and the steps are not repeated', () => {
  const w = new MicSilence();
  w.opened('mic');
  assert.deepEqual(silentThroughout(w, 0), ['reopen', 'rebuild', 'quiet']);
  // Speech through a noise gate, then silence again
  assert.deepEqual(run(w, 0.05, 60_000, 65_000), ['back']);
  assert.deepEqual(run(w, 0, 65_000, 200_000), ['quiet']);
  w.restart();
  assert.deepEqual(run(w, 0, 200_000, 220_000), ['quiet']);
});

test('a noise floor counts for that microphone only', () => {
  const w = new MicSilence();
  w.opened('other');
  run(w, 0.001, 0, STEADY_MS + 10);
  w.opened('mic');
  assert.deepEqual(silentThroughout(w, 40_000), ['reopen', 'rebuild', 'quiet']);
});

test('a step that helped can be taken again', () => {
  const w = new MicSilence();
  w.opened('mic');
  assert.deepEqual(run(w, 0, 0, SILENT_MS + 10), ['reopen']);
  w.opened('mic');
  assert.deepEqual(run(w, 0.001, 10_000, 12_000), ['back']);
  assert.deepEqual(run(w, 0, 12_000, 12_000 + SILENT_MS + 10), ['reopen']);
});

test('frames that are not a number count as silence', () => {
  const w = new MicSilence();
  assert.deepEqual(run(w, NaN, 0, SILENT_MS + 10), ['reopen']);
});

test('the time the browser takes to answer does not count as silence of the new microphone', () => {
  const w = new MicSilence();
  run(w, 0, 0, SILENT_MS + 10);
  w.opened('mic');
  // The first frames of the new microphone come 9 s later
  assert.deepEqual(run(w, 0, 9_000 + SILENT_MS, 9_000 + SILENT_MS + 500), []);
});

test('sound right after a reopen is reported as back', () => {
  const w = new MicSilence();
  run(w, 0, 0, SILENT_MS + 10);
  w.opened('mic');
  assert.deepEqual(run(w, 0.01, 10_000, 10_100), ['back']);
});

test('silence that nobody acted on ends without a report', () => {
  const w = new MicSilence();
  run(w, 0, 0, 1000);
  assert.deepEqual(run(w, 0.01, 1000, 2000), []);
});

test('samples are described as audio with a level, zeros, or not a number', () => {
  assert.equal(describeSamples(new Float32Array(480)), 'zeros');
  assert.equal(describeSamples(Float32Array.from({ length: 480 }, (_, i) => (i % 2 ? 0.01 : -0.01))), 'audio at -40 dB');
  const broken = new Float32Array(480);
  broken[7] = NaN;
  assert.equal(describeSamples(broken), 'not a number');
  broken[7] = Infinity;
  assert.equal(describeSamples(broken), 'not a number');
});
