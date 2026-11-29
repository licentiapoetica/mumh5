import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PluginPace, PLUGIN_BURST, PLUGIN_RATE } from '../src/core/plugin-pace.ts';
import { MumbleClient } from '../src/core/client.ts';
import { createCodec, FrameReader } from '../src/core/proto.ts';
import type { Transport } from '../src/core/transport.ts';

// Murmur's plugin bucket as measured: a burst of 15, then 4 a second. Its timer restarts only
// when a whole message has leaked, and the rest of that time is lost.
class MurmurBucket {
  private tokens = 0;
  private start = 0;
  private max = 15;
  private perSecond = 4;
  accept(now: number): boolean {
    const drained = Math.floor((now - this.start) * this.perSecond / 1000);
    if (drained > 0) { this.start = now; this.tokens = Math.max(0, this.tokens - drained); }
    if (this.tokens + 1 > this.max) return false;
    this.tokens++;
    return true;
  }
}

test('a burst goes at once, the rest at the leak rate, and the server never drops one', () => {
  const pace = new PluginPace();
  const server = new MurmurBucket();
  let now = 1_000_000, sent = 0;
  const times: number[] = [];
  while (sent < 60) {
    while (sent < 60 && pace.room(now) > 0) {
      assert.ok(server.accept(now + Math.random() * 200), `message ${sent} dropped at ${now}`);
      pace.sent(now);
      times.push(now);
      sent++;
    }
    now += Math.max(1, pace.wait(now, 60 - sent));
  }
  assert.equal(times.filter(t => t === times[0]).length, PLUGIN_BURST);
  const rest = (times.at(-1)! - times[PLUGIN_BURST]) / 1000;
  const rate = (60 - PLUGIN_BURST - 1) / rest;
  assert.ok(rate > 2.5 && rate <= PLUGIN_RATE, `${rate.toFixed(2)} a second after the burst`);
});

test('any spacing stays within what the server lets through', () => {
  for (let run = 0; run < 200; run++) {
    const pace = new PluginPace();
    const server = new MurmurBucket();
    let now = 1_000_000;
    for (let i = 0; i < 80; i++) {
      // Arbitrary gaps, including the ones that lose the most to the server's rounding
      now += [0, 1, 249, 251, 499, 501, 1000, Math.random() * 700][Math.floor(Math.random() * 8)];
      if (pace.room(now) === 0) now += pace.wait(now, 1);
      assert.ok(pace.room(now) > 0, 'wait leaves room');
      assert.ok(server.accept(now + Math.random() * 250), `run ${run}, message ${i}`);
      pace.sent(now);
    }
  }
});

test('waiting with nothing to wait for is no wait', () => {
  const pace = new PluginPace();
  assert.equal(pace.room(0), PLUGIN_BURST);
  assert.equal(pace.wait(0, 3), 0);
});

function setup(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const every = MumbleClient.every;
  MumbleClient.every = () => () => {};
  t.after(() => { MumbleClient.every = every; });
  const written: Uint8Array[] = [];
  const transport: Transport = { onData: null, onClose: null, send: b => { written.push(b); }, close() {} };
  const codec = createCodec();
  const client = new MumbleClient(codec);
  client.connect(transport, { username: 'u' });
  client.session = 1;
  for (const id of [2, 3]) client.users.set(id, { session: id } as never);
  t.mock.timers.tick(2000);
  written.length = 0;
  // The data of each plugin message that left, in order
  const sent = () => {
    const out: { to: number[]; data: number }[] = [];
    const reader = new FrameReader();
    for (const b of written) reader.push(b, (id, body) => {
      const m = codec.decode(id, body)!;
      if (m.name === 'PluginDataTransmission') {
        const v = m.msg as { receiverSessions: number[]; data: Uint8Array };
        out.push({ to: [...v.receiverSessions], data: v.data[0] });
      }
    });
    return out;
  };
  return { client, sent };
}

test('the client queues plugin data over the limit, urgent first, and drops it on close', t => {
  const { client, sent } = setup(t);
  for (let i = 0; i < 20; i++) client.sendPluginData([2], 'x', new Uint8Array([i]));
  assert.equal(sent().length, PLUGIN_BURST);
  assert.equal(client.pluginsQueued, 20 - PLUGIN_BURST);
  // A connection is being set up: it passes what waits
  client.sendPluginData([3], 'x', new Uint8Array([100]), true);
  client.sendPluginData([3], 'x', new Uint8Array([101]), true);
  t.mock.timers.tick(1300);
  const after = sent().slice(PLUGIN_BURST);
  assert.deepEqual(after.slice(0, 2).map(m => m.data), [100, 101], JSON.stringify(after));
  // Someone who left gets nothing, and the rest is not lost
  const gone = sent().length;
  assert.ok(gone < 20 + 2 && client.pluginsQueued > 0, 'some still wait');
  client.users.delete(2);
  t.mock.timers.tick(5000);
  assert.equal(sent().length, gone);
  assert.equal(client.pluginsQueued, 0);

  for (let i = 0; i < 20; i++) client.sendPluginData([3], 'x', new Uint8Array([i]));
  client.disconnect();
  const before = sent().length;
  t.mock.timers.tick(10_000);
  assert.equal(sent().length, before, 'nothing after closing');
});
