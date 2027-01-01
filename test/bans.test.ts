import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banEnd, banFromDraft, banFromWire, banToWire, changeBans, draftOf, formatAddress, parseAddress, readBans, sameBan, splitDuration, type Ban, type BanDraft } from '../src/core/bans.ts';
import { PERM } from '../src/core/client.ts';
import { Emitter } from '../src/core/emitter.ts';

const hex = (b: Uint8Array | undefined) => Buffer.from(b ?? []).toString('hex');
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const V4 = '00000000000000000000ffff';
const HASH = '7b8cfea2b0cdd8b6dd1843d7cfa2d31b1276542e';
const ban = (over: Partial<Ban> = {}): Ban => ({
  address: bytes(`${V4}cb007107`), mask: 128, name: 'eve', hash: HASH, reason: 'spam', start: '2026-12-31T10:00:00Z', duration: 3600, ...over
});
const made = (d: Partial<BanDraft>, old: Ban | null = null) => {
  const r = banFromDraft({ ...draftOf(old), ...d }, old);
  assert.ok('ban' in r, JSON.stringify(r));
  return r.ban;
};
const problems = (d: Partial<BanDraft>, old: Ban | null = null) => {
  const r = banFromDraft({ ...draftOf(old), ...d }, old);
  return 'problems' in r ? Object.keys(r.problems) : [];
};

test('addresses: into the 16 bytes Murmur uses and back', () => {
  for (const [text, want] of [
    ['203.0.113.7', `${V4}cb007107`], ['255.255.255.255', `${V4}ffffffff`],
    ['2001:db8::1', '20010db8000000000000000000000001'], ['::1', '00000000000000000000000000000001'],
    ['fe80::', 'fe800000000000000000000000000000'], ['1:2:3:4:5:6:7:8', '00010002000300040005000600070008'],
    ['1::3:4:5:6:7:8', '00010000000300040005000600070008'], ['2001:db8:0:1:1:1:1:1', '20010db8000000010001000100010001'],
    ['1:0:0:2::3', '00010000000000020000000000000003'], ['10:0:0:1:0:0:0:1', '00100000000000010000000000000001']
  ]) assert.equal(hex(parseAddress(text)?.bytes), want, text);
  assert.equal(hex(parseAddress('2001:DB8:0:0::1')?.bytes), '20010db8000000000000000000000001');
  assert.equal(hex(parseAddress('64:ff9b::192.0.2.1')?.bytes), '0064ff9b0000000000000000c0000201');
  for (const [text, shown] of [
    ['203.0.113.7', '203.0.113.7'], ['2001:db8:0:0:0:0:0:1', '2001:db8::1'], ['::1', '::1'], ['fe80::', 'fe80::'],
    ['1:0:3:4:5:6:7:8', '1:0:3:4:5:6:7:8'], ['1:0:0:2:0:0:0:3', '1:0:0:2::3'], ['10:0:0:1:0:0:0:1', '10:0:0:1::1'], ['1:2:3:4:5:6:0:0', '1:2:3:4:5:6::']
  ]) assert.equal(formatAddress(parseAddress(text)!.bytes, 128)?.address, shown, text);
});

