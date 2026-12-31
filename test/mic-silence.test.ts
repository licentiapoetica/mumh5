import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicSilence } from '../src/lib/audio/mic-silence.ts';

// Plays a microphone to the watcher from `from` to `to` (seconds) and opens it again whenever asked to.
// level: what a frame holds at a time, also by when the capture was opened. Returns when it was reopened.
function play(w: MicSilence, from: number, to: number, level: (at: number, opened: number) => number, { sign = false, mic = 'mic' } = {}): number[] {
  const reopened: number[] = [];
  let opened = -Infinity;
  for (let ms = from * 1000; ms < to * 1000; ms += 10) {
    w.frame(level(ms / 1000, opened), ms);
    if (!w.due(ms, sign)) continue;
    w.tried(ms);
    w.opened(mic, ms);
    opened = ms / 1000;
    reopened.push(Math.round(opened));
  }
  return reopened;
}
const silence = () => 0;
// A noise gate or a mute button: silence for 12 s, a sentence of 2 s, and so on
const gate = (at: number) => at % 14 < 12 ? 0 : 0.05;

test('a quiet room is not silence: any sound at all is enough', () => {
  const w = new MicSilence();
  assert.deepEqual(play(w, 0, 60, () => 1e-6), []);
  assert.equal(w.silent, false);
});

test('a silent microphone is opened again and again, each time later than the last, up to 320 s', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  assert.deepEqual(play(w, 0, 1100, silence), [5, 25, 105, 425, 745, 1065]);
  assert.equal(w.silent, true);
});

test('the silence is told of also when the try comes before the next frame', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  // The last frame a moment before the 5 s are over, the check a moment after
  for (let ms = 0; ms < 5000; ms += 10) w.frame(0, ms);
  assert.equal(w.due(5003, false), true);
  w.tried(5003);
  w.opened('mic', 5800);
  w.frame(0, 5810);
  assert.equal(w.silent, true);
});

test('a microphone whose silence ends by itself is left alone from then on', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  assert.deepEqual(play(w, 0, 3600, gate), [5]);
  assert.deepEqual(play(w, 3600, 7200, silence), [], 'also when nobody talks for an hour');
});

test('a sign of a fault is acted on whatever the microphone does by itself', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  play(w, 0, 98, gate);
  assert.deepEqual(play(w, 98, 200, silence, { sign: true }), [103, 123]);
});

test('a lost capture that only opening brings back is found every time', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  // Earbuds: sound, then nothing until opened again
  assert.deepEqual(play(w, 0, 300, (at, opened) => at < 100 || opened > 100 ? 0.001 : 0), [105]);
  assert.deepEqual(play(w, 300, 600, (at, opened) => at < 400 || opened > 400 ? 0.001 : 0), [405]);
});

test('a moment of sound after opening is not the microphone coming back', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  // Earbuds out of the ears give sound for two seconds, then zeros. Put back after ten minutes, they have
  // sound once opened anew.
  assert.deepEqual(play(w, 0, 3600, (at, opened) => at - opened < 2 || opened > 600 ? 0.001 : 0), [5, 27, 109, 431, 753]);
});

test('a device change is a reason to look once more, unless sound follows', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  play(w, 0, 100, gate);
  w.suspect(100_000);
  assert.deepEqual(play(w, 100, 1000, silence), [105]);
  play(w, 1000, 1002, () => 0.05);
  w.suspect(1_002_000);
  assert.deepEqual(play(w, 1002, 1100, at => at < 1003 ? 0.05 : 0), []);
});

test('muting and unmuting gives it a new chance, without the waits so far', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  assert.deepEqual(play(w, 0, 60, silence), [5, 25]);
  w.restart();
  assert.deepEqual(play(w, 60, 90, silence), [65, 85]);
});

test('a capture opened after the change is not suspect', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  play(w, 0, 98, gate);
  w.suspect(98_000);
  w.opened('mic', 98_500);
  assert.deepEqual(play(w, 99, 1000, silence), []);
});

test('opening the microphone may itself change the devices, which must not go round in circles', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  const run = (from: number, to: number) => {
    const reopened: number[] = [];
    for (let at = from; at < to; at++) {
      const [next] = play(w, at, at + 1, silence);
      if (next !== undefined) { reopened.push(next); w.suspect(next * 1000 + 500); }
    }
    return reopened;
  };
  assert.deepEqual(run(0, 1100), [5, 26, 107, 428, 749, 1070]);
  // One that is known to come back by itself is not opened again for ever because of that
  play(w, 1100, 1110, () => 0.05);
  w.suspect(1_200_000);
  assert.deepEqual(run(1200, 4000), [1205, 1226, 1307, 1628]);
});

test('a sign of a fault after a long silence gives one try, not all of them at once', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  w.frame(0, 0);
  w.frame(0, 400_000);
  assert.ok(w.due(400_000, true));
  w.tried(400_000);
  assert.equal(w.due(400_050, true), false);
});

test('another microphone is judged anew', () => {
  const w = new MicSilence();
  w.opened('gate', 0);
  play(w, 0, 100, gate, { mic: 'gate' });
  w.opened('mic', 100_000);
  assert.deepEqual(play(w, 100, 110, silence), [105]);
});

test('samples that are not a number count as silence', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  assert.deepEqual(play(w, 0, 6, () => NaN), [5]);
});

test('time without frames does not count, nor does what was before a mute', () => {
  const w = new MicSilence();
  w.opened('mic', 0);
  assert.deepEqual(play(w, 9, 13, silence), [], 'the first frame came after 9 s');
  w.restart();
  assert.equal(w.silent, false);
  assert.deepEqual(play(w, 60, 64, silence), []);
  assert.deepEqual(play(w, 64, 70, silence), [65]);
});

// While others talk, the browser's echo canceller gives a little noise although the microphone gives none
test('what an echo canceller adds does not end the silence of a lost microphone', () => {
  const w = new MicSilence(), reopened: number[] = [];
  w.opened('mic', 0);
  for (let ms = 0; ms < 120_000; ms += 10) {
    const talks = ms % 9000 > 7000;
    w.frame(talks ? 1e-4 : 0, ms, talks);
    if (ms > 5000) assert.equal(w.silent, true, `still silent after ${ms} ms`);
    if (!w.due(ms, false)) continue;
    w.tried(ms);
    w.opened('mic', ms);
    reopened.push(Math.round(ms / 1000));
  }
  assert.equal(reopened.length, 3, `tried again and again (${reopened})`);
  w.frame(0.05, 120_000, false);
  assert.equal(w.silent, false, 'a voice ends it');
});

test('faint sound still tells a quiet room from silence', () => {
  const w = new MicSilence();
  for (let ms = 0; ms < 60_000; ms += 10) w.frame(ms % 1000 ? 1e-4 : 0, ms, true);
  assert.equal(w.silent, false);
});
