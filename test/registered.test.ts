import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec, FrameReader } from '../src/core/proto.ts';
import { MumbleClient, PERM, type Channel } from '../src/core/client.ts';
import { isInactive, lastChannelName, lastChannelOf, parseLastSeen, removeSeveral, type RegisteredUser } from '../src/core/registered.ts';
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

test('last seen: leaving that we saw counts, since the server does not say it', () => {
  const client = new MumbleClient(codec);
  const transport: Transport = { onData: null, onClose: null, send: () => {}, close: () => {} };
  client.connect(transport, { username: 'a', os: 'test' });
  let list: RegisteredUser[] = [];
  client.on('userList', l => { list = l; });
  const from = Date.now();
  for (const id of [1, 2]) transport.onData!(codec.encode('UserState', { session: id, name: `u${id}`, user_id: id, channel_id: 0 }));
  for (const id of [1, 2]) transport.onData!(codec.encode('UserRemove', { session: id }));
  transport.onData!(codec.encode('UserList', { users: [
    { user_id: 1, name: 'u1', last_seen: '2026-01-01T00:00:00Z' }, { user_id: 2, name: 'u2' }, { user_id: 3, name: 'u3', last_seen: '2026-01-01T00:00:00Z' }
  ] }));
  client.disconnect();
  for (const u of list.slice(0, 2)) assert.ok(u.lastSeen! >= from && u.lastSeen! <= Date.now());
  assert.equal(list[2].lastSeen, Date.UTC(2026, 0, 1));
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

test('inactive: last seen before the chosen time, neither online nor unknown', () => {
  const user = (id: number, lastSeen: number | null): RegisteredUser => ({ id, name: `u${id}`, lastSeen, lastChannel: null });
  const people = [user(1, 999), user(2, 1000), user(3, 1001), user(4, null), user(5, 1)];
  assert.deepEqual(people.filter(u => isInactive(u, new Set([5]), 1000)).map(u => u.id), [1]);
});

// A server's list, over the real client and codec. `keeps` are entries it refuses to remove without a word
function listServer(entries: { id: number; name: string; seen?: string }[], opts: { keeps?: number[]; online?: number[]; self?: number; mute?: number; deny?: boolean } = {}) {
  const client = new MumbleClient(codec);
  const reader = new FrameReader();
  const removed: number[][] = [];
  let list = entries, reads = 0;
  const reply = (name: any, msg: any) => queueMicrotask(() => transport.onData!(codec.encode(name, msg)));
  const transport: Transport = { onData: null, onClose: null, close: () => {},
    send: b => reader.push(b, (id, body) => {
      const m = codec.decode(id, body);
      if (m?.name === 'Ping') reply('Ping', { timestamp: m.msg.timestamp });
      if (m?.name !== 'UserList') return;
      if (m.msg.users?.length) {
        const ids: number[] = m.msg.users.map((u: any) => { assert.ok(!u.name); return u.user_id; });
        removed.push(ids);
        list = list.filter(u => !ids.includes(u.id) || opts.keeps?.includes(u.id));
      } else if (opts.deny) reply('PermissionDenied', { type: 1, permission: PERM.Register, channel_id: 0 });
      else if (++reads !== opts.mute) reply('UserList', { users: list.map(u => ({ user_id: u.id, name: u.name, last_seen: u.seen })) });
    }) };
  client.connect(transport, { username: 'me', os: 'test' });
  const ids = [...(opts.self != null ? [opts.self] : []), ...(opts.online ?? [])];
  ids.forEach((user_id, i) => transport.onData!(codec.encode('UserState', { session: i + 1, name: `on${user_id}`, user_id, channel_id: 0 })));
  transport.onData!(codec.encode('ServerSync', { session: opts.self != null ? 1 : 99 }));
  return { client, removed };
}
const OLD = '2026-01-01T00:00:00Z', BEFORE = Date.UTC(2026, 5, 1), NEW = '2026-12-01T00:00:00Z';
const people = (...ids: number[]) => ids.map(id => ({ id, name: `p${id}` }));

test('removing several: one message, and whoever is still listed was refused', async () => {
  const s = listServer([1, 2, 3, 4].map(id => ({ id, name: `p${id}`, seen: OLD })), { keeps: [2] });
  const r = await removeSeveral(s.client, people(1, 2, 3), BEFORE);
  s.client.disconnect();
  assert.deepEqual(s.removed, [[1, 2, 3]]);
  assert.deepEqual(r, { result: 'done', removed: people(1, 3), kept: [], refused: people(2) });
});

test('removing several: seen again, online, unknown, renamed, yourself and SuperUser stay', async () => {
  const s = listServer([
    { id: 0, name: 'p0', seen: OLD }, { id: 1, name: 'p1', seen: NEW }, { id: 2, name: 'p2', seen: OLD }, { id: 3, name: 'p3' },
    { id: 4, name: 'someone else', seen: OLD }, { id: 5, name: 'p5', seen: OLD }, { id: 6, name: 'p6', seen: OLD }
  ], { online: [2], self: 5 });
  const r = await removeSeveral(s.client, people(0, 1, 2, 3, 4, 5, 6, 7), BEFORE);
  assert.deepEqual(s.removed, [[6]]);
  // 7 was gone already
  assert.deepEqual(r, { result: 'done', removed: people(7, 6), kept: people(0, 1, 2, 3, 4, 5), refused: [] });
  // Without the filter it does not matter when they were seen
  assert.deepEqual((await removeSeveral(s.client, people(1, 2, 4), null)).removed, people(1, 2));
  s.client.disconnect();
});

test('removing several: nothing is sent without a fresh list, and a missing answer is told', async () => {
  const entries = [{ id: 1, name: 'p1', seen: OLD }];
  for (const opts of [{ deny: true }, { mute: 1 }]) {
    const s = listServer(entries, opts);
    assert.equal((await removeSeveral(s.client, people(1), BEFORE, 60)).result, 'unread');
    s.client.disconnect();
    assert.deepEqual(s.removed, []);
  }
  const s = listServer(entries, { mute: 2 });
  assert.deepEqual(await removeSeveral(s.client, people(1), BEFORE, 60), { result: 'unconfirmed', removed: [], kept: [], refused: [] });
  s.client.disconnect();
});
