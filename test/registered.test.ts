import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec, FrameReader } from '../src/core/proto.ts';
import { MumbleClient, type Channel } from '../src/core/client.ts';
import { lastChannelName, lastChannelOf, parseLastSeen, type RegisteredUser } from '../src/core/registered.ts';
import { pickLocale } from '../src/core/i18n.ts';
import type { Transport } from '../src/core/transport.ts';

const codec = createCodec();

test('the user list carries last seen and last channel, and tells missing values apart', () => {
  const client = new MumbleClient(codec);
  const transport: Transport = { onData: null, onClose: null, send: () => {}, close: () => {} };
  client.connect(transport, { username: 'a', os: 'test' });
  let list: RegisteredUser[] = [];
  client.on('userList', l => { list = l; });
  transport.onData!(codec.encode('UserList', { users: [
    { user_id: 1, name: 'full', last_seen: '2026-12-31T00:42:16Z', last_channel: 7 },
    { user_id: 2, name: 'root', last_seen: 'yesterday', last_channel: 0 },
    { user_id: 3, name: 'bare' },
    { user_id: 4 }
  ] }));
  client.disconnect();
  assert.deepEqual(list, [
    { id: 1, name: 'full', lastSeen: Date.UTC(2026, 11, 31, 0, 42, 16), lastChannel: 7 },
    { id: 2, name: 'root', lastSeen: null, lastChannel: 0 },
    { id: 3, name: 'bare', lastSeen: null, lastChannel: null }
  ]);
});

test('a rename is never sent without a name, which would delete the registration', () => {
  const client = new MumbleClient(codec);
  const reader = new FrameReader();
  const sent: any[] = [];
  const transport: Transport = { onData: null, onClose: null, close: () => {},
    send: b => reader.push(b, (id, body) => { const m = codec.decode(id, body); if (m?.name === 'UserList') sent.push(m.msg); }) };
  client.connect(transport, { username: 'a', os: 'test' });
  for (const blank of ['', ' ', '\t\n']) assert.equal(client.renameRegistration(5, blank), false);
  assert.equal(client.renameRegistration(5, ' new '), true);
  client.disconnect();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].users[0].user_id, sent[0].users[0].name], [5, 'new']);
});

test('last seen: only a full time with a zone is a date', () => {
  const at = Date.UTC(2026, 1, 28, 12, 0, 5);
  assert.equal(parseLastSeen('2026-02-28T12:00:05Z'), at);
  assert.equal(parseLastSeen('2026-02-28T12:00:05.000Z'), at);
  assert.equal(parseLastSeen('2026-02-28T14:00:05+02:00'), at);
  for (const bad of [undefined, null, '', 'never', '2026-02-28', '2026-02-28T12:00:05', '2026-02-28 12:00:05', '2026-02-30T12:00:05Z',
    '2026-13-01T12:00:05Z', '2026-02-28T25:00:05Z', '0000-00-00T00:00:00Z', '1970-01-01T00:00:00Z', '28/02/2026']) {
    assert.equal(parseLastSeen(bad), null, String(bad));
  }
});

test('the last channel is named only while it is the same channel', () => {
  const ch = (id: number, name: string) => ({ id, name }) as Channel;
  const user = (lastChannel: number | null): RegisteredUser => ({ id: 1, name: 'a', lastSeen: null, lastChannel });
  const channels = new Map([[0, ch(0, 'Root')], [7, ch(7, 'Games')]]);
  const games = lastChannelOf(user(7), channels);
  assert.equal(lastChannelName(games, channels), 'Games');
  // Unknown to us, not sent, and 0, where Murmur also puts people whose channel was deleted
  for (const id of [8, null, 0]) assert.equal(lastChannelOf(user(id), channels), null);
  channels.delete(7);
  assert.equal(lastChannelName(games, channels), null, 'removed');
  channels.set(7, ch(7, 'Unrelated'));
  assert.equal(lastChannelName(games, channels), null, 'its id was given to a new channel');
});

test('dates follow the region of the browser within the chosen language', () => {
  assert.equal(pickLocale(['en-GB', 'de-AT'], 'en'), 'en-GB');
  assert.equal(pickLocale(['en-GB', 'de-AT'], 'de'), 'de-AT');
  assert.equal(pickLocale(['en-GB'], 'de'), 'de');
  assert.equal(pickLocale([], 'en'), 'en');
});
