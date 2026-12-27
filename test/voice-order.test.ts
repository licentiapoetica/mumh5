import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceOrder, opusFrames } from '../src/core/voice-order.ts';

// Packets of 20 ms: [frame number, arrival ms, last?]. Says what came out, "+n" for a gap of n before it.
function feed(packets: [number, number, boolean?][], hold = 40): string[] {
  const o = new VoiceOrder<number>(), out: string[] = [];
  const add = (list: { frame: number; gap: number }[]) => { for (const p of list) out.push(p.gap ? `+${p.gap} ${p.frame}` : `${p.frame}`); };
  for (const [frame, at, last] of packets) add(o.push(frame, frame, 2, !!last, at, hold));
  add(o.due(Infinity, 0));
  return out;
}

test('in order, everything passes at once', () => {
  const o = new VoiceOrder<string>();
  for (let i = 0; i < 5; i++) assert.equal(o.push('x', i * 2, 2, false, i * 20, 40).length, 1);
  assert.equal(o.waiting, false);
});
test('swapped packets are put back, a late one is dropped', () => {
  assert.deepEqual(feed([[0, 0], [4, 20], [2, 25], [6, 60]]), ['0', '2', '4', '6']);
  assert.deepEqual(feed([[0, 0], [4, 20], [6, 40], [8, 61], [2, 65], [10, 80]]), ['0', '+2 4', '6', '8', '10']);
});
test('packets given up too early are counted, lost ones are not', () => {
  const o = new VoiceOrder<number>();
  for (const [f, at] of [[0, 0], [4, 20], [6, 40], [2, 45], [10, 60], [12, 80]]) o.push(f, f, 2, false, at, 10);
  assert.equal(o.late, 1);
});
test('a lost packet is given up after the wait, or once enough wait behind it', () => {
  assert.deepEqual(feed([[0, 0], [4, 20], [6, 30], [8, 61]]), ['0', '+2 4', '6', '8']);
  assert.deepEqual(feed([[0, 0], [4, 1], [6, 2], [8, 3], [10, 4]]), ['0', '+2 4', '6', '8', '10']);
});
test('a new transmission may start at any number', () => {
  assert.deepEqual(feed([[10, 0], [12, 20, true], [0, 200], [2, 220]]), ['10', '12', '0', '2'], 'after the end');
  assert.deepEqual(feed([[10, 0], [12, 20], [0, 900], [2, 920]]), ['10', '12', '0', '2'], 'the end got lost');
  assert.deepEqual(feed([[500, 0], [502, 20], [0, 40], [2, 60]]), ['500', '502', '0', '2'], 'at once');
  assert.deepEqual(feed([[0, 0], [2, 20], [900, 40]]), ['0', '2', '900'], 'a jump is not loss');
});
test('a packet from before the end that comes after it does not start a new transmission', () => {
  assert.deepEqual(feed([[0, 0], [2, 20], [6, 40, true], [8, 81], [4, 85]]).includes('4'), false);
});
test('senders that count wrongly are still heard, without covering that never ends', () => {
  const count = (step: number) => feed(Array.from({ length: 50 }, (_, i) => [i * step, i * 20] as [number, number]));
  assert.equal(count(0).length, 50, 'always the same number');
  assert.equal(count(1).length, 50, 'counting packets');
  const four = count(4);
  assert.equal(four.length, 50, 'counting too fast');
  assert.ok(four.filter(x => x.startsWith('+')).length <= 3);
});
test('the length of Opus packets', () => {
  const toc = (config: number, code = 0) => config << 3 | code;
  assert.equal(opusFrames(new Uint8Array([toc(1)])), 2);
  assert.equal(opusFrames(new Uint8Array([toc(3)])), 6);
  assert.equal(opusFrames(new Uint8Array([toc(15)])), 2);
  assert.equal(opusFrames(new Uint8Array([toc(31)])), 2);
  assert.equal(opusFrames(new Uint8Array([toc(30, 1)])), 2);
  assert.equal(opusFrames(new Uint8Array([toc(31, 3), 3])), 6);
  assert.equal(opusFrames(new Uint8Array()), 0);
});
