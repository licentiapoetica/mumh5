// The desktop app's loopback TURN for mumpeer lanes, driven by a small client written here: the
// same steps Chromium takes, over TCP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { startLaneTurn, turnCredential, build, parse, xorAddress, unxorAddress, type VirtualTurnPeer } from '../electron/turn.ts';

const SECRET = 'test-secret';

let counter = 0;
const header = () => { const h = new Uint8Array(20); new DataView(h.buffer).setUint32(4, 0x2112a442); h[19] = ++counter; h[18] = counter >> 8; return h; };
const text = (s: string) => new TextEncoder().encode(s);
const attr = (m: NonNullable<ReturnType<typeof parse>>, type: number) => m.attrs.find(a => a.type === type)?.value;
const code = (m: NonNullable<ReturnType<typeof parse>>) => { const e = attr(m, 0x0009); return e ? e[2] * 100 + e[3] : 0; };

// One client connection to the listener
async function connect(port: number) {
  const inbox: Uint8Array[] = [];
  const waiting: ((m: Uint8Array) => void)[] = [];
  const deliver = (m: Uint8Array) => { const w = waiting.shift(); if (w) w(m); else inbox.push(m); };
  const next = () => new Promise<Uint8Array>((resolve, reject) => {
    const m = inbox.shift();
    if (m) return resolve(m);
    const timer = setTimeout(() => reject(new Error('no answer from the relay')), 3000);
    waiting.push(v => { clearTimeout(timer); resolve(v); });
  });
  const socket = net.connect(port, '127.0.0.1');
  await new Promise<void>((r, j) => { socket.once('connect', () => r()); socket.once('error', j); });
  let pending: Buffer = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = ((pending[0] & 0xc0) === 0 ? 20 : 4) + pending.readUInt16BE(2);
      const framed = (length + 3) & ~3;
      if (pending.length < framed) break;
      deliver(Uint8Array.from(pending.subarray(0, length)));
      pending = pending.subarray(framed);
    }
  });
  return {
    next,
    send: (b: Uint8Array) => { const padded = (b.length + 3) & ~3; socket.write(Buffer.concat([b, Buffer.alloc(padded - b.length)])); },
    close: () => socket.destroy()
  };
}

// Allocate: asked for credentials first, then granted
async function allocate(c: Awaited<ReturnType<typeof connect>>, secret = SECRET, extra: [number, Uint8Array][] = []) {
  const transport: [number, Uint8Array] = [0x0019, Uint8Array.from([17, 0, 0, 0])];
  c.send(build(0x0003, header(), [transport, ...extra]));
  const challenge = parse(await c.next())!;
  assert.equal(challenge.type, 0x0113);
  assert.equal(code(challenge), 401);
  const realm = attr(challenge, 0x0014)!, nonce = attr(challenge, 0x0015)!;
  const username = String(Math.floor(Date.now() / 1000) + 600);
  const key = createHash('md5').update(`${username}:mumh5:${turnCredential(secret, username)}`).digest();
  const auth: [number, Uint8Array][] = [[0x0006, text(username)], [0x0014, realm], [0x0015, nonce]];
  const h = header();
  c.send(build(0x0003, h, [transport, ...extra, ...auth], key));
  const answer = parse(await c.next())!;
  return { answer, key, auth, relay: answer.type === 0x0103 ? unxorAddress(attr(answer, 0x0016)!, h) : null };
}

// A lane: the low side is .1, the high side .2
function fakePeer(high = false): VirtualTurnPeer & { sent: string[]; push(text: string): void; listening(): boolean } {
  let receive: ((data: Uint8Array) => void) | undefined;
  const sent: string[] = [];
  const low = { ip: '192.0.2.1', port: 40000 }, other = { ip: '192.0.2.2', port: 40001 };
  return {
    local: high ? other : low, remote: high ? low : other,
    send: bytes => sent.push(new TextDecoder().decode(bytes)),
    receive: fn => { receive = fn; return () => { receive = undefined; }; },
    sent, push: t => receive?.(text(t)), listening: () => !!receive
  };
}

const address = (h: Uint8Array, ip: string, port: number): [number, Uint8Array] => [0x0012, xorAddress(ip, port, h)!];

