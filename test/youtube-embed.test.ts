import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedUrl, Follower, lengthCounts, readMessage, YT } from '../src/core/youtube-embed.ts';

test('the address of the player', () => {
  const u = new URL(embedUrl('J7p4bzqLvCw', 12.9, 'https://voice.example.com'));
  assert.equal(u.origin + u.pathname, 'https://www.youtube-nocookie.com/embed/J7p4bzqLvCw');
  assert.deepEqual([u.searchParams.get('start'), u.searchParams.get('origin'), u.searchParams.get('controls')], ['12', 'https://voice.example.com', null]);
  assert.equal(new URL(embedUrl('a/../b?x', 0, 'file://')).pathname, '/embed/a%2F..%2Fb%3Fx');
  assert.ok(!embedUrl('x', 0, 'null').includes('origin='));
});

test('messages of the player', () => {
  assert.deepEqual(readMessage(JSON.stringify({ event: 'onError', info: 150 })), { error: 150 });
  const m = readMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: 1, currentTime: 3.5, playbackRate: 1.5, duration: 200, videoData: { video_id: 'x', isLive: false } } }));
  assert.deepEqual(m, { state: 1, time: 3.5, rate: 1.5, duration: 200, video: 'x', live: false, atLive: undefined });
  assert.equal(readMessage(JSON.stringify({ event: 'infoDelivery', info: { progressState: { isAtLiveHead: false } } }))?.atLive, false);
  assert.equal(readMessage(JSON.stringify({ event: 'infoDelivery', info: { duration: 0 } }))?.duration, undefined);
  for (const bad of ['', 'x', '{}', 'null', '{"event":"infoDelivery"}', {}, null, '[]']) assert.equal(readMessage(bad), null);
});

/** A player that lands `lag` seconds late after each jump. */
function play(lag: number, off: number) {
  const f = new Follower();
  let actual = 100 + off, target = 100, jumps = 0;
  for (let ms = 0; ms < 60000; ms += 500) {
    const to = f.step(target, actual, ms);
    if (to != null) { actual = to - lag; jumps++; }
    actual += 0.5; target += 0.5;
  }
  return { apart: Math.abs(target - actual), jumps };
}

test('comes to the same position, also when jumps take time, and then stays quiet', () => {
  assert.equal(play(0, 0.1).jumps, 0);
  for (const [lag, off] of [[0, 20], [0.8, 20], [1.5, -2], [0.6, 1]]) {
    const r = play(lag, off);
    assert.ok(r.apart <= 0.15001, `lag ${lag}, off ${off}: ${r.apart}`);
    assert.ok(r.jumps <= 3, `${r.jumps} jumps`);
  }
});

test('follows a jump made for everyone at once, and does not hunt when jumps never land well', () => {
  const f = new Follower();
  assert.ok(f.step(10, 50, 0)! >= 10);
  assert.ok(f.step(100, 10, 500)! >= 100, 'without waiting for the last jump to settle');
  const g = new Follower();
  let actual = 20, target = 0, jumps = 0;
  for (let ms = 0; ms < 60000; ms += 500) {
    const to = g.step(target, actual, ms);
    if (to != null) { jumps++; actual = to - (jumps % 2 ? 0.3 : 0); }
    actual += 0.5; target += 0.5;
  }
  assert.ok(jumps <= 3, `${jumps} jumps`);
});

test('while the clock waits only a far position is a reason to jump, exactly there', () => {
  const f = new Follower();
  assert.equal(f.step(100, 3, 0, false), 100);
  assert.equal(f.step(100, 101, 5000, false), null);
});

test('a player that does not move, as during an ad, is asked less often and caught up with after', () => {
  const f = new Follower();
  let target = 30, actual = 0, jumps = 0;
  for (let ms = 0; ms < 60000; ms += 500, target += 0.5) if (f.step(target, actual, ms) != null) jumps++;
  assert.ok(jumps >= 5 && jumps <= 10, `${jumps} jumps`);
  let took = 0;
  for (let ms = 60000; Math.abs(target - actual) > 0.4 && took < 20; ms += 500, took += 0.5, target += 0.5) { const to = f.step(target, actual, ms); actual = (to ?? actual) + 0.5; }
  assert.ok(took <= 9, `${took} s`);
});

test('the length of an ad is not taken for the one of the title', () => {
  const counts = (length: number, known: number, steady: number, state: number = YT.playing, running = true) => lengthCounts(length, known, state, steady, running);
  assert.equal(counts(15, 0, 60000), false, 'an ad before a title of unknown length');
  assert.equal(counts(15, 201, 60000), false, 'an ad in a title');
  assert.equal(counts(201, 0, 1000), false, 'just named');
  assert.equal(counts(201, 0, 2500), true);
  assert.equal(counts(201, 15, 2500), true, 'a longer one corrects a wrong one');
  assert.equal(counts(180, 201, 91000), true, 'a shorter one that stays');
  assert.equal(counts(201, 0, 2500, YT.playing, false), false, 'its time stands still');
  assert.equal(counts(201, 0, 2500, YT.paused), false);
  assert.equal(counts(40, 0, 100, YT.ended), true, 'a short title is over');
  assert.equal(counts(15, 201, 100, YT.ended), false);
});
