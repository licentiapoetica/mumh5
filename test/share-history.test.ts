import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSample, historyText } from '../src/lib/share-history.ts';

const report = (stats: Record<string, unknown>[]) => new Map(stats.map((s, i) => [String(i), s])) as unknown as RTCStatsReport;
const inbound = (timestamp: number, bytesReceived: number, framesDecoded: number, packetsLost: number) => report([
  { type: 'inbound-rtp', kind: 'video', timestamp, bytesReceived, framesDecoded, packetsLost, framesDropped: 0, frameWidth: 1280, frameHeight: 720, jitter: 0.257 },
  { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.1, availableOutgoingBitrate: 300000 }
]);

test('a sample holds the rates between two readings, without the viewer\'s own capacity', () => {
  const first = readSample(inbound(1000, 0, 0, 381), false, null)!;
  assert.equal(first.sample, null);
  const { sample } = readSample(inbound(3000, 250_000, 8, 386), false, first.counters)!;
  assert.deepEqual([sample!.fps, sample!.kbit, sample!.lost, sample!.jitter, sample!.rtt, sample!.capacity], [4, 1000, 5, 257, 100, null]);
});

test('a standstill reads as 0 fps', () => {
  const first = readSample(inbound(1000, 100, 5, 0), false, null)!;
  assert.equal(readSample(inbound(2000, 100, 5, 0), false, first.counters)!.sample!.fps, 0);
});

test('our own stream says what holds it back, and the text has one line per sample', () => {
  const outbound = (timestamp: number, framesEncoded: number) => report([
    { type: 'outbound-rtp', kind: 'video', timestamp, bytesSent: 0, framesEncoded, qualityLimitationReason: 'cpu' },
    { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.02 }
  ]);
  const first = readSample(outbound(1000, 0), true, null)!;
  const { sample } = readSample(outbound(2000, 30), true, first.counters)!;
  assert.deepEqual([sample!.fps, sample!.limit, sample!.lostShare], [30, 'cpu', 2]);
  const lines = historyText([sample!], true).split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[2], /\t30\t0\t-\t-\t2\tcpu\t-$/);
});

test('without video there is nothing to record', () => {
  assert.equal(readSample(report([]), false, null), null);
});
