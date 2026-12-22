import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicSilence, SILENT_MS } from '../src/lib/audio/mic-silence.ts';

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

test('exact silence asks for the microphone again, once, then reports it stuck', () => {
  const w = new MicSilence();
  assert.deepEqual(run(w, 0, 0, SILENT_MS - 10), []);
  assert.deepEqual(run(w, 0, SILENT_MS - 10, SILENT_MS + 10), ['reopen']);
  // The new microphone is silent too: say so once, without asking again and again
  w.opened();
  assert.deepEqual(run(w, 0, 20_000, 20_000 + 3 * SILENT_MS), ['stuck']);
});

test('the time the browser takes to answer does not count as silence of the new microphone', () => {
  const w = new MicSilence();
  run(w, 0, 0, SILENT_MS + 10);
  w.opened();
  // The first frames of the new microphone come 9 s later
  assert.deepEqual(run(w, 0, 9_000 + SILENT_MS, 9_000 + SILENT_MS + 500), []);
});

test('sound coming back is reported once, and a later silence gets a new try', () => {
  const w = new MicSilence();
  run(w, 0, 0, SILENT_MS + 10);
  w.opened();
  run(w, 0, 10_000, 10_000 + SILENT_MS + 10);
  assert.deepEqual(run(w, 0.01, 20_000, 21_000), ['back']);
  assert.deepEqual(run(w, 0, 30_000, 30_000 + SILENT_MS + 10), ['reopen']);
});

test('sound right after a reopen is reported as back', () => {
  const w = new MicSilence();
  run(w, 0, 0, SILENT_MS + 10);
  w.opened();
  assert.deepEqual(run(w, 0.01, 10_000, 10_100), ['back']);
});

test('silence that nobody acted on ends without a report', () => {
  const w = new MicSilence();
  run(w, 0, 0, 1000);
  assert.deepEqual(run(w, 0.01, 1000, 2000), []);
});
