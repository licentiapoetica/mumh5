import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, transformSync } from 'esbuild';
import { compileModule } from 'svelte/compiler';
import type { RelayTransport } from '../src/core/transport.ts';
import { decodePair, encodePair, MUMCORD_PEER, PAIR_SIGNAL } from '../src/core/mumpeer-signal.ts';
import type { MumpeerSession as MumpeerType } from '../src/lib/mumpeer.svelte.ts';
import type { Session } from '../src/lib/session.svelte.ts';

// The real discovery and pair logic; settings, users and the link to the relay are made here.
const result = await build({
  stdin: { contents: `export * from './src/lib/mumpeer.svelte.ts'; export { store } from './src/lib/settings.svelte.ts';`, resolveDir: new URL('..', import.meta.url).pathname },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{
    name: 'mumpeer-test',
    setup(b) {
      b.onResolve({ filter: /(settings|i18n)\.svelte\.ts$/ }, () => ({ path: 'stubs', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `
        export const t = key => key;
        export const store = { settings: {}, mumpeerPins: {}, setMumpeerPin(key, pin) { if (pin) this.mumpeerPins[key] = pin; else delete this.mumpeerPins[key]; } };
      ` }));
      b.onLoad({ filter: /mumpeer\.svelte\.ts$/ }, args => ({
        contents: compileModule(transformSync(readFileSync(args.path, 'utf8'), { loader: 'ts', target: 'esnext' }).code, { filename: args.path, generate: 'server' }).js.code,
        resolveDir: new URL('../src/lib', import.meta.url).pathname
      }));
    }
  }]
});
const { MumpeerSession, store } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`) as {
  MumpeerSession: new (s: Session) => MumpeerType;
  store: { settings: { screenShareRoute: string; fileLink: string }; mumpeerPins: Record<string, string> };
};

const SELF = 1, PEER = 2, TRUSTED = 10, OTHER = 11, THIRD = 12;
const hash = (id: number) => id.toString(16).padStart(40, '0');
const relayKey = (id: number) => id.toString(16).padStart(64, '0');
const pinOf = (id: number, fp = id) => `${hash(id)}:${relayKey(fp)}`;
const KEY = JSON.stringify(['mumble.test', 64738, hash(SELF)]);
const MULTIPLE = 'Multiple relay bots announced';
const packet = (msg: object) => new TextEncoder().encode(JSON.stringify({ v: 1, ...msg }));

function setup(t: TestContext, pinned?: string) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  store.settings = { screenShareRoute: 'automatic', fileLink: 'off' };
  store.mumpeerPins = pinned ? { [KEY]: pinned } : {};
  const users = new Map<number, object>();
  const join = (id: number) => users.set(id, { session: id, name: `user ${id}`, hash: hash(id), userId: id, channelId: 0 });
  for (const id of [SELF, PEER]) join(id);
  const sent: { to: number[]; id: string; data: Uint8Array }[] = [];
  const opened: string[] = [];
  const session = {
    server: { host: 'mumble.test', port: 64738 },
    client: {
      session: SELF, synced: true, serverVersionNum: 0x010500, users,
      get self() { return users.get(SELF); },
      sendPluginData(to: number[], id: string, data: Uint8Array) { sent.push({ to, id, data }); }
    }
  } as unknown as Session;
  const transport = {
    onRelayClose: () => () => {}, relayClose() {}, relayCloseLane() {},
    relayOpen: async (rid: string) => { opened.push(rid); },
    relayTurn: async () => ({ urls: 'turn:lane', username: 'u', credential: 'c' })
  } as unknown as RelayTransport;
  const m = new MumpeerSession(session);
  const connect = () => { m.attach(transport); m.hello(); };
  t.after(() => m.close());
  connect();
  let seq = 0;
  return {
    m, sent, opened, connect,
    announce(id: number, { fp = id, state = 'up', host = 'mumble.test' } = {}) {
      if (!users.has(id)) { join(id); m.hello(id); }
      m.receive(id, MUMCORD_PEER, packet({ t: 'relay', host, tcp: 443, fp: relayKey(fp), state, seq: ++seq }));
    },
    leave(id: number) { users.delete(id); m.userLeft(id); },
    pin: () => store.mumpeerPins[KEY]
  };
}

for (const order of [[TRUSTED, OTHER], [OTHER, TRUSTED]]) {
  test(`the pinned bot is used beside another one, ${order[0] === TRUSTED ? 'first' : 'last'} to announce`, t => {
    const { m, announce, leave, pin } = setup(t, pinOf(TRUSTED));
    for (const id of order) announce(id);
    const usable = () => {
      assert.equal(m.status, 'Available · mumble.test');
      assert.equal(m.capability(PEER), pinOf(TRUSTED));
      assert.equal(m.changed, false);
      assert.equal(m.canTrust, false);
      assert.equal(pin(), pinOf(TRUSTED));
    };
    usable();
    announce(OTHER); // again, with a newer number
    announce(THIRD);
    usable();
    leave(OTHER);
    usable();
    // The trusted relay's own state still counts, and nobody steps in for it
    announce(TRUSTED, { state: 'down' });
    assert.equal(m.status, 'Relay unavailable');
    assert.equal(m.capability(PEER), '');
  });
}

test('first contact trusts the first announcer, and a second one does not change that', t => {
  const { m, announce, pin } = setup(t);
  announce(TRUSTED);
  assert.equal(pin(), pinOf(TRUSTED));
  announce(OTHER);
  assert.equal(pin(), pinOf(TRUSTED));
  assert.equal(m.capability(PEER), pinOf(TRUSTED));
});

test('without a pin two announcers give no relay and set no pin', t => {
  const { m, announce, pin } = setup(t);
  // On another host, so under Automatic neither counts as the first contact
  announce(TRUSTED, { host: 'relay.test' });
  announce(OTHER, { host: 'relay.test' });
  assert.equal(pin(), undefined);
  store.settings.screenShareRoute = 'fallback';
  m.policyChanged();
  assert.equal(m.status, MULTIPLE);
  assert.equal(m.canTrust, false);
  m.trust();
  assert.equal(m.capability(PEER), '');
  assert.equal(pin(), undefined);
});

test('a pin that no announcer matches is kept and no relay is used', t => {
  const { m, announce, leave, pin } = setup(t, pinOf(TRUSTED));
  // The same bot with another relay certificate is no match either
  announce(TRUSTED, { fp: 99 });
  assert.equal(m.status, 'The relay identity changed');
  assert.equal(m.canTrust, true);
  announce(OTHER);
  assert.equal(m.status, MULTIPLE);
  assert.equal(m.canTrust, false);
  m.trust();
  m.policyChanged();
  assert.equal(m.capability(PEER), '');
  assert.equal(pin(), pinOf(TRUSTED));
  // One left that does not match: only an explicit trust replaces the pin
  leave(TRUSTED);
  assert.equal(m.status, 'The relay identity changed');
  assert.equal(pin(), pinOf(TRUSTED));
  m.trust();
  assert.equal(pin(), pinOf(OTHER));
  assert.equal(m.capability(PEER), pinOf(OTHER));
});

test('only announcements usable for the current route count', t => {
  const { m, announce } = setup(t, pinOf(TRUSTED));
  announce(TRUSTED, { host: 'relay.test' });
  announce(OTHER);
  assert.equal(m.status, 'The relay identity changed');
  assert.equal(m.capability(PEER), '');
  store.settings.screenShareRoute = 'fallback';
  assert.equal(m.status, 'Available · relay.test');
  assert.equal(m.capability(PEER), pinOf(TRUSTED));
});

test('after forgetting the pin only an explicit trust sets one in this connection', t => {
  const { m, announce, leave, connect, pin } = setup(t, pinOf(TRUSTED));
  announce(TRUSTED);
  announce(OTHER);
  m.forget();
  assert.equal(m.status, MULTIPLE);
  announce(TRUSTED);
  leave(OTHER);
  announce(TRUSTED);
  m.policyChanged();
  assert.equal(pin(), undefined);
  assert.equal(m.status, 'Relay trust required');
  m.trust();
  assert.equal(pin(), pinOf(TRUSTED));
  assert.equal(m.capability(PEER), pinOf(TRUSTED));
  // A new connection is a first contact again
  m.forget();
  connect();
  announce(TRUSTED);
  assert.equal(pin(), pinOf(TRUSTED));
});

test('a pair through the trusted bot outlives another announcer coming and going', async t => {
  const { m, sent, opened, announce, leave } = setup(t, pinOf(TRUSTED));
  const share = 'a'.repeat(16), failed: string[] = [];
  const passBy = (id: number) => { announce(id); leave(id); };
  announce(TRUSTED);
  const lease = m.acquire(PEER, share, SELF, reason => failed.push(reason));
  passBy(20);
  m.receive(PEER, PAIR_SIGNAL, encodePair({ t: 'need', share }));
  passBy(21);
  const prepare = decodePair(sent.filter(p => p.id === PAIR_SIGNAL).at(-1)!.data);
  assert.ok(prepare?.t === 'prepare');
  m.receive(PEER, PAIR_SIGNAL, encodePair({ t: 'ack', share, rid: prepare.rid }));
  passBy(22);
  assert.deepEqual(sent.filter(p => p.id === MUMCORD_PEER).map(p => p.to), [[TRUSTED]], 'only the trusted bot is asked');
  const token = packet({ t: 'token', rid: prepare.rid, a: SELF, b: PEER, tok: 'x'.repeat(43), ttl: 30 });
  announce(OTHER);
  m.receive(OTHER, MUMCORD_PEER, token);
  assert.deepEqual(opened, [], 'a token from the other bot is ignored');
  m.receive(TRUSTED, MUMCORD_PEER, token);
  assert.deepEqual(opened, [prepare.rid]);
  passBy(23);
  assert.equal((await lease.config).iceTransportPolicy, 'relay');
  leave(OTHER);
  assert.deepEqual(failed, []);
  lease.close();
});

test('a pending pair still ends when the trusted bot leaves', async t => {
  const { m, announce, leave } = setup(t, pinOf(TRUSTED));
  const failed: string[] = [];
  announce(TRUSTED);
  announce(OTHER);
  const lease = m.acquire(PEER, 'a'.repeat(16), SELF, reason => failed.push(reason));
  leave(TRUSTED);
  await assert.rejects(lease.config);
  assert.deepEqual(failed, ['The mumpeer announcement changed.']);
});
