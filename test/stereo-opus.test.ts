import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stereoOpus } from '../src/core/stereo-opus.ts';

test('stereo Opus is asked for and the rest kept', () => {
  const head = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n';
  const wanted = 'stereo=1;sprop-stereo=1;maxaveragebitrate=192000';
  assert.equal(stereoOpus(head + 'a=fmtp:111 minptime=10;useinbandfec=1\r\na=recvonly\r\n', 192_000), head + `a=fmtp:111 minptime=10;useinbandfec=1;${wanted}\r\na=recvonly\r\n`);
  assert.equal(stereoOpus(head + 'a=recvonly\r\n', 192_000), head + `a=fmtp:111 ${wanted}\r\na=recvonly\r\n`);
  assert.equal(stereoOpus(head + 'a=fmtp:111 stereo=0\r\n', 192_000), head + `a=fmtp:111 ${wanted}\r\n`);
  assert.equal(stereoOpus('v=0\r\n', 192_000), 'v=0\r\n');
});
