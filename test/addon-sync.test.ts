import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddonState, ToAddon } from '../src/core/addon.ts';
import { AddonSync, Follower, type Report, type Wanted } from '../src/core/addon-sync.ts';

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

test('a player that does not move is asked less often and caught up with after', () => {
  const f = new Follower();
  let target = 30, actual = 0, jumps = 0;
  for (let ms = 0; ms < 60000; ms += 500, target += 0.5) if (f.step(target, actual, ms) != null) jumps++;
  assert.ok(jumps >= 5 && jumps <= 10, `${jumps} jumps`);
  let took = 0;
  for (let ms = 60000; Math.abs(target - actual) > 0.4 && took < 20; ms += 500, took += 0.5, target += 0.5) { const to = f.step(target, actual, ms); actual = (to ?? actual) + 0.5; }
  assert.ok(took <= 9, `${took} s`);
});

/** An add-on's player and the channel, half a second at a time. */
function channel(over: Partial<Wanted> = {}) {
  const sent: ToAddon[] = [], reports: Report[] = [];
  let now = 0, failed = false;
  const w: Wanted = { item: 'a', key: 'k', status: 'buffering', position: 0, duration: null, live: false, ...over };
  const p = { state: 'loading' as AddonState['state'], time: 0, busy: false, live: false, duration: undefined as number | undefined, silent: false };
  const sync = new AddonSync(m => {
    sent.push(m);
    if (p.busy) return;
    if (m.type === 'load') { p.state = m.playing ? 'playing' : 'paused'; p.time = m.position; }
    if (m.type === 'play') p.state = 'playing';
    if (m.type === 'pause') p.state = 'paused';
    if (m.type === 'seek') p.time = m.position;
  }, (_item, r) => { reports.push(r); if (r.ready && w.status === 'buffering') w.status = 'playing'; }, f => { failed = f; });
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 2; i++) {
      sync.step({ ...w }, now);
      now += 500;
      if (w.status === 'playing') w.position += 0.5;
      if (p.state === 'playing' && !p.busy) p.time += 0.5;
      if (!p.silent) sync.heard({ type: 'state', item: w.item, state: p.state, time: p.time, duration: p.duration, live: p.live, busy: p.busy }, now);
    }
  };
  const since = (n: number) => sent.slice(n).map(m => m.type);
  return { w, p, sync, sent, reports, run, since, get failed() { return failed; } };
}

test('loads, says when it is there, and names length and live once', () => {
  const c = channel();
  c.p.duration = 60;
  c.run(5);
  assert.deepEqual(c.sent.slice(0, 1), [{ type: 'load', item: 'a', key: 'k', position: 0, duration: null, live: false, playing: true }]);
  assert.deepEqual(c.reports.filter(r => r.duration), [{ duration: 60 }]);
  assert.ok(c.reports.some(r => r.ready));
  const n = c.sent.length;
  c.w.item = 'b'; c.w.status = 'buffering'; c.p.live = true;
  c.run(5);
  assert.deepEqual(c.reports.filter(r => r.live), [{ live: true }]);
  assert.deepEqual(c.since(n), ['load'], 'no jumps in a live title');
});

test('follows a pause, a jump and what someone does in the frame', () => {
  const c = channel();
  c.run(4);
  const n = c.sent.length;
  c.w.status = 'paused';
  c.run(4);
  assert.deepEqual([c.p.state, c.since(n)], ['paused', ['pause']]);
  c.w.position = 40;
  c.run(4);
  assert.equal(c.p.time, 40, 'also while it is paused');
  c.w.status = 'playing';
  c.run(4);
  c.p.state = 'paused';
  c.run(4);
  assert.equal(c.p.state, 'playing');
  c.p.time = 5;
  c.run(8);
  assert.ok(Math.abs(c.p.time - c.w.position) < 0.5, `${c.p.time} instead of ${c.w.position}`);
});

test('a busy player is left alone, but hears about a pause for everyone', () => {
  const c = channel();
  c.run(4);
  c.p.busy = true;
  const n = c.sent.length;
  c.run(30);
  assert.deepEqual(c.since(n), []);
  c.w.status = 'paused'; c.run(1);
  c.w.status = 'playing'; c.run(1);
  assert.deepEqual(c.since(n), ['pause', 'play']);
  c.p.busy = false;
  c.run(8);
  assert.ok(Math.abs(c.p.time - c.w.position) < 0.5);
});

test('gives up a title once, and takes that back when it plays after all', () => {
  const c = channel();
  c.p.silent = true;
  c.run(25);
  assert.deepEqual([c.failed, c.reports], [true, [{ failed: true }]], 'an add-on that says nothing');
  c.p.silent = false;
  c.run(1);
  assert.equal(c.failed, false);
  c.sync.gaveUp('other');
  assert.equal(c.failed, false, 'not for another title');
  c.sync.gaveUp('a');
  c.w.item = 'b';
  c.run(1);
  assert.equal(c.failed, false, 'the next one is tried');
});

test('at the end nothing is started again', () => {
  const c = channel({ duration: 10 });
  c.run(9);
  c.w.position = 10; c.w.status = 'playing'; c.p.state = 'ended';
  const n = c.sent.length;
  c.run(2);
  assert.deepEqual(c.since(n), []);
});

test('a player that comes after the clock has started says so once', () => {
  const c = channel({ status: 'playing', position: 30 });
  c.run(10);
  assert.deepEqual(c.reports, [{ ready: true }]);
});

test('the end of a title that never named its length is its length, but not a jump of one person', () => {
  const c = channel();
  c.run(10);
  const n = c.reports.length;
  c.p.state = 'ended'; c.p.time = 200;
  c.run(0.5);
  assert.deepEqual(c.reports.slice(n), []);
  c.p.time = c.w.position;
  c.run(1);
  assert.equal(c.reports.length, n + 1);
  assert.ok(Math.abs(c.reports[n].duration! - c.w.position) < 1.5);
});
