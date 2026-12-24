import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTime } from '../src/core/clock-time.ts';
import { stereoOpus } from '../src/core/stereo-opus.ts';
import { isMediaTicket, mayContact, mediaIdentity, mediaRoutes, newNonce, positionAt, readTicket } from '../src/core/media-signal.ts';

const nonce = 'ab'.repeat(16), ticket = 'x'.repeat(43);
const message = (m: object) => 'mumh5-media-ticket:' + Buffer.from(JSON.stringify(m)).toString('base64url');
const read = (change: object = {}) => readTicket(message({ v: [1], n: nonce, url: 'https://media.example.com/m/', ticket, ...change }), nonce);

test('our number is random and announced with the version', () => {
  const a = newNonce();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, newNonce());
  assert.equal(mediaIdentity(a), `mumh5-media:1:${a}`);
});

test('a ticket is taken only for our own number, a known version and a safe address', () => {
  assert.deepEqual(read(), { url: 'https://media.example.com/m', ticket });
  assert.deepEqual(read({ url: 'http://127.0.0.1:8790' }), { url: 'http://127.0.0.1:8790', ticket });
  assert.equal(read({ n: 'cd'.repeat(16) }), null);
  assert.equal(read({ v: [2] }), null);
  assert.equal(read({ v: 1 }), null);
  assert.equal(read({ ticket: 'short' }), null);
  for (const url of ['http://media.example.com', 'ftp://media.example.com', 'javascript:alert(1)', 'https://a:b@media.example.com', 'https://media.example.com/?x=1', 'nothing', 5])
    assert.equal(read({ url }), null, String(url));
});

test('anything else is no ticket and does not throw', () => {
  assert.equal(isMediaTicket('hello mumh5-media-ticket:'), false);
  for (const html of ['hello', 'mumh5-media-ticket:', 'mumh5-media-ticket:%%%', 'mumh5-media-ticket:bnVsbA', 'mumh5-media-ticket:' + 'A'.repeat(5000)]) assert.equal(readTicket(html, nonce), null);
});

test('routes follow the setting for screen sharing', () => {
  assert.deepEqual(mediaRoutes('automatic', true), ['relay', 'direct']);
  assert.deepEqual(mediaRoutes('automatic', false), ['direct']);
  assert.deepEqual(mediaRoutes('fallback', true), ['direct', 'relay']);
  assert.deepEqual(mediaRoutes('direct-only', true), ['direct']);
  // Never a quiet direct connection
  assert.deepEqual(mediaRoutes('relay-only', true), ['relay']);
  assert.deepEqual(mediaRoutes('relay-only', false), []);
});

test('with Mumpeer only, no other host than the Mumble server is contacted', () => {
  assert.equal(mayContact('relay-only', 'voice.example.com', 'https://voice.example.com/media'), true);
  assert.equal(mayContact('relay-only', 'voice.example.com', 'https://media.example.com'), false);
  assert.equal(mayContact('automatic', 'voice.example.com', 'https://media.example.com'), true);
});

test('the position moves only while playing and stops at the end', () => {
  const item = { id: '1', title: '', artist: '', kind: 'audio' as const, live: false, duration: 60, art: null };
  assert.equal(positionAt({ status: 'playing', position: 10, item }, 1000, 6000), 15);
  assert.equal(positionAt({ status: 'paused', position: 10, item }, 1000, 6000), 10);
  assert.equal(positionAt({ status: 'buffering', position: 10, item }, 1000, 6000), 10);
  assert.equal(positionAt({ status: 'playing', position: 58, item }, 0, 60000), 60);
  assert.equal(positionAt({ status: 'playing', position: 5, item: null }, 0, 1000), 6);
});

test('times read like a clock', () => {
  assert.deepEqual([0, 5.9, 65, 3661, -3, NaN].map(clockTime), ['0:00', '0:05', '1:05', '1:01:01', '0:00', '0:00']);
});

test('stereo Opus is asked for and the rest kept', () => {
  const head = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n';
  const wanted = 'stereo=1;sprop-stereo=1;maxaveragebitrate=192000';
  assert.equal(stereoOpus(head + 'a=fmtp:111 minptime=10;useinbandfec=1\r\na=recvonly\r\n', 192_000), head + `a=fmtp:111 minptime=10;useinbandfec=1;${wanted}\r\na=recvonly\r\n`);
  assert.equal(stereoOpus(head + 'a=recvonly\r\n', 192_000), head + `a=fmtp:111 ${wanted}\r\na=recvonly\r\n`);
  assert.equal(stereoOpus(head + 'a=fmtp:111 stereo=0\r\n', 192_000), head + `a=fmtp:111 ${wanted}\r\n`);
  assert.equal(stereoOpus('v=0\r\n', 192_000), 'v=0\r\n');
});
