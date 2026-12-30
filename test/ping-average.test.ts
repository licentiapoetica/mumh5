// Our pings as the server hears them: it shows others only what we report
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MumbleClient } from '../src/core/client.ts';
import { PingAverage } from '../src/core/ping-average.ts';
import { FrameReader, createCodec } from '../src/core/proto.ts';

test('mean and variance; a clock that moved back is ignored', () => {
  const p = new PingAverage();
  assert.equal(p.variance, 0);
  for (const ms of [10, 20, -500, 30]) p.add(ms);
  assert.equal(p.count, 3);
  assert.equal(p.mean, 20);
  assert.ok(Math.abs(p.variance - 200 / 3) < 1e-9);
});

test('a client without UDP reports its TCP pings with the next ping', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 });
  const codec = createCodec();
  const reader = new FrameReader();
  const pings: any[] = [];
  const transport: any = { close() {}, onData: null, onClose: null, send: (b: Uint8Array) => reader.push(b, (id, body) => {
    const d = codec.decode(id, body);
    if (d?.name === 'Ping') pings.push(d.msg);
  }) };
  const client = new MumbleClient(codec);
  t.after(() => client.disconnect('done'));
  client.connect(transport, { username: 'x' });
  t.mock.timers.tick(5000);
  assert.equal(pings.length, 1);
  assert.ok(!pings[0].tcp_packets, 'nothing measured yet');
  t.mock.timers.tick(40);
  transport.onData(codec.encode('Ping', { timestamp: Number(pings[0].timestamp) }));
  t.mock.timers.tick(4960);
  assert.equal(pings.length, 2);
  assert.equal(pings[1].tcp_packets, 1);
  assert.equal(pings[1].tcp_ping_avg, 40);
  assert.ok(!pings[1].udp_packets);
});