test('a lane allocation relays to the other side of the lane and nowhere else', async () => {
  const peer = fakePeer();
  const turn = await startLaneTurn(peer, SECRET);
  const client = await connect(turn.port);
  const { ip, port } = peer.remote;
  try {
    const { answer, relay, auth, key } = await allocate(client);
    assert.equal(answer.type, 0x0103);
    assert.deepEqual(relay, peer.local);
    // The answer is signed, which browsers insist on
    assert.ok(attr(answer, 0x0008), 'message integrity on the answer');

    // Without permission nothing gets through in either direction
    let h = header();
    client.send(build(0x0016, h, [address(h, ip, port), [0x0013, text('too early')]]));
    peer.push('unwanted');
    // Any real address is refused, loopback included
    h = header();
    client.send(build(0x0008, h, [address(h, '127.0.0.1', 9), ...auth], key));
    assert.equal(code(parse(await client.next())!), 403);
    assert.deepEqual(peer.sent, []);

    h = header();
    client.send(build(0x0008, h, [address(h, ip, port), ...auth], key));
    assert.equal(parse(await client.next())!.type, 0x0108);
    h = header();
    client.send(build(0x0016, h, [address(h, ip, port + 1), [0x0013, text('wrong port')]]));
    h = header();
    client.send(build(0x0016, h, [address(h, ip, port), [0x0013, text('right port')]]));
    // An answered request guarantees earlier frames have been handled
    h = header();
    client.send(build(0x0008, h, [address(h, ip, port), ...auth], key));
    assert.equal(parse(await client.next())!.type, 0x0108);
    assert.deepEqual(peer.sent, ['right port']);
    peer.push('from the pair');
    const indication = parse(await client.next())!;
    assert.equal(indication.type, 0x0017);
    assert.deepEqual(unxorAddress(attr(indication, 0x0012)!, indication.header), peer.remote);
    assert.equal(new TextDecoder().decode(attr(indication, 0x0013)), 'from the pair');

    // Channel: the compact framing browsers switch to for media; only to the lane's own port
    h = header();
    client.send(build(0x0009, h, [[0x000c, Uint8Array.from([0x40, 0x01, 0, 0])], address(h, ip, port + 1), ...auth], key));
    assert.equal(code(parse(await client.next())!), 403);
    h = header();
    client.send(build(0x0009, h, [[0x000c, Uint8Array.from([0x40, 0x01, 0, 0])], address(h, ip, port), ...auth], key));
    assert.equal(parse(await client.next())!.type, 0x0109);
    client.send(Uint8Array.from([0x40, 0x01, 0, 5, ...text('media')]));
    peer.push('frames');
    const data = await client.next();
    assert.deepEqual([...data.subarray(0, 4)], [0x40, 0x01, 0, 6]);
    assert.equal(new TextDecoder().decode(data.subarray(4)), 'frames');
    h = header();
    client.send(build(0x0008, h, [address(h, ip, port), ...auth], key));
    assert.equal(parse(await client.next())!.type, 0x0108);
    assert.deepEqual(peer.sent, ['right port', 'media']);

    // Refresh with lifetime 0 ends the allocation
    h = header();
    client.send(build(0x0004, h, [[0x000d, Uint8Array.from([0, 0, 0, 0])], ...auth], key));
    assert.equal(parse(await client.next())!.type, 0x0104);
    assert.equal(peer.listening(), false);
    h = header();
    client.send(build(0x0008, h, [address(h, ip, port), ...auth], key));
    assert.equal(code(parse(await client.next())!), 437);
  } finally {
    client.close();
    turn.close();
  }
  assert.equal(peer.listening(), false);
});

// The relayed address is the side's own: on the high side it is .2, and its permission goes to .1
test('the high side of a pair is told its own relayed address', async () => {
  const peer = fakePeer(true);
  const turn = await startLaneTurn(peer, SECRET);
  const client = await connect(turn.port);
  try {
    const { relay, auth, key } = await allocate(client);
    assert.deepEqual(relay, peer.local);
    const h = header();
    client.send(build(0x0008, h, [address(h, peer.remote.ip, peer.remote.port), ...auth], key));
    assert.equal(parse(await client.next())?.type, 0x0108);
  } finally {
    client.close();
    turn.close();
  }
});

test('wrong credentials, a second allocation, IPv6 and a second client are refused', async () => {
  const turn = await startLaneTurn(fakePeer(), SECRET);
  const a = await connect(turn.port), b = await connect(turn.port), c = await connect(turn.port);
  try {
    assert.equal(code((await allocate(a, 'another-secret')).answer), 401);
    assert.equal(code((await allocate(c, SECRET, [[0x0017, Uint8Array.from([2, 0, 0, 0])]])).answer), 508);
    assert.equal((await allocate(a)).answer.type, 0x0103);
    assert.equal(code((await allocate(a)).answer), 437);
    // One lane, one allocation
    assert.equal(code((await allocate(b)).answer), 486);
  } finally {
    a.close();
    b.close();
    c.close();
    turn.close();
  }
});

test('a malformed attribute is dropped and the listener keeps answering', async () => {
  const turn = await startLaneTurn(fakePeer(), SECRET);
  const client = await connect(turn.port);
  try {
    const { auth, key } = await allocate(client);
    // A two-byte LIFETIME as the very last bytes of a signed Refresh: reading it as 32 bits runs
    // past the message and throws
    const signed = build(0x0004, header(), [...auth], key);
    const broken = new Uint8Array(signed.length + 6);
    broken.set(signed);
    broken.set([0x00, 0x0d, 0x00, 0x02, 0x00, 0x01], signed.length);
    new DataView(broken.buffer).setUint16(2, broken.length - 20);
    client.send(broken);
    const h = header();
    client.send(build(0x0004, h, [[0x000d, Uint8Array.from([0, 0, 0, 60])], ...auth], key));
    const answer = parse(await client.next())!;
    assert.equal(answer.type, 0x0104);
    assert.deepEqual([...attr(answer, 0x000d)!], [0, 0, 0, 60]);
  } finally {
    client.close();
    turn.close();
  }
});
