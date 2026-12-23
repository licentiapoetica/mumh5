import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedGroup, mayLink, mayUnlink, linkState } from '../src/core/channel-links.ts';
import { PERM, MumbleClient } from '../src/core/client.ts';
import { createCodec } from '../src/core/proto.ts';
import type { Transport } from '../src/core/transport.ts';

const map = (links: Record<number, number[]>) =>
  new Map(Object.entries(links).map(([id, l]) => [Number(id), { links: new Set(l) }]));

test('links chain through other channels, as Murmur sends speech', () => {
  const chans = map({ 1: [2], 2: [1, 3], 3: [2], 4: [] });
  assert.deepEqual([...linkedGroup(chans, 1)].sort(), [2, 3]);
  assert.deepEqual([...linkedGroup(chans, 4)], []);
});

test('a link to a removed channel is ignored', () => {
  assert.deepEqual([...linkedGroup(map({ 1: [9] }), 1)], []);
});

test('linking needs Link on both channels, unlinking only on the edited one', () => {
  const allowed = new Set([1, 2]);
  const can = (id: number, bit: number) => (id === 5 ? null : bit === PERM.LinkChannel && allowed.has(id));
  assert.equal(mayLink(can, 1, 2), true);
  assert.equal(mayLink(can, 1, 3), false);
  assert.equal(mayLink(can, 3, 1), false);
  assert.equal(mayLink(can, 1, 5), null);
  assert.equal(mayLink(can, 3, 5), false);
  assert.equal(mayUnlink(can, 1), true);
  assert.equal(mayUnlink(can, 3), false);
});

test('the tree tells channels linked to yours from other links', () => {
  const chans = map({ 1: [2], 2: [1, 3], 3: [2], 4: [5], 5: [4], 6: [] });
  const can = (id: number) => id !== 3;
  assert.deepEqual(linkState(chans, can, 1, 1), { kind: 'here' });
  assert.deepEqual(linkState(chans, can, 2, 1), { kind: 'yours', heard: true });
  assert.deepEqual(linkState(chans, can, 3, 1), { kind: 'yours', heard: false });
  assert.deepEqual(linkState(chans, can, 4, 1), { kind: 'other' });
  assert.deepEqual(linkState(chans, can, 6, 1), { kind: 'none' });
  assert.deepEqual(linkState(chans, can, 6, 6), { kind: 'none' });
  assert.deepEqual(linkState(chans, can, 2, null), { kind: 'other' });
});

test('the client keeps links on both channels, as Murmur announces a change only on one', () => {
  const codec = createCodec();
  const transport: Transport = { onData: null, onClose: null, send() {}, close() {} };
  const client = new MumbleClient(codec);
  client.connect(transport, { username: 'u' });
  const state = (msg: Record<string, unknown>) => transport.onData?.(codec.encode('ChannelState', msg));
  state({ channel_id: 0, name: 'Root' });
  state({ channel_id: 1, parent: 0, name: 'A' });
  state({ channel_id: 2, parent: 0, name: 'B' });
  const links = (id: number) => [...client.channels.get(id)!.links];
  state({ channel_id: 1, links_add: [2] });
  assert.deepEqual([links(1), links(2)], [[2], [1]]);
  state({ channel_id: 2, links_remove: [1] });
  assert.deepEqual([links(1), links(2)], [[], []]);
  state({ channel_id: 1, links: [0, 2] });
  assert.deepEqual([links(0), links(2)], [[1], [1]]);
  transport.onData?.(codec.encode('ChannelRemove', { channel_id: 2 }));
  assert.deepEqual(links(1), [0]);
  client.disconnect();
});