test('addresses: what is not one', () => {
  for (const text of ['', ' ', '1.2.3', '1.2.3.4.5', '256.1.1.1', '01.2.3.4', '1.2.3.4/24', '1.2.3.x', 'example.org', ':', ':::', '1::2::3', '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9', '1:2:3:4::5:6:7:8', '12345::', 'g::1', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', 'fe80::1%eth0', '::1.2.3', '1.2.3.4::', '[::1]']) {
    assert.equal(parseAddress(text), null, text);
  }
});

test('masks: an IPv4 prefix counts from bit 96', () => {
  assert.equal(made({ address: '203.0.113.7' }).mask, 128, 'empty is the whole address');
  assert.equal(made({ address: '203.0.113.0', mask: '24' }).mask, 120);
  assert.equal(made({ address: '2001:db8::', mask: '64' }).mask, 64);
  assert.equal(made({ address: '2001:db8::' }).mask, 128);
  assert.deepEqual(formatAddress(bytes(`${V4}cb007100`), 120), { address: '203.0.113.0', prefix: 24, v4: true });
  // Reaches beyond the IPv4 part, so it cannot be shown as one
  assert.deepEqual(formatAddress(bytes(`${V4}cb007100`), 32), { address: '::ffff:203.0.113.0', prefix: 32, v4: false });
  for (const mask of ['0', '33', '-1', '1.5', 'x', '1e1']) assert.deepEqual(problems({ address: '203.0.113.7', mask }), ['mask'], mask);
  for (const mask of ['0', '7', '129']) assert.deepEqual(problems({ address: '2001:db8::', mask }), ['mask'], mask);
  for (const address of ['::', '0.0.0.0', 'nope']) assert.deepEqual(problems({ address }), ['address'], address);
});

test('a certificate alone goes with an address nobody has', () => {
  const b = made({ hash: ` ${HASH.toUpperCase().replace(/(..)(?=.)/g, '$1:')} ` });
  assert.deepEqual([hex(b.address), b.mask, b.hash, b.start], [`${V4}00000000`, 128, HASH, null]);
  assert.equal(formatAddress(b.address, b.mask), null);
  for (const hash of ['abc', `${HASH}0`, HASH.replace('7', 'g')]) assert.deepEqual(problems({ hash }), ['hash'], hash);
  assert.deepEqual(problems({}), ['empty']);
});

test('durations', () => {
  assert.equal(made({ hash: HASH }).duration, 0);
  assert.equal(made({ hash: HASH, unit: 'day', amount: '7' }).duration, 604800);
  for (const amount of ['', '0', '-1', '1.5', '49711', '99999999999']) assert.deepEqual(problems({ hash: HASH, unit: 'day', amount }), ['amount'], amount);
  assert.deepEqual(splitDuration(7200), { amount: 2, unit: 'hour' });
  assert.deepEqual(splitDuration(90061), { amount: 90061, unit: 'second' });
  assert.equal(banEnd(ban()), Date.parse('2026-12-31T11:00:00Z'));
  assert.equal(banEnd(ban({ duration: 0 })), null);
  assert.equal(banEnd(ban({ start: '' })), null);
});

test('editing keeps what was not touched, also what could not be typed in', () => {
  // A mask, a hash and a start the form would refuse, and spaces and lines it would trim
  const odd = ban({ address: bytes(`${V4}cb007107`), mask: 96, hash: 'ZZ', reason: ' two\nlines ', name: ' a ', start: '', duration: 90061 });
  assert.deepEqual(made({}, odd), odd);
  assert.deepEqual(made({ reason: 'new' }, odd), { ...odd, reason: 'new' });
  assert.deepEqual(made({ unit: 'permanent' }, ban()), ban({ duration: 0 }));
  assert.deepEqual(made({ address: '' }, ban()), ban({ address: bytes(`${V4}00000000`) }));
  assert.deepEqual(made({ hash: '' }, ban()), ban({ hash: '' }));
  assert.deepEqual(made({ mask: '24' }, ban()), ban({ mask: 120 }));
});

test('the wire form keeps every field, and a new ban has no start', () => {
  assert.deepEqual(banFromWire(banToWire(ban())), ban());
  assert.deepEqual(banFromWire(banToWire(ban({ start: '' }))), ban({ start: '' }));
  assert.equal('start' in banToWire(ban({ start: null })), false);
  assert.ok(sameBan(ban({ start: null }), ban()));
  assert.ok(!sameBan(ban({ start: '' }), ban()));
  assert.ok(!sameBan(ban({ mask: 120 }), ban()));
});

// A server that answers at once, with switches for what goes wrong
class Server extends Emitter<any> {
  list: Ban[];
  writes: Ban[][] = [];
  answers: ('ok' | 'silent' | 'denied')[] = [];
  onWrite: 'ok' | 'denied' | 'drop' = 'ok';
  constructor(list: Ban[]) { super(); this.list = list; }
  async flushed() {}
  queryBans() {
    const how = this.answers.shift() ?? 'ok';
    const list = [...this.list];
    if (how === 'ok') queueMicrotask(() => this.emit('banList', list));
    if (how === 'denied') queueMicrotask(() => this.emit('permissionDenied', { permission: PERM.Ban }));
  }
  saveBans(bans: Ban[]) {
    this.writes.push(bans);
    if (this.onWrite === 'denied') this.emit('permissionDenied', { permission: PERM.Ban });
    if (this.onWrite === 'ok') this.list = bans.map(b => ({ ...b, start: b.start ?? '2026-12-31T12:00:00Z' }));
  }
}
// Without an end, since the server may drop bans that have ended
const a = ban({ name: 'a', duration: 0 }), b = ban({ name: 'b', start: '', duration: 0 }), c = ban({ name: 'c', mask: 100, duration: 0 });
const change = (s: Server, what: Parameters<typeof changeBans>[1]) => changeBans(s as never, what, 30);

test('a change goes onto the list as it is now', async () => {
  const s = new Server([a, b]);
  s.list = [a, b, c];   // someone else's new ban
  assert.equal((await change(s, { remove: a })).result, 'done');
  assert.deepEqual(s.list, [b, c]);
  assert.equal((await change(s, { remove: b, add: { ...b, reason: 'x' } })).result, 'done');
  assert.deepEqual(s.list, [{ ...b, reason: 'x' }, c]);
  const r = await change(s, { add: { ...a, start: null } });
  assert.equal(r.result, 'done');
  assert.deepEqual(r.bans, s.list);
  // Of two equal entries only one goes
  s.list = [a, a];
  assert.equal((await change(s, { remove: a })).result, 'done');
  assert.deepEqual(s.list, [a]);
});

test('nothing is written without a list, or for an entry that is gone', async () => {
  for (const answer of ['silent', 'denied'] as const) {
    const s = new Server([a, b]);
    s.answers = [answer];
    assert.deepEqual(await change(s, { remove: a }), { result: 'unread', bans: null });
    assert.equal(s.writes.length, 0);
  }
  const s = new Server([b]);
  assert.deepEqual(await change(s, { remove: a, add: c }), { result: 'gone', bans: [b] });
  assert.equal(s.writes.length, 0);
  const closing = new Server([a]);
  closing.answers = ['silent'];
  const read = readBans(closing as never, 5000);
  closing.emit('close', 'gone');
  assert.equal(await read, null);
});

test('a refused, dropped or unconfirmed change says so', async () => {
  for (const how of ['denied', 'drop'] as const) {
    const s = new Server([a]);
    s.onWrite = how;
    for (const what of [{ remove: a }, { add: c }, { add: a }, { remove: a, add: c }]) {
      assert.deepEqual(await change(s, what), { result: 'refused', bans: [a] }, how);
    }
  }
  const s = new Server([a]);
  s.answers = ['ok', 'silent'];
  assert.deepEqual(await change(s, { remove: a }), { result: 'unconfirmed', bans: null });
});

test('two changes at once do not undo each other', async () => {
  const s = new Server([a, b, c]);
  const results = await Promise.all([change(s, { remove: a }), change(s, { remove: c })]);
  assert.deepEqual(results.map(r => r.result), ['done', 'done']);
  assert.deepEqual(s.list, [b]);
});
