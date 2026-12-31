import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec } from '../src/core/proto.ts';
import { MumbleClient } from '../src/core/client.ts';
import type { Transport } from '../src/core/transport.ts';

const codec = createCodec();

function setup() {
  const client = new MumbleClient(codec);
  const transport: Transport = { onData: null, onClose: null, send: () => {}, close: () => {} };
  client.connect(transport, { username: 'a', os: 'test' });
  const receive = (name: Parameters<typeof codec.encode>[0], msg: Record<string, unknown>) => transport.onData!(codec.encode(name, msg));
  for (const id of [0, 3, 4]) receive('ChannelState', { channel_id: id, name: `c${id}`, ...(id ? { parent: 0 } : {}) });
  receive('UserState', { session: 1, name: 'a', channel_id: 0 });
  // Listened before we connected
  receive('UserState', { session: 2, name: 'b', channel_id: 0, listening_channel_add: [3] });
  receive('ServerSync', { session: 1 });
  return { client, receive, heard: () => [...client.users.get(2)!.listening].sort() };
}

test('listeners: known from the start, added and removed one by one, several channels each', () => {
  const { client, receive, heard } = setup();
  const changes: string[][] = [];
  client.on('user', (_u, changed) => { changes.push(changed); });
  assert.deepEqual(heard(), [3]);
  assert.equal(client.users.get(1)!.listening.size, 0);
  receive('UserState', { session: 2, listening_channel_add: [4] });
  assert.deepEqual(heard(), [3, 4]);
  receive('UserState', { session: 2, self_mute: true });
  assert.deepEqual(heard(), [3, 4], 'other changes leave it alone');
  receive('UserState', { session: 2, listening_channel_remove: [3] });
  assert.deepEqual(heard(), [4]);
  assert.deepEqual(changes, [['listening'], ['selfMute'], ['listening']]);
  assert.equal(client.users.get(2)!.channelId, 0, 'listening is not being there');
  client.disconnect();
});

test('listeners: a shallow copy keeps what it had', () => {
  const { client, receive, heard } = setup();
  const copy = { ...client.users.get(2)! };
  receive('UserState', { session: 2, listening_channel_add: [4] });
  receive('ChannelRemove', { channel_id: 3 });
  assert.deepEqual([...copy.listening], [3]);
  assert.deepEqual(heard(), [4]);
  client.disconnect();
});

test('listeners: a removed channel is forgotten before its id is used again', () => {
  const { client, receive, heard } = setup();
  let atRemoval: number[] | undefined;
  client.on('channelRemove', () => { atRemoval = heard(); });
  receive('ChannelRemove', { channel_id: 3 });
  assert.deepEqual(atRemoval, []);
  receive('ChannelState', { channel_id: 3, parent: 0, name: 'new' });
  assert.deepEqual(heard(), []);
  client.disconnect();
});

test('listeners: a session that comes back after leaving starts without any', () => {
  const { client, receive, heard } = setup();
  receive('UserRemove', { session: 2 });
  assert.equal(client.users.has(2), false);
  receive('UserState', { session: 2, name: 'c', channel_id: 0 });
  assert.deepEqual(heard(), []);
  client.disconnect();
});
