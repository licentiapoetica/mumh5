import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { FILTER_SCRIPT } from '../electron/youtube-filter.ts';
import { embedUrl, Follower, readMessage } from '../src/core/youtube-embed.ts';

test('the address of the player', () => {
  const u = new URL(embedUrl('J7p4bzqLvCw', 12.9, 'https://voice.example.com'));
  assert.equal(u.origin + u.pathname, 'https://www.youtube-nocookie.com/embed/J7p4bzqLvCw');
  assert.deepEqual([u.searchParams.get('start'), u.searchParams.get('origin'), u.searchParams.get('controls')], ['12', 'https://voice.example.com', '0']);
  assert.equal(new URL(embedUrl('a/../b?x', 0, 'file://')).pathname, '/embed/a%2F..%2Fb%3Fx');
  assert.ok(!embedUrl('x', 0, 'null').includes('origin='));
});

test('messages of the player', () => {
  assert.deepEqual(readMessage(JSON.stringify({ event: 'onError', info: 150 })), { error: 150 });
  const m = readMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: 1, currentTime: 3.5, duration: 200, videoData: { video_id: 'x', isLive: false } } }));
  assert.deepEqual(m, { state: 1, time: 3.5, duration: 200, video: 'x', live: false });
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

function inFrame(hostname: string) {
  class Response { body: string; constructor(b: string) { this.body = b; } async json() { return JSON.parse(this.body); } }
  const context = vm.createContext({ location: { hostname }, Response });
  vm.runInContext('var window = globalThis', context);
  vm.runInContext(FILTER_SCRIPT, context);
  return (code: string) => vm.runInContext(code, context);
}

test('the filter takes ads out of the player data and nothing else', async () => {
  const data = JSON.stringify({ adPlacements: [1], playerAds: [1], adSlots: [1], streamingData: { a: 1 }, playerResponse: { adPlacements: [2], videoDetails: {} } });
  const run = inFrame('www.youtube-nocookie.com');
  const left = '{"streamingData":{"a":1},"playerResponse":{"videoDetails":{}}}';
  assert.equal(run(`JSON.stringify(JSON.parse(${JSON.stringify(data)}))`), left);
  assert.equal(JSON.stringify(await run(`new Response(${JSON.stringify(data)}).json()`)), left);
  assert.equal(run('JSON.stringify([JSON.parse("null"), JSON.parse("[1]"), JSON.parse("3")])'), '[null,[1],3]');
  assert.throws(() => run('JSON.parse("{")'));
  assert.equal(run('ytInitialPlayerResponse = { adSlots: [1], a: 1 }; JSON.stringify(ytInitialPlayerResponse)'), '{"a":1}');
  assert.equal(inFrame('youtube.com.evil.example')(`JSON.stringify(JSON.parse(${JSON.stringify(data)}))`), data);
});
