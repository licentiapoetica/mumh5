import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBot, decodePair, encodePair, pairUses, relayPorts, requestPair, sameRelayHost } from '../src/core/mumpeer-signal.ts';
import { SHARE, decodeShareFlow, decodeWatchRequest, encodeShare, ShareAssembler } from '../src/core/share-signal.ts';

const encoder = new TextEncoder();
const json = (value: object) => encoder.encode(JSON.stringify(value));
const rid = '123456789abcdef0';
const hash = 'ab'.repeat(20);
const fp = 'cd'.repeat(32);
const tok = 'A'.repeat(43);

test('relay requirements and endpoint are read from a bounded bot announcement', () => {
  const relay = { v: 1, t: 'relay', host: 'relay.example.org', tcp: 443, fp, state: 'up', seq: 3 };
  assert.deepEqual(decodeBot(json({ ...relay, u: ['img'], reg: true, unknown: 0 })), {
    t: 'relay', host: relay.host, tcp: 443, fp, state: 'up', seq: 3, registeredOnly: true, screen: false, files: false, uses: ['img']
  });
  // Files are a use of their own; an announcement without a list allows everything
  const uses = (u?: string[]) => {
    const m = decodeBot(json(u ? { ...relay, u } : relay));
    return m?.t === 'relay' ? [m.screen, m.files] : null;
  };
  assert.deepEqual(uses(['file']), [false, true]);
  assert.deepEqual(uses(), [true, true]);
  assert.equal(decodeBot(json({ ...relay, host: '2001:db8::1' }))?.t, 'relay');
  assert.equal(decodeBot(json({ ...relay, host: 'localhost:443' })), null);
  assert.equal(decodeBot(json({ ...relay, tcp: 65536 })), null);
  assert.equal(decodeBot(json({ ...relay, fp: 'bad' })), null);
  assert.equal(decodeBot(json({ ...relay, extension: 'x'.repeat(1000) })), null);
});

test('relay ports are 443 and the valid ones added in Settings', () => {
  assert.deepEqual(relayPorts(''), [443]);
  assert.deepEqual(relayPorts('8443, 7443;443  1 65535'), [443, 8443, 7443, 1, 65535]);
  for (const bad of ['0', '65536', 'any', '*', '-1', '1-65535', '8443.5', '0x1bb', '1e3', '99999999', undefined, null, 8443, ['8443']]) {
    assert.deepEqual(relayPorts(bad), [443], String(bad));
  }
});

test('automatic discovery matches host names and IP addresses without following aliases', () => {
  assert.equal(sameRelayHost('Mumble.Example.org.', 'mumble.example.org'), true);
  assert.equal(sameRelayHost('127.0.0.1', '127.0.0.1'), true);
  assert.equal(sameRelayHost('[2001:0db8:0:0::1]', '2001:db8::1'), true);
  assert.equal(sameRelayHost('localhost', '127.0.0.1'), false);
  assert.equal(sameRelayHost('mumble.example.org', 'relay.mumble.example.org'), false);
  assert.equal(sameRelayHost('mumble.example.org', 'mumble.example.org.attacker.test'), false);
  assert.equal(sameRelayHost('bad:address', 'bad:address'), false);
});

test('a pair request names what it is for', () => {
  assert.equal(JSON.parse(new TextDecoder().decode(requestPair(5, rid))).use, 'scr');
  assert.equal(JSON.parse(new TextDecoder().decode(requestPair(5, rid, 'file'))).use, 'file');
});

test('only well-formed pair credentials enter share negotiation', () => {
  const token = { v: 1, t: 'token', rid, a: 5, b: 7, ttl: 120, tok };
  assert.equal(decodeBot(json(token))?.t, 'token');
  assert.equal(decodeBot(json({ ...token, a: 7 })), null);
  assert.equal(decodeBot(json({ ...token, rid: 'bad' })), null);
  assert.equal(decodeBot(json({ ...token, tok: token.tok + '=' })), null);
  assert.equal(decodeBot(json({ ...token, ttl: -1 })), null);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(requestPair(7, rid))), { v: 1, t: 'token-req', peer: 7, rid, use: 'scr' });
  const msg = { t: 'prepare', share: '0123456789abcdef', rid } as const;
  assert.deepEqual(decodePair(encodePair(msg)), msg);
  assert.equal(decodePair(json({ v: 2, ...msg })), null);
});

test('share capability is optional and the negotiated flow preserves its attempt id', async () => {
  const watch = { id: rid, only: true, direct: false, relay: `${hash}:${fp}` };
  const assembler = new ShareAssembler();
  const [packet] = await encodeShare(SHARE.watch, JSON.stringify({ v: 1, ...watch }));
  assert.equal((await assembler.push(5, packet))?.type, SHARE.watch);
  assert.deepEqual(decodeWatchRequest((await assembler.push(5, packet))?.text), watch);
  assert.equal(decodeWatchRequest(undefined), null);
  assert.equal(decodeWatchRequest(JSON.stringify({ v: 1, ...watch, direct: true })), null);
  const flow = { id: rid, t: 'offer', route: 'mumpeer', sdp: 'v=0\r\n', fallback: false };
  assert.deepEqual(decodeShareFlow(JSON.stringify({ v: 1, ...flow })), flow);
  assert.equal(decodeShareFlow(JSON.stringify({ v: 1, ...flow, route: 'unknown' })), null);
});

test('relay preference and regular retry are optional on the wire', () => {
  const request = { id: rid, only: false, direct: false, relay: `${hash}:${fp}` };
  assert.deepEqual(decodeWatchRequest(JSON.stringify({ v: 1, ...request })), request);
  assert.deepEqual(decodeWatchRequest(JSON.stringify({ v: 1, ...request, preferRelay: true })), { ...request, preferRelay: true });
  assert.equal(decodeWatchRequest(JSON.stringify({ v: 1, ...request, preferRelay: 'yes' })), null);
  const relay = { t: 'relay', id: rid };
  assert.deepEqual(decodeShareFlow(JSON.stringify({ v: 1, ...relay })), relay);
  assert.deepEqual(decodeShareFlow(JSON.stringify({ v: 1, ...relay, retryStandard: true })), { ...relay, retryStandard: true });
});

test('screen sharing asks for a pair only on a route that names mumpeer, whatever files do', () => {
  for (const route of ['standard', 'direct-only', 'off']) {
    assert.deepEqual(pairUses(route, 'relay'), { scr: false, file: true }, route);
    assert.deepEqual(pairUses(route, 'off'), { scr: false, file: false }, route);
  }
  for (const route of ['automatic', 'fallback', 'relay-only']) assert.deepEqual(pairUses(route, 'off'), { scr: true, file: false }, route);
  assert.deepEqual(pairUses('automatic', 'direct'), { scr: true, file: true });
});
