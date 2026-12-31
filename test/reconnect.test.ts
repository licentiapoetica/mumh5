import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, transformSync } from 'esbuild';
import { compileModule } from 'svelte/compiler';
import type { Session as SessionType } from '../src/lib/session.svelte.ts';
import type { SavedServer } from '../src/lib/settings.svelte.ts';

// Compile the real session and use the real protocol client. Replace browser services so
// failures and timers are deterministic, without a microphone, proxy or Mumble server.
const sessionPath = new URL('../src/lib/session.svelte.ts', import.meta.url).pathname;
const core = (name: string) => JSON.stringify(new URL(`../src/${name}.ts`, import.meta.url).pathname);
const stubs = `
  import { translate, translatePlural } from ${core('core/i18n')};
  import { en } from ${core('locales/en')};
  export { describeDenial as denialText } from ${core('core/client')};
  export const t = (key, params) => translate(undefined, en, key, params);
  export const tn = (key, n, params) => translatePlural(undefined, en, 'en', key, n, params);
  export const shownRoleName = (g, name) => name;
  export const control = { opens: 0, failure: false, fingerprint: 'first', hold: null, attached: null };
  export const native = { platformInfo: async () => ({ os: 'test', osVersion: '' }) };
  export class ElectronTransport {}
  export const relayTransport = () => null;
  export class MumpeerSession { attach() {} close() {} hello() {} receive() {} userChanged() {} userLeft() {} }
  export class MediaSession { channels = {}; attach() {} close() {} start() {} ticket() {} }
  export const isMediaTicket = () => false;
  export const desktop = null, ui = { pokes: [], prompt: null }, notifyPoke = () => {};
  export async function openTransport() {
    control.opens++;
    if (control.hold) await control.hold;
    if (control.failure) throw new Error('Server unavailable');
    return { secure: Promise.resolve({ fingerprint: control.fingerprint, authorized: false }),
      send() {}, close() {}, onData: null, onClose: null };
  }
  export const store = { displayName: u => u.name, settings: { saveChatHistory: false, chatHistoryHours: 24, lastChannel: true }, servers: [], pins: {}, pin(key, value) { this.pins[key] = value; }, setServerPassword(id, password) { const s = this.servers.find(x => x.id === id); if (s) s.password = password; }, tokensFor: () => [], addToken() {}, removeToken() {} };
  const service = { isText() { return false; }, channelRemoved() {}, closed() {}, entered() {}, receive() {}, userMoved() {}, voiceMoved() {}, userLeft() {} };
  export const share = service, textChannels = service, files = service, reactions = service;
  export const chatHistory = { entered() {}, record() {}, hide() {}, forget() {}, userChanged() {}, userLeft() {}, closed() {} };
  export const voice = { settings: { forceTcp: false }, attach(c) { control.attached = c; }, detach() { control.attached = null; } };
  export const sounds = { play() {} };
  export const connLog = { add() {}, hidden: false };
  export const ownAvatar = { loaded: Promise.resolve(), bytes: null };
  export const ownBanner = { ready: true, loaded: Promise.resolve(), color: '', image: null, mark: '' };
  export const renderIncoming = x => x, textToHtml = x => x, escapeHtml = x => x;
  export const formatBytes = x => String(x), fileKind = () => 'file';
  export const makeInlineImage = () => {}, originalImage = () => {}, videoPoster = () => {};
`;
const result = await build({
  stdin: { contents: `export * from ${JSON.stringify(sessionPath)}; export { control, store, ui } from 'test:stubs';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{
    name: 'session-test',
    setup(b) {
      b.onResolve({ filter: /^test:stubs$/ }, () => ({ path: 'stubs', namespace: 'stub' }));
      b.onResolve({ filter: /^\.\// }, args => args.importer === sessionPath ? { path: 'stubs', namespace: 'stub' } : undefined);
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stubs, resolveDir: process.cwd() }));
      b.onLoad({ filter: /session\.svelte\.ts$/ }, args => ({
        contents: compileModule(transformSync(readFileSync(args.path, 'utf8'), { loader: 'ts', target: 'esnext' }).code, { filename: args.path, generate: 'server' }).js.code
      }));
    }
  }]
});
const { Session, sessions, control, store, ui } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`) as {
  Session: new () => SessionType;
  sessions: { voiceId: string | null; activeId: string | null; open(s: SavedServer): void; connectOnStart(list: SavedServer[]): void; close(id: string): void; byServer(id: string): SessionType | undefined };
  control: { opens: number; failure: boolean; fingerprint: string; hold: Promise<void> | null; attached: unknown };
  store: { servers: SavedServer[]; pins: Record<string, string>; settings: { lastChannel: boolean } };
  ui: { prompt: import('../src/lib/ui.svelte.ts').PromptRequest | null };
};
const server = (autoReconnect?: boolean, id = 'test'): SavedServer => ({
  id, label: id, host: 'localhost', port: 64738, username: 'Tester', password: '', autoReconnect
});
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function setup(t: TestContext): SessionType {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  control.opens = 0;
  control.failure = false;
  control.fingerprint = 'first';
  control.hold = null;
  store.pins = {};
  store.servers = [];
  ui.prompt = null;
  store.settings.lastChannel = true;
  const s = new Session();
  t.after(() => { s.disconnect(); sessions.close('test'); sessions.close('other'); });
  return s;
}
function sync(s: SessionType) {
  s.client!.synced = true;
  s.client!.emit('synced');
}

test('auto reconnect is on unless turned off, also for servers saved without the choice', async t => {
  const s = setup(t);
  await s.connect(server(false));
  s.client!.emit('close', 'Connection lost');
  assert.equal(s.reconnectDelay, null);
  await s.connect(server(undefined));
  s.client!.emit('close', 'Connection lost');
  assert.equal(s.reconnectDelay, 5);
});

test('connection loss retries with bounded backoff, reset only by a lasting connection', async t => {
  const s = setup(t);
  await s.connect(server(true));
  sync(s);
  s.client!.emit('close', 'Connection lost');
  control.failure = true;
  for (const delay of [5, 10, 20, 30, 30]) {
    assert.equal(s.reconnectDelay, delay);
    const before = control.opens;
    t.mock.timers.tick(delay * 1000 - 1);
    assert.equal(control.opens, before);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(control.opens, before + 1);
  }
  control.failure = false;
  t.mock.timers.tick(30_000);
  await flush();
  sync(s);
  assert.equal(s.status, 'connected');
  assert.equal(s.reconnectDelay, null);
  // Dropped right after login (a kick on join): keep backing off
  s.client!.emit('close', 'Connection lost again');
  assert.equal(s.reconnectDelay, 30);
  t.mock.timers.tick(30_000);
  await flush();
  sync(s);
  // A healthy connection: the server keeps answering while the minute passes
  for (let i = 0; i < 12; i++) { (s.client as any).lastRx = Date.now(); t.mock.timers.tick(5000); }
  t.mock.timers.tick(1000);
  s.client!.emit('close', 'Connection lost after a while');
  assert.equal(s.reconnectDelay, 5);
});

test('saving an edited server keeps the connection; the next one uses the new values', async t => {
  const s = setup(t);
  await s.connect(server(true));
  sync(s);
  const edited = { ...server(true), label: 'Renamed', host: 'elsewhere' };
  store.servers = [edited];
  s.serverSaved(edited);
  assert.equal(s.status, 'connected');
  assert.equal(control.opens, 1);
  assert.deepEqual([s.server!.label, s.server!.host], ['Renamed', 'localhost']);
  s.client!.emit('close', 'Connection lost');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(control.opens, 2);
  assert.equal(s.server!.host, 'elsewhere');
  s.client!.emit('close', 'Connection lost');
  assert.ok(s.reconnectDelay !== null);
  s.serverSaved({ ...edited, autoReconnect: false });
  assert.equal(s.reconnectDelay, null, 'turning automatic reconnects off stops a waiting one');
});

test('a connection that stops answering is closed and retried', async t => {
  const s = setup(t);
  await s.connect(server(true));
  sync(s);
  assert.equal(s.reconnectDelay, null);
  for (let i = 0; i < 3; i++) t.mock.timers.tick(5000);
  assert.equal(s.status, 'connected');
  t.mock.timers.tick(5000);
  assert.equal(s.status, 'idle');
  assert.ok(s.reconnectDelay !== null);
  // Back on screen while the countdown runs: retry at once
  const before = control.opens;
  s.nudge();
  await flush();
  assert.equal(control.opens, before + 1);
});

test('the countdown goes down every second', async t => {
  const s = setup(t);
  await s.connect(server(true));
  s.client!.emit('close', 'Connection lost');
  assert.equal(s.reconnectDelay, 5);
  t.mock.timers.tick(1000);
  assert.equal(s.reconnectDelay, 4);
  t.mock.timers.tick(3000);
  assert.equal(s.reconnectDelay, 1);
});

test('a full server or a name still in use is retried, other rejections are not', async t => {
  const s = setup(t);
  for (const [type, retried] of [[6, true], [5, true], [4, false], [0, false]] as const) {
    await s.connect(server(true));
    s.client!.emit('reject', type, 'Refused');
    s.client!.emit('close', 'Refused');
    assert.equal(s.reconnectDelay != null, retried, `reject type ${type}`);
  }
  // A full server, then a retry that only times out: still retried
  await s.connect(server(true));
  s.client!.emit('reject', 6, 'Server is full');
  s.client!.emit('close', 'Server is full');
  t.mock.timers.tick(5000);
  await flush();
  t.mock.timers.tick(20_000);
  assert.equal(s.error, 'Login timed out');
  assert.equal(s.reconnectDelay, 10);
});

test('after a kick the notice stays and nothing retries until reconnecting by hand', async t => {
  const s = setup(t);
  await s.connect(server(true));
  sync(s);
  const client = s.client!;
  client.session = 7;
  client.emit('userRemove', { session: 7 } as never, null, 'spam', false);
  client.emit('close', 'Disconnected');
  assert.equal(s.reconnectDelay, null);
  const opens = control.opens;
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(control.opens, opens);
  assert.equal(s.disconnectInfo?.kind, 'kicked');
  // Reconnecting by hand starts over and clears the notice
  s.reconnect();
  await flush();
  sync(s);
  assert.equal(s.disconnectInfo, null);
});

test('an automatic reconnect keeps channel chats, drops direct chats and rejoins the channel', async t => {
  const s = setup(t);
  await s.connect(server(true));
  const before = s.client!;
  before.channels.set(0, { id: 0, name: 'Root' } as never);
  before.channels.set(4, { id: 4, name: 'Raid' } as never);
  before.session = 7;
  before.users.set(7, { session: 7, name: 'Tester', channelId: 4 } as never);
  sync(s);
  s.logs = { 'ch:4': [{ id: 1 } as never], 'dm:9': [{ id: 2 } as never] };
  s.unread = { 'dm:9': 1 };
  before.emit('close', 'Connection lost');
  t.mock.timers.tick(5000);
  await flush();
  const after = s.client!;
  assert.notEqual(after, before);
  const joins: number[] = [];
  after.joinChannel = (id: number) => { joins.push(id); };
  after.channels.set(0, { id: 0, name: 'Root' } as never);
  after.channels.set(4, { id: 4, name: 'Raid' } as never);
  after.session = 3;
  after.users.set(3, { session: 3, name: 'Tester', channelId: 0 } as never);
  sync(s);
  assert.deepEqual(joins, [4]);
  assert.equal(s.view, 'ch:4');
  assert.equal(s.logs['ch:4'][0].id, 1);
  assert.equal(s.logs['dm:9'], undefined);
  assert.equal(s.unread['dm:9'], undefined);
  // A manual connect starts over
  await s.connect(server(true));
  assert.deepEqual(s.logs, {});
});

test('connecting stays in the remembered channel, or goes to the root when that is turned off', async t => {
  const s = setup(t);
  // Where system lines (here the welcome text) are written
  let lines: string[] = [];
  (s as any).system = (key: string) => { lines.push(key); };
  // The server puts us in channel 4; returns the channels we asked to join
  const login = (rootOpen = true, userId: number | null = 5) => {
    const c = s.client!, joins: number[] = [];
    lines = [];
    c.joinChannel = (id: number) => { joins.push(id); };
    c.channels.set(0, { id: 0, name: 'Root', canEnter: rootOpen } as never);
    c.channels.set(4, { id: 4, name: 'Raid', canEnter: true } as never);
    c.session = 7;
    c.users.set(7, { session: 7, name: 'Tester', userId, channelId: 4 } as never);
    c.welcomeText = 'Welcome';
    sync(s);
    return joins;
  };
  await s.connect(server(true));
  assert.deepEqual(login(), []);
  assert.deepEqual(lines, ['ch:4']);

  store.settings.lastChannel = false;
  await s.connect(server(true));
  assert.deepEqual(login(), [0]);
  assert.deepEqual(lines, ['ch:0'], 'the welcome text is in the root chat');

  // A dropped connection comes back to the channel we were in
  s.client!.emit('close', 'Connection lost');
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(login(), []);

  // A first attempt that fails has no channel to come back to
  await s.connect(server(true));
  s.client!.emit('close', 'Connection lost');
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(login(), [0]);

  // Not into a root we may not enter
  await s.connect(server(true));
  assert.deepEqual(login(false), []);

  // A guest is where the server wants new arrivals
  await s.connect(server(true));
  assert.deepEqual(login(true, null), []);
  assert.deepEqual(lines, ['ch:4']);
});

test('voice waits for a server that reconnects by itself', async t => {
  setup(t);
  sessions.open(server(true));
  sessions.open(server(true, 'other'));
  await flush();
  const s = sessions.byServer('test')!;
  sync(s);
  sync(sessions.byServer('other')!);
  assert.equal(sessions.voiceId, 'test');
  s.client!.emit('close', 'Connection lost');
  assert.equal(sessions.voiceId, 'test');
  assert.equal(control.attached, null);
  t.mock.timers.tick(5000);
  await flush();
  sync(s);
  assert.equal(sessions.voiceId, 'test');
  assert.equal(control.attached, s.client);
  // Without a retry, voice moves on
  s.client!.emit('close', 'Connection lost');
  s.cancelReconnect();
  assert.equal(sessions.voiceId, 'other');
  assert.equal(control.attached, sessions.byServer('other')!.client);
});

test('initial connection failure and login timeout retry', async t => {
  const s = setup(t);
  control.failure = true;
  await s.connect(server(true));
  assert.equal(s.error, 'Server unavailable');
  assert.equal(s.reconnectDelay, 5);
  control.failure = false;
  t.mock.timers.tick(5000);
  await flush();
  t.mock.timers.tick(20_000);
  assert.equal(s.error, 'Login timed out');
  assert.equal(s.reconnectDelay, 10);
});

test('remote disconnect retries; kicks, bans and login rejections stop', async t => {
  const s = setup(t);
  await s.connect(server(true));
  s.client!.emit('close', 'Disconnected');
  assert.equal(s.reconnectDelay, 5);
  for (const ban of [false, true]) {
    await s.connect(server(true));
    const client = s.client!;
    client.session = 7;
    client.emit('userRemove', { session: 7 } as never, null, 'Moderation reason', ban);
    client.emit('close', 'Disconnected');
    assert.equal(s.disconnectInfo?.kind, ban ? 'banned' : 'kicked');
    assert.equal(s.reconnectDelay, null);
  }
  await s.connect(server(true));
  s.client!.emit('reject', 3, 'Wrong password');
  s.client!.emit('close', 'Wrong password');
  assert.equal(s.reconnectDelay, null);
});

test('manual disconnect, cancel and reconnect clear pending retries', async t => {
  const s = setup(t);
  for (const stop of [() => s.disconnect(), () => s.cancelReconnect()]) {
    await s.connect(server(true));
    s.client!.emit('close', 'Connection lost');
    stop();
    assert.equal(s.reconnectDelay, null);
    const before = control.opens;
    t.mock.timers.tick(60_000);
    assert.equal(control.opens, before);
  }
  await s.connect(server(true));
  s.client!.emit('close', 'Connection lost');
  s.reconnect();
  await flush();
  sync(s);
  const before = control.opens;
  t.mock.timers.tick(60_000);
  assert.equal(control.opens, before, 'no duplicate attempt after manual reconnect');
});

test('changed certificates pause retries until explicitly accepted', async t => {
  const s = setup(t);
  await s.connect(server(true));
  s.client!.emit('close', 'Connection lost');
  control.fingerprint = 'changed';
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(s.error, 'The server certificate changed.');
  assert.ok(s.certPrompt);
  assert.equal(s.reconnectDelay, null);
  s.acceptCertificate();
  await flush();
  assert.equal(s.certPrompt, null);
  assert.ok(s.client);
});

test('closing a server while a retry is in flight invalidates it', async t => {
  setup(t);
  sessions.open(server(true));
  await flush();
  const s = sessions.byServer('test')!;
  s.client!.emit('close', 'Connection lost');
  let release!: () => void;
  control.hold = new Promise<void>(resolve => { release = resolve; });
  t.mock.timers.tick(5000);
  sessions.close('test');
  release();
  await flush();
  assert.equal(s.status, 'idle');
  assert.equal(s.client, null);
  assert.equal(s.reconnectDelay, null);
  t.mock.timers.tick(60_000);
  assert.equal(control.opens, 2);
});

test('each server owns its retries and closing one preserves the other', async t => {
  setup(t);
  sessions.open(server(true));
  sessions.open(server(true, 'other'));
  await flush();
  sessions.byServer('test')!.client!.emit('close', 'Connection lost');
  const other = sessions.byServer('other')!;
  other.client!.emit('close', 'Connection lost');
  sessions.close('test');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(control.opens, 3);
  assert.ok(other.client);
});

test('connect at start opens only the servers marked for it and shows the first', async t => {
  setup(t);
  const marked = { ...server(false, 'other'), autoConnect: true };
  const second = { ...server(false, 'test'), autoConnect: true };
  sessions.connectOnStart([{ ...server(false, 'unmarked') }, marked, second]);
  await flush();
  assert.equal(control.opens, 2);
  assert.equal(sessions.byServer('unmarked'), undefined);
  assert.equal(sessions.byServer('other')?.status, 'connecting');
  assert.equal(sessions.byServer('test')?.status, 'connecting');
  assert.equal(sessions.activeId, 'other');
});

function refuse(s: SessionType, type = 4) {
  s.client!.emit('reject', type, 'Invalid server password');
  s.client!.emit('close', 'Invalid server password');
}
// As Prompt.svelte does: submitting also closes
function answer(password: string | null) {
  const p = ui.prompt!;
  if (password !== null) p.onsubmit(password);
  ui.prompt = null;
  p.oncancel?.();
}
const sentPassword = (s: SessionType) => s.server!.password;

test('a refused password is asked for, and saved only once the server accepted it', async t => {
  const s = setup(t);
  store.servers = [server(true)];
  await s.connect(store.servers[0]);
  refuse(s);
  assert.deepEqual(s.passwordNeeded, { account: false, wrong: false });
  s.askLoginPassword();
  assert.match(ui.prompt!.text!, /needs a password/);
  answer('wrong');
  await flush();
  assert.equal(control.opens, 2);
  assert.equal(sentPassword(s), 'wrong');
  refuse(s);
  assert.equal(store.servers[0].password, '');
  assert.deepEqual(s.passwordNeeded, { account: false, wrong: true });
  assert.equal(s.reconnectDelay, null);
  s.askLoginPassword();
  answer('right');
  await flush();
  // Dropped before the login: the retry sends the entered one again
  s.client!.emit('close', 'Connection lost');
  assert.equal(store.servers[0].password, '');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(sentPassword(s), 'right');
  sync(s);
  assert.equal(store.servers[0].password, 'right');
});

test('cancelling the password question causes no attempt and keeps the notice', async t => {
  const s = setup(t);
  store.servers = [server(true)];
  await s.connect(store.servers[0]);
  refuse(s, 3);
  s.askLoginPassword();
  assert.match(ui.prompt!.text!, /someone else's certificate/);
  answer(null);
  assert.equal(s.passwordNeeded, null);
  assert.equal(s.disconnectInfo?.kind, 'rejected');
  t.mock.timers.tick(120_000);
  await flush();
  assert.equal(control.opens, 1);
});

test('a password goes to the server that asked, and only while it still asks', async t => {
  setup(t);
  store.servers = [server(true), server(true, 'other')];
  for (const s of store.servers) sessions.open(s);
  await flush();
  const s = sessions.byServer('test')!, other = sessions.byServer('other')!;
  refuse(s);
  refuse(other);
  // Showing a server that waits for a password does not try the refused one again
  sessions.open(store.servers[0]);
  assert.equal(control.opens, 2);
  s.askLoginPassword();
  assert.equal(ui.prompt!.title, 'Password for test');
  sessions.open(store.servers[1]);
  answer('for test');
  await flush();
  assert.equal(sentPassword(s), 'for test');
  assert.equal(control.opens, 3);
  sync(s);
  assert.deepEqual(store.servers.map(x => x.password), ['for test', '']);
  assert.ok(other.passwordNeeded, 'the other one still waits for its own');
  // Closing the server takes its question away; a late answer does nothing
  other.askLoginPassword();
  const late = ui.prompt!;
  sessions.close('other');
  assert.equal(ui.prompt, null);
  late.onsubmit('too late');
  await flush();
  assert.equal(control.opens, 3);
});

test('editing the entry forgets a password that was entered for the old one', async t => {
  const s = setup(t);
  store.servers = [server(true)];
  await s.connect(store.servers[0]);
  refuse(s);
  s.askLoginPassword();
  answer('entered');
  await flush();
  const edited = { ...server(true), host: 'elsewhere', password: 'edited' };
  store.servers = [edited];
  s.serverSaved(edited);
  s.client!.emit('close', 'Connection lost');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(sentPassword(s), 'edited');
  sync(s);
  assert.equal(store.servers[0].password, 'edited');
});

// Bulk moves use the same connection lifecycle: requests are not confirmations.
async function moveSession(t: TestContext) {
  const s = setup(t);
  await s.connect(server());
  const client = s.client!;
  client.channels.set(0, { id: 0, name: 'Root', description: '' } as never);
  client.channels.set(4, { id: 4, name: 'Games', description: '' } as never);
  client.session = 7;
  for (const id of [7, 8, 9]) client.users.set(id, { session: id, name: `Person ${id}`, channelId: 0 } as never);
  const sent: number[] = [];
  client.setUserState = id => { sent.push(id); };
  s.selectChannelUsers(0);
  s.selectedUsers = [8, 9];
  return { s, client, sent };
}

test('bulk move waits for server updates, retains refusals and permits retry', async t => {
  const { s, client, sent } = await moveSession(t);
  s.moveUsers([8, 9], 4);
  assert.deepEqual(sent, [8, 9]);
  assert.deepEqual(s.selectedUsers, [8, 9]);
  assert.equal(s.movingUsers, true);
  s.clearUserSelection();
  s.toggleUser(7);
  s.moveUsers([8], 0);
  assert.deepEqual(s.selectedUsers, [8, 9], 'in-flight selection is stable');
  const moved = client.users.get(8)!;
  moved.channelId = 4;
  client.emit('user', moved, ['channelId'], 7, false);
  assert.deepEqual(s.selectedUsers, [9]);
  client.emit('permissionDenied', { type: 1, permission: 32, channelId: 0, session: 9, reason: '', name: '' });
  assert.equal(s.movingUsers, false);
  assert.deepEqual(s.userMove!.people.map(p => p.status), ['moved', 'failed']);
  assert.deepEqual(s.selectedUsers, [9]);
  s.moveUsers([9], 4);
  assert.deepEqual(sent, [8, 9, 9]);
  client.users.get(9)!.channelId = 4;
  client.emit('user', client.users.get(9)!, ['channelId'], 7, false);
  assert.equal(s.movingUsers, false);
  assert.deepEqual(s.selectedUsers, []);
  assert.equal(s.selectingUsers, false);
  assert.equal(s.userMove, null, 'a move without failures leaves no result behind');
  t.mock.timers.tick(15_000);
  assert.equal(s.userMove, null, 'the previous timer cannot bring a result back');
});

test('bulk move timeouts retain selection and unrelated denials are not attributed', async t => {
  const { s, client } = await moveSession(t);
  s.moveUsers([8, 9], 4);
  client.emit('permissionDenied', { type: 1, permission: 32, channelId: 0, session: 7, reason: '', name: '' });
  assert.ok(s.userMove!.people.every(p => p.status === 'pending'));
  t.mock.timers.tick(15_000);
  assert.equal(s.movingUsers, false);
  assert.deepEqual(s.selectedUsers, [8, 9]);
  assert.ok(s.userMove!.people.every(p => p.status === 'failed' && p.reason.includes('No confirmation')));
});

test('bulk moves handle removed users, removed destinations and connection loss', async t => {
  const { s, client } = await moveSession(t);
  s.moveUsers([8, 9], 4);
  const departed = client.users.get(8)!;
  client.users.delete(8);
  client.emit('userRemove', departed, null, '', false);
  assert.deepEqual(s.selectedUsers, [9]);
  assert.equal(s.userMove!.people[0].status, 'failed');
  client.channels.delete(4);
  client.emit('channelRemove', 4);
  assert.equal(s.movingUsers, false);
  assert.match(s.userMove!.people[1].reason, /removed/);
  client.channels.set(4, { id: 4, name: 'Games' } as never);
  s.moveUsers([9], 4);
  client.emit('close', 'Connection lost');
  assert.equal(s.userMove, null);
  assert.deepEqual(s.selectedUsers, []);
  assert.equal(s.selectingUsers, false);
  t.mock.timers.tick(15_000);
  assert.equal(s.userMove, null);
});

test('bulk move password prompts wait for a decision and cancel only your own join', async t => {
  const { s, client } = await moveSession(t);
  client.channels.get(4)!.canEnter = false;
  s.selectedUsers = [7, 8];
  s.moveUsers([7, 8], 4);
  assert.equal(s.userMove!.people[0].status, 'password');
  const prompt = ui.prompt!;
  assert.ok(prompt);
  t.mock.timers.tick(15_001);
  assert.equal(s.userMove!.people[0].status, 'password', 'waiting for input is not a timeout');
  assert.equal(s.userMove!.people[1].status, 'failed');
  prompt.oncancel!();
  assert.equal(s.movingUsers, false);
  assert.deepEqual(s.selectedUsers, [7, 8]);
  assert.match(s.userMove!.people[0].reason, /cancelled/);
});

test('bulk move password submission resumes confirmation tracking', async t => {
  const { s, client } = await moveSession(t);
  client.channels.get(4)!.canEnter = false;
  s.selectedUsers = [7];
  s.moveUsers([7], 4);
  const prompt = ui.prompt!;
  prompt.onsubmit('secret');
  prompt.oncancel!(); // The app closes a submitted prompt through the same callback.
  assert.equal(s.userMove!.people[0].status, 'pending');
  client.users.get(7)!.channelId = 4;
  client.emit('user', client.users.get(7)!, ['channelId'], 7, false);
  assert.equal(s.movingUsers, false);
  assert.equal(s.userMove, null, 'confirmed, so the result is gone');
  assert.deepEqual(s.selectedUsers, []);
});

test('modifier selection, explicit selection and channel selection share one mode', async t => {
  const s = setup(t);
  assert.equal(s.selectingUsers, false);
  s.toggleUser(8); // Used by the modifier-click shortcut and person menu.
  assert.equal(s.selectingUsers, true);
  assert.deepEqual(s.selectedUsers, [8]);
  s.beginUserSelection(); // Used by every entry point, as toggleUser and the channel menu show.
  assert.deepEqual(s.selectedUsers, [8], 'entering the same mode preserves the existing selection');
  s.toggleUser(9); // Subsequent plain row clicks use the same toggle.
  assert.deepEqual(s.selectedUsers, [8, 9]);
  s.toggleUser(8);
  s.toggleUser(9);
  assert.equal(s.selectingUsers, true, 'deselecting the last person stays in selection mode');
  assert.deepEqual(s.selectedUsers, []);
  s.clearUserSelection();
  assert.equal(s.selectingUsers, false, 'Cancel and Escape leave the shared mode');
  s.beginUserSelection();
  s.toggleUser(8);
  assert.deepEqual(s.selectedUsers, [8]);
  s.clearUserSelection();
  assert.deepEqual(s.selectedUsers, []);
});
