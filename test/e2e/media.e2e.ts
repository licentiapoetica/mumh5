// The media player of a channel: two built Electron apps, a real Mumble server and a real
// mumble-media-application-gateway, which this script starts from a checkout next to this one.
//   npm run build && MUMBLE_TEST_HOST=... MUMBLE_SUPERUSER_PASSWORD=... MUMBLE_ICE=... MUMBLE_ICE_SECRET=... \
//   MEDIA_SERVER_DIR=../mumble-media-application-gateway [MUMPEER_API=... MUMPEER_API_SECRET=...] npm run test:e2e:media
// ADDON=path/to/file.mumh5-addon.js ADDON_LINK=https://...: also a title of a real add-on, which may need the internet.
// E2E_WEB=1: the second person uses the browser build through the gateway (needs npm run build:web).
import './english.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type Page } from 'playwright-core';
import electronPath from 'electron';
import { openTls } from '../../electron/tls-transport.ts';
import { generateIdentity } from '../../electron/identity.ts';
import { MumbleClient } from '../../src/core/client.ts';
import { createCodec } from '../../src/core/proto.ts';
import type { Transport } from '../../src/core/transport.ts';
import { startGateway, type Gateway } from './gateway.ts';

const { MUMBLE_TEST_HOST, MUMBLE_SUPERUSER_PASSWORD, MUMBLE_ICE, MUMBLE_ICE_SECRET, MEDIA_SERVER_DIR, MUMPEER_API, MUMPEER_API_SECRET } = process.env;
if (!MUMBLE_TEST_HOST || !MUMBLE_SUPERUSER_PASSWORD || !MUMBLE_ICE || !MUMBLE_ICE_SECRET || !MEDIA_SERVER_DIR) {
  console.log('Set MUMBLE_TEST_HOST, MUMBLE_SUPERUSER_PASSWORD, MUMBLE_ICE, MUMBLE_ICE_SECRET and MEDIA_SERVER_DIR to run the media player E2E test.');
  process.exit(0);
}
const [host, port] = MUMBLE_TEST_HOST.split(':');
const root = path.resolve(import.meta.dirname, '../..');
const { ELECTRON_RUN_AS_NODE, WAYLAND_DISPLAY, ...env } = process.env;
const dir = mkdtempSync(path.join(tmpdir(), 'mumh5-media-e2e-'));
const tag = Date.now() % 1e6;
// Another host than Mumble's, for "Mumpeer only": MEDIA_HOST=127.0.0.2
const MEDIA_HOST = process.env.MEDIA_HOST ?? '127.0.0.1';
const LISTEN = 19470 + Math.floor(Math.random() * 1000);
const channelName = `Music ${tag}`;

async function until<T>(fn: () => T | Promise<T>, what: string, ms = 15000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}`);
    await delay(100);
  }
}

async function headless(username: string, password = ''): Promise<MumbleClient> {
  const id = generateIdentity(username);
  const client = new MumbleClient(createCodec());
  const t: Transport = { onData: null, onClose: null, send: b => conn.send(b), close: () => conn.close() };
  const conn = openTls(host, Number(port), id.certPem, id.keyPem, { onSecure: () => {}, onData: c => t.onData?.(c), onClose: r => t.onClose?.(r) });
  client.connect(t, { username, password, os: 'test' });
  await until(() => client.synced, `${username} to log in`);
  return client;
}

// The film the players show, from a web server of our own
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=90', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=90:sample_rate=48000',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-metadata', 'title=Test film', path.join(dir, 'film.mp4')]);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=30:sample_rate=48000', '-metadata', 'title=Short song', '-metadata', 'artist=The Testers', path.join(dir, 'song.mp3')]);
const stations = new Set<http.ServerResponse>();
const files = http.createServer((req, res) => {
  if (req.url === '/station') {
    // Someone's own player asks for the sound; the media server only looks who that is
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'icy-name': 'Test station' });
    const sound = readFileSync(path.join(dir, 'song.mp3'));
    let at = 0;
    const timer = setInterval(() => { res.write(sound.subarray(at, at + 4000)); at = at + 4000 < sound.length ? at + 4000 : 0; }, 200);
    stations.add(res);
    res.on('close', () => { clearInterval(timer); stations.delete(res); });
    return;
  }
  const file = path.join(dir, path.basename(req.url ?? ''));
  const size = (() => { try { return statSync(file).size; } catch { return 0; } })();
  if (!size) { res.writeHead(404).end(); return; }
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : size - 1;
  res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}).listen(0, '127.0.0.1');
await until(() => files.listening, 'the web server');
const film = `http://127.0.0.1:${(files.address() as AddressInfo).port}/film.mp4`;

let service: ChildProcess | null = null;
async function startService(files = 'on') {
  service = spawn(process.execPath, ['src/main.ts'], {
    cwd: path.resolve(MEDIA_SERVER_DIR!), stdio: ['ignore', process.env.VERBOSE ? 'inherit' : 'ignore', 'inherit'],
    env: {
      PATH: process.env.PATH, MEDIA_LOG: process.env.VERBOSE ? 'debug' : 'error', MEDIA_LISTEN: `${MEDIA_HOST}:${LISTEN}`, MEDIA_PUBLIC_URL: `http://${MEDIA_HOST}:${LISTEN}`,
      MEDIA_DATA_DIR: path.join(dir, 'data'), MEDIA_ALLOW_HOSTS: '127.0.0.1,localhost', MEDIA_FILES: files, MEDIA_DIRECT: 'on', MUMBLE_ICE, MUMBLE_ICE_SECRET, ...(MUMPEER_API ? { MUMPEER_API, MUMPEER_API_SECRET } : {})
    }
  });
  await until(() => fetch(`http://${MEDIA_HOST}:${LISTEN}/health`).then(r => r.ok, () => false), 'the media server');
}
async function stopService() {
  const s = service;
  service = null;
  if (!s) return;
  const gone = new Promise(r => s.once('exit', r));
  s.kill('SIGTERM');
  await gone;
}

const gatewayPort = 20500 + Math.floor(Math.random() * 1000);
const offered = path.join(dir, 'offered');
mkdirSync(offered);
for (const file of [path.join(root, 'docs/example.mumh5-addon.js'), ...(process.env.ADDON ? [process.env.ADDON] : [])]) copyFileSync(file, path.join(offered, path.basename(file)));
const gateway: Gateway | null = process.env.E2E_WEB ? await startGateway({
  ...env, MUMH5_PORT: String(gatewayPort), MUMH5_SERVERS: `${MUMBLE_TEST_HOST}=Test Server`, MUMH5_DEFAULT_SERVER: MUMBLE_TEST_HOST, MUMH5_STUN_PORT: String(gatewayPort + 1000),
  MUMH5_STUN_BIND: '127.0.0.1', MUMH5_TURN_IP: '127.0.0.1', MUMH5_ALLOW_PRIVATE: '1', MUMH5_MUMPEER_PORTS: process.env.MUMPEER_TLS_PORT ?? '7443',
  MUMH5_ADDONS: offered, MUMH5_ADDONS_URL: `http://addons.localhost:${gatewayPort}`
}) : null;

const apps: Awaited<ReturnType<typeof electron.launch>>[] = [];
async function launch(name: string, password = '', web: Gateway | null = null): Promise<Page> {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [web ? path.join(root, 'test/e2e/web-shell.cjs') : root, `--user-data-dir=${path.join(dir, name)}`, '--ozone-platform=x11', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
    env: { ...env, XDG_SESSION_TYPE: 'x11', ...(web ? { MUMH5_WEB_URL: web.url, MUMH5_DOWNLOADS: dir } : {}) } as Record<string, string>
  });
  apps.push(app);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  // Not a Playwright route: with one, requests of the app's other windows hang
  await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://api.github.com/*'] }, (_details, done) => done({ cancel: true })));
  page.on('pageerror', e => console.error(`${name}:`, e.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    localStorage.setItem('mumh5.settingsInline', '1');
    // What arrives, for the checks: the sound is not in the page
    const pcs: RTCPeerConnection[] = [];
    Object.assign(window, { testPeers: pcs });
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, { construct(target, args) { const pc = new target(...(args as [RTCConfiguration])); pcs.push(pc); return pc; } });
  });
  await page.getByRole('dialog', { name: 'Set up your identity' }).waitFor();
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Show servers' }).click();
  if (web) {
    await page.locator('li.server', { hasText: 'Test Server' }).getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByLabel('Username').fill(name);
  } else {
    // The gateway has its own list (MUMH5_MUMPEER_PORTS)
    await page.getByTitle('Settings').click();
    await page.getByRole('tab', { name: 'Screen sharing' }).click();
    await page.getByLabel('More ports for mumpeer relays').fill(process.env.MUMPEER_TLS_PORT ?? '7443');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByTitle('Add a server').click();
    await page.getByLabel('Address').fill(host);
    await page.getByLabel('Port').fill(port);
  }
  if (password) await page.getByLabel(/^Password/).fill(password);
  await page.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/Connected/).first().waitFor();
  return page;
}

/** Bytes of sound and picture received so far, over all connections still open. */
const received = (page: Page) => page.evaluate(async () => {
  const sum = { audio: 0, video: 0, relayed: false };
  for (const pc of (window as unknown as { testPeers: RTCPeerConnection[] }).testPeers) {
    if (pc.connectionState !== 'connected') continue;
    if (pc.getConfiguration().iceTransportPolicy === 'relay') sum.relayed = true;
    for (const s of (await pc.getStats()).values()) if (s.type === 'inbound-rtp') sum[s.kind as 'audio' | 'video'] += s.bytesReceived;
  }
  return sum;
});
async function flows(page: Page, kind: 'audio' | 'video') {
  const before = (await received(page))[kind];
  await until(async () => (await received(page))[kind] > before + 2000, `${kind} to arrive`);
}
const player = (page: Page) => page.getByRole('region', { name: 'Media player', exact: true });
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
const row = (page: Page) => page.locator('.sidebar').getByText(channelName, { exact: true }).first();
async function settings(page: Page) {
  await row(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Media player...' }).click();
}
async function setting(page: Page, tab: string, change: (dialog: ReturnType<Page['locator']>) => Promise<unknown>) {
  await page.getByTitle('Settings').first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: tab }).click();
  await change(dialog);
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await dialog.waitFor({ state: 'detached' });
}
const at = Date.now();
const ok = (what: string) => console.log(`ok: ${what} (${Math.round((Date.now() - at) / 1000)} s)`);

let carol: MumbleClient | null = null;
let made = false;
const first = await headless('SuperUser', MUMBLE_SUPERUSER_PASSWORD);
try {
  first.createChannel(0, channelName);
  await until(() => [...first.channels.values()].some(c => c.name === channelName), 'the channel');
  made = true;
  first.disconnect();
  carol = await headless(`carol${tag}`);
  const heard: string[] = [];
  carol.on('text', m => heard.push(m.html));

  const [boss, bob] = await Promise.all([launch('SuperUser', MUMBLE_SUPERUSER_PASSWORD), launch(`bob${tag}`, '', gateway)]);
  for (const page of [boss, bob]) await row(page).dblclick();

  // Without a media server there is no trace of it
  await row(boss).click({ button: 'right' });
  await boss.getByRole('menuitem', { name: 'Edit channel...' }).waitFor();
  assert.equal(await boss.getByRole('menuitem', { name: 'Media player...' }).count(), 0);
  await boss.keyboard.press('Escape');
  assert.equal(await player(boss).count(), 0);
  ok('without a media server nothing shows');

  await startService();
  // A new number makes it answer; the app sends one when the setting goes on
  await settings(boss);
  const dialog = boss.getByRole('dialog');
  /** Copies a title's address with its button and pastes it, which shows what the clipboard holds. */
  const copyAddress = async (title: string, want: string) => {
    await dialog.getByRole('button', { name: `Copy address of ${title}` }).first().click();
    await dialog.getByRole('button', { name: 'Copied', exact: true }).first().waitFor();
    const field = dialog.getByLabel('Address', { exact: true });
    await field.fill('');
    await field.press('ControlOrMeta+v');
    assert.equal(await field.inputValue(), want, `the address of ${title}`);
    await field.fill('');
  };
  await dialog.getByLabel('Media player in this channel').check();
  assert.equal(await player(bob).count(), 0, 'no player before it is on');
  // Another tab in between keeps the change, and Save there takes it along
  await dialog.getByRole('tab', { name: 'General' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await player(boss).waitFor();
  await player(bob).waitFor();
  assert.equal(await player(bob).getByRole('button', { name: 'Play', exact: true }).count(), 0, 'no shared controls without the right');
  await row(bob).click({ button: 'right' });
  assert.equal(await bob.getByRole('menuitem', { name: 'Media player...' }).count(), 0);
  await bob.keyboard.press('Escape');
  ok('found through Mumble, switched on in the channel settings');

  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByLabel('Address of a file').or(dialog.getByLabel('Address', { exact: true })).fill(film);
  await dialog.getByRole('button', { name: 'Play now' }).click();
  await dialog.getByText('Test film').first().waitFor();
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await bob.locator('[data-media-status=playing]').waitFor();
  assert.deepEqual([(await received(boss)).audio, (await received(bob)).audio], [0, 0], 'nothing plays before a click');
  ok('a film plays, and nobody hears it without a click');

  for (const page of [boss, bob]) await player(page).getByRole('button', { name: 'Watch', exact: true }).click();
  for (const page of [boss, bob]) await Promise.all([flows(page, 'audio'), flows(page, 'video')]);
  if (MUMPEER_API) {
    assert.ok((await received(bob)).relayed, 'over mumpeer');
    await player(bob).getByText('Via Mumpeer').waitFor();
  }
  await until(() => bob.locator('.media-stage video').evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && v.currentTime > 0), 'a picture');
  await player(boss).getByTitle('2 people listen').waitFor();
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media.png') });
  if (process.env.SHOTS_DIR) {
    for (const [w, h] of [[390, 760], [900, 600]]) {
      await boss.setViewportSize({ width: w!, height: h! });
      await delay(400);
      await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, `media-${w}.png`) });
    }
    await boss.setViewportSize({ width: 1280, height: 900 });
  }
  ok('both see and hear it');

  // The tree line runs on past the row that says what plays
  {
    const line = await boss.evaluate(() => {
      const row = document.querySelector('.media-row')!, r = (e: Element) => e.getBoundingClientRect();
      const piece = r(row.querySelector('.trunk')!), stem = r(row.parentElement!.querySelector(':scope > .row > .stem')!), next = r(row.parentElement!.querySelector('.users .branch')!);
      return [piece.top - stem.bottom, next.top - piece.bottom, piece.left - stem.left, next.left - piece.left];
    });
    assert.ok(line.every(gap => Math.abs(gap) < 1), `no gap in the tree line: ${line}`);
    // A long title is cut off and leaves the icon its size
    const icon = await boss.locator('.media-row .line').first().evaluate(row => {
      const what = row.querySelector('.what')!, text = what.firstChild as Text, was = text.data;
      text.data = 'A long title '.repeat(20);
      const { width, height } = row.querySelector('svg')!.getBoundingClientRect();
      text.data = was;
      return [width, height];
    });
    assert.deepEqual(icon, [13, 13], 'the icon keeps its size');
    const hovered = async (what: string) => {
      const el = boss.locator(what).first();
      await el.hover();
      await delay(200);
      return el.evaluate(e => getComputedStyle(e).backgroundColor);
    };
    assert.equal(await hovered('.media-row .line'), await hovered('.sidebar .row.user:not(.self)'), 'the same hover color as the rows around it');
    // The opt-in rounding reaches the player's own elements, and its small buttons are small
    await boss.evaluate(() => { for (const part of ['rows', 'icons', 'media']) document.documentElement.style.setProperty(`--r-${part}`, '5px'); });
    const look = (what: string, prop: string) => boss.locator(what).first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);
    for (const what of ['.media-row .line', '.channel-player .skip', '.channel-player .top > :first-child']) assert.equal(await look(what, 'border-top-left-radius'), '5px', what);
    assert.equal(await look('.channel-player .btn.small', 'font-size'), '12px');
    const film90 = player(boss).getByLabel('Position');
    const [part, value] = await film90.evaluate((e: HTMLInputElement) => [Number(getComputedStyle(e).getPropertyValue('--part')), Number(e.value)]);
    assert.ok(Math.abs(part! - value! / 90) < 0.02, `the played part is colored: ${part} at ${value} s`);
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-tree.png') });
    await boss.evaluate(() => { for (const part of ['rows', 'icons', 'media']) document.documentElement.style.setProperty(`--r-${part}`, '0px'); });
  }

  // The edge above the chat sizes the chat in every layout, whatever the player shows
  {
    const layout = (name: string) => setting(boss, 'Appearance', d => d.getByRole('radio', { name }).click());
    const list = boss.getByRole('separator', { name: 'Resize channel list' }), picture = boss.getByRole('separator', { name: 'Height of the picture' });
    const log = () => box(boss.locator('.logbox')), tree = () => box(boss.locator('.stack > .tree')), stage = () => box(boss.locator('.media-stage'));
    const drag = async (handle: typeof list, by: number) => {
      const b = await box(handle), x = b.x + b.width / 2, y = b.y + b.height / 2;
      await boss.mouse.move(x, y);
      await boss.mouse.down();
      await boss.mouse.move(x, y + by, { steps: 4 });
      await boss.mouse.up();
    };
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= 2, `${what}: ${a}, not ${b}`);
    near((await box(picture)).y, (await log()).y - 1, 'handle at the chat');
    const before = [(await tree()).height, (await stage()).height, (await log()).height];
    await drag(picture, -80);
    assert.deepEqual((await tree()).height, before[0], 'the channel list stays');
    near((await stage()).height, before[1]! - 80, 'the picture gives');
    near((await log()).height, before[2]! + 80, 'the chat gets it');
    // Far past the end it stops where the chat has its minimum
    await drag(picture, 600);
    near((await log()).height, 124, 'the shortest chat');
    await picture.dblclick();
    await player(boss).getByRole('button', { name: 'Hide the picture' }).click();
    await picture.waitFor({ state: 'detached' });
    await until(async () => Math.abs((await box(list)).y - (await log()).y + 1) <= 2, 'the list\'s handle at the chat');
    const small = [(await tree()).height, (await log()).height];
    // The list has the picture's room now, so it is the one that can give
    await drag(list, -60);
    near((await tree()).height, small[0]! - 60, 'the list gives');
    near((await log()).height, small[1]! + 60, 'the chat gets it');
    await list.dblclick();
    await player(boss).getByRole('button', { name: 'Show the picture' }).click();
    await until(async () => Math.abs((await box(list)).y - (await stage()).y) < 8, 'the list\'s handle back at the list');
    // The chat's background stays with it
    await setting(boss, 'Appearance', d => d.getByRole('group', { name: 'Background design' }).getByRole('button', { name: 'Gradient' }).click());
    const art = () => box(boss.locator('.chat > .background-art'));
    // Closing the player leaves its room to the channel list, and the chat stays where it is
    for (const height of [900, 640]) {
      await boss.setViewportSize({ width: 1280, height });
      await delay(300);
      const list = await tree(), chat = await log(), back = await art();
      const backStays = async (when: string) => {
        const now = await art();
        near(now.y, back.y, `the background stays ${when} at ${height}`);
        near(now.height, back.height, `the background keeps its size ${when} at ${height}`);
      };
      await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
      await player(boss).waitFor({ state: 'detached' });
      near((await log()).y, chat.y, `the chat stays at ${height}`);
      near((await log()).height, chat.height, `the chat keeps its height at ${height}`);
      await backStays('without the player');
      assert.ok((await tree()).height > list.height + 40, 'the list gets the room');
      await boss.locator('.sidebar').getByTitle('Show the media player').click();
      await boss.locator('.media-stage video').waitFor();
      await until(async () => Math.abs((await log()).y - chat.y) <= 2, `the chat in its place with the player back at ${height}`);
      near((await tree()).height, list.height, 'the list gives it back');
      await backStays('with the player back');
      // Only the picture, and then the rest: each part comes back on its own
      await player(boss).getByRole('button', { name: 'Hide the picture' }).click();
      await boss.locator('.media-stage').waitFor({ state: 'detached' });
      near((await log()).y, chat.y, `the chat stays without the picture at ${height}`);
      await backStays('without the picture');
      await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
      await player(boss).waitFor({ state: 'detached' });
      near((await log()).y, chat.y, `the chat stays without both at ${height}`);
      await boss.locator('.sidebar').getByTitle('Show the media player').click();
      await player(boss).waitFor();
      await until(async () => Math.abs((await log()).y - chat.y) <= 2, `the chat in its place with the controls back at ${height}`);
      await player(boss).getByRole('button', { name: 'Show the picture' }).click();
      await boss.locator('.media-stage video').waitFor();
      await until(async () => Math.abs((await log()).y - chat.y) <= 2, `the chat in its place with the picture back at ${height}`);
      near((await tree()).height, list.height, 'the list as before');
    }
    await boss.setViewportSize({ width: 1280, height: 900 });
    // A stream next to the player follows the same rules: the list gives the room, the chat stays
    {
      const video = boss.getByRole('separator', { name: 'Height of the stream' }), stream = boss.locator('.stage.solo');
      await boss.setViewportSize({ width: 1280, height: 1150 });
      await drag(picture, -400);
      await player(boss).getByRole('button', { name: 'Hide the picture' }).click();
      await boss.locator('.media-stage').waitFor({ state: 'detached' });
      await until(async () => Math.abs((await box(list)).y - (await log()).y + 1) <= 2, 'the list\'s handle at the chat again');
      await drag(list, 600);
      await player(boss).getByRole('button', { name: 'Show the picture' }).click();
      await boss.locator('.media-stage video').waitFor();
      await delay(300);
      const chat = await log(), rows = await tree(), film = await stage();
      await boss.locator('.me').getByRole('button', { name: 'Turn on your camera' }).click();
      await boss.getByRole('button', { name: 'Continue' }).click();
      await stream.locator('.pic > video').waitFor();
      await delay(300);
      near((await stage()).height, film.height, 'the player keeps its picture beside a stream');
      near((await log()).y, chat.y, 'the chat stays when a stream starts');
      assert.ok(Math.abs((await box(video)).y - (await log()).y) < 8, 'the stream has the handle at the chat');
      assert.ok(Math.abs((await box(picture)).y - (await box(stream)).y) < 8, 'the player keeps its own above the stream');
      if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-stream.png') });
      const both = (await log()).y;
      await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
      await player(boss).waitFor({ state: 'detached' });
      near((await log()).y, both, 'the chat stays without the player');
      await boss.locator('.sidebar').getByTitle('Show the media player').click();
      await boss.locator('.media-stage video').waitFor();
      await until(async () => Math.abs((await log()).y - both) <= 2, 'the chat in its place with the player back');
      await boss.setViewportSize({ width: 1280, height: 640 });
      await delay(300);
      const composer = await box(boss.locator('.composer'));
      assert.ok(composer.y + composer.height <= 641, 'the message box stays in view beside both');
      if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-stream-short.png') });
      await boss.setViewportSize({ width: 1280, height: 1150 });
      await boss.locator('.me').getByRole('button', { name: 'Turn off your camera' }).click();
      await stream.waitFor({ state: 'detached' });
      await delay(300);
      near((await log()).y, both, 'the chat stays when the stream goes');
      near((await tree()).height, rows.height, 'the list has its room back');
      await boss.setViewportSize({ width: 1280, height: 900 });
      await picture.dblclick();
      await list.dblclick();
    }
    // Voice tiles, player and chat share a small window
    await layout('Modern');
    near((await box(picture)).y + 4, (await log()).y, 'handle at the chat without tabs');
    for (const [width, height] of [[900, 600], [390, 760]] as const) {
      await boss.setViewportSize({ width, height });
      await boss.locator('.stage .tile').first().waitFor();
      await until(async () => (await log()).height >= 95, `some chat at ${width}`);
      const composer = await box(boss.locator('.composer'));
      assert.ok(composer.y + composer.height <= height + 1, `the message box stays in view at ${width}`);
    }
    await boss.setViewportSize({ width: 1280, height: 900 });
    await layout('Stacked');
  }
  ok('sizes in every layout');

  // The player in a window of its own, with its controls and lists
  const popOut = async (page: Page) => (await Promise.all([page.waitForEvent('popup'), player(page).getByRole('button', { name: 'Open in a separate window' }).click()]))[0];
  {
    const popup = await popOut(boss);
    await until(() => popup.locator('video').first().evaluate((v: HTMLVideoElement) => v.videoWidth > 0), 'the picture in its window');
    await player(boss).getByText('in a separate window').waitFor();
    assert.equal(await boss.locator('.media-stage').count(), 0, 'one picture only');
    if (process.env.SHOTS_DIR) await popup.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-window.png') });
    const area = await box(player(popup)), pic = await box(popup.locator('.media-stage')), bar = await box(player(popup).locator('.bar'));
    assert.ok(Math.abs(pic.height + bar.height - area.height) < 2 && area.height >= await popup.evaluate(() => innerHeight) - 60, 'the player fills its window');
    // The profile card belongs to the main window, so the name is only text here
    await player(popup).locator('span.adder').getByText('Added by you', { exact: true }).waitFor();
    await player(popup).getByRole('button', { name: 'Pause', exact: true }).click();
    await bob.locator('[data-media-status=paused]').waitFor();
    await player(popup).getByRole('button', { name: 'Play', exact: true }).click();
    await bob.locator('[data-media-status=playing]').waitFor();
    await player(popup).getByRole('button', { name: 'Queue', exact: true }).click();
    await popup.getByRole('dialog').getByText('Test film').first().waitFor();
    // Its questions are asked there too
    await popup.getByRole('tab', { name: 'Playlists' }).click();
    await popup.getByRole('button', { name: 'New playlist' }).click();
    await popup.getByLabel('Name', { exact: true }).waitFor();
    assert.equal(await boss.getByRole('dialog').count(), 0, 'no dialog in the app');
    await popup.keyboard.press('Escape');
    await popup.keyboard.press('Escape');
    await until(async () => !await popup.getByRole('dialog').count(), 'the lists to close');
    // So is the editor of its buttons
    await player(popup).getByRole('button', { name: 'Stop', exact: true }).click({ button: 'right' });
    await popup.getByRole('dialog', { name: 'Customize player buttons' }).waitFor();
    assert.equal(await boss.getByRole('dialog').count(), 0, 'no editor in the app');
    await popup.keyboard.press('Escape');
    await popup.getByRole('dialog').waitFor({ state: 'detached' });
    await player(popup).getByRole('button', { name: 'Hide the picture' }).click();
    await until(() => popup.locator('.cover img').evaluate((i: HTMLImageElement) => i.naturalWidth > 0 && i.clientHeight > 200), 'the cover');
    if (process.env.SHOTS_DIR) await popup.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-window-cover.png') });
    await player(popup).getByRole('button', { name: 'Show the picture' }).click();
    await flows(boss, 'video');
    await player(boss).getByRole('button', { name: 'Bring back' }).click();
    await until(() => popup.isClosed(), 'the window to close');
    await boss.locator('.media-stage video').waitFor();
    // Closing the window brings it back too, and hiding the player closes the window
    await (await popOut(boss)).close();
    await boss.locator('.media-stage video').waitFor();
    const again = await popOut(boss);
    await again.locator('.media-stage video').waitFor();
    await boss.locator('.sidebar').getByTitle(/^Hide the media player/).click();
    await until(() => again.isClosed(), 'the window to close with the player');
    await boss.locator('.sidebar').getByTitle('Show the media player').click();
    await boss.locator('.media-stage video').waitFor();
    await flows(boss, 'audio');
  }
  ok('the player in a window of its own');

  // The picture hidden, which also stops it on the wire
  // One area: the picture right above the controls, over the chat, and nothing of it in the channel list
  const [pic, controls, log] = await Promise.all([box(bob.locator('.media-stage')), box(player(bob).locator('.bar')), box(bob.locator('.logbox'))]);
  assert.ok(Math.abs(pic.y + pic.height - controls.y) < 2 && controls.y + controls.height <= log.y + 1, 'picture, controls, chat');
  assert.equal(await bob.locator('.sidebar input[type=range]').count(), 0);
  await player(bob).getByRole('button', { name: 'Hide the picture' }).click();
  await bob.locator('.media-stage').waitFor({ state: 'detached' });
  await player(bob).getByLabel('Position').waitFor();
  await delay(700);
  const still = (await received(bob)).video;
  await flows(bob, 'audio');
  assert.ok((await received(bob)).video - still < 2000, 'no picture sent to someone who hides it');
  // The whole player can go too; the line in the channel list brings it back
  await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
  await player(boss).waitFor({ state: 'detached' });
  await delay(700);
  const bossStill = (await received(boss)).video;
  await flows(boss, 'audio');
  assert.ok((await received(boss)).video - bossStill < 2000, 'no picture sent to a hidden player');
  await boss.locator('.sidebar').getByTitle('Show the media player').click();
  await flows(boss, 'video');
  ok('the picture and the whole player can be hidden');

  // A window that comes up broken gives the player back
  await bob.evaluate(() => {
    const open = window.open;
    window.open = () => { window.open = open; return { closed: false, close() {}, get document(): Document { throw new Error('test'); } } as unknown as Window; };
  });
  await player(bob).getByRole('button', { name: 'Show the picture' }).click();
  await bob.locator('.media-stage video').waitFor();
  await player(bob).locator('button[title*="window"]').first().click();
  await player(bob).getByRole('alert').getByText('could not be opened').waitFor();
  await bob.locator('.media-stage video').waitFor();
  await player(bob).getByRole('button', { name: 'Dismiss' }).click();
  ok('a broken window gives the player back');

  // Hidden while the connection is still being made
  await player(bob).getByRole('button', { name: 'Leave', exact: true }).click();
  await player(bob).getByRole('button', { name: 'Watch', exact: true }).click();
  await player(bob).getByText('Connecting').waitFor();
  await player(bob).getByRole('button', { name: 'Hide the picture' }).click();
  await flows(bob, 'audio');
  await delay(700);
  const hiddenEarly = (await received(bob)).video;
  await flows(bob, 'audio');
  assert.ok((await received(bob)).video - hiddenEarly < 2000, 'no picture after hiding it while connecting');
  ok('hiding the picture while connecting counts');

  // The route setting applies to what is already running
  const route = (value: string) => setting(boss, 'Screen sharing', d => d.locator('#s-share-route').selectOption(value));
  await route('direct-only');
  await flows(boss, 'audio');
  assert.equal((await received(boss)).relayed, false, 'direct only');
  const contacts: string[] = [];
  boss.on('request', r => { if (r.url().includes(`:${LISTEN}`)) contacts.push(r.url()); });
  boss.on('websocket', w => { if (w.url().includes(`:${LISTEN}`)) contacts.push(w.url()); });
  await route('relay-only');
  if (MEDIA_HOST !== host) {
    // Left alone at once, and also when it is found anew
    await player(boss).waitFor({ state: 'detached' });
    assert.equal((await received(boss)).audio, 0, 'no connection is left');
    await setting(boss, 'Chat and files', async d => {
      const use = d.getByLabel('Use the media server of a Mumble server');
      await use.uncheck();
      await use.check();
    });
    await delay(5000);
    assert.deepEqual(contacts, [], 'nothing went to the media server');
    assert.equal(await player(boss).count(), 0);
    await route('automatic');
    await player(boss).waitFor();
    assert.ok(contacts.length > 0, 'and this check would have seen it');
  } else if (MUMPEER_API) {
    await until(async () => (await received(boss)).relayed, 'the way over mumpeer');
    await flows(boss, 'audio');
  } else {
    await player(boss).getByRole('alert').getByText('does not work here').waitFor();
    assert.equal((await received(boss)).audio, 0, 'no direct connection is left');
    await player(boss).getByRole('button', { name: 'Dismiss' }).click();
  }
  await route('automatic');
  if (!MUMPEER_API || MEDIA_HOST !== host) await player(boss).getByRole('button', { name: 'Watch', exact: true }).click();
  await flows(boss, 'audio');
  ok('a changed way applies at once');

  // The sound follows the output device while no player is shown
  await boss.evaluate(() => {
    const set = HTMLMediaElement.prototype.setSinkId;
    HTMLMediaElement.prototype.setSinkId = function (id) { if (!this.isConnected) (window as any).sink = id; return set.call(this, id); };
  });
  await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
  await setting(boss, 'Voice', async d => {
    const other = await d.locator('#v-out option').evaluateAll(list => (list as HTMLOptionElement[]).map(o => o.value).find(v => v !== 'default'));
    assert.ok(other, 'a second output device');
    await d.locator('#v-out').selectOption(other);
    await until(() => boss.evaluate(v => (window as any).sink === v, other), 'the sound on the other device');
    await d.locator('#v-out').selectOption('default');
  });
  await boss.locator('.sidebar').getByTitle('Show the media player').click();
  ok('the output device applies to a hidden player');

  // Everyone has their own volume, and nobody one for the others
  await player(bob).getByLabel('Your volume').fill('0.2');
  assert.equal(await player(boss).getByRole('slider', { name: /volume|everyone/i }).count(), 1);
  assert.equal(await player(boss).getByLabel('Your volume').inputValue(), '0.7');
  await player(bob).getByRole('button', { name: 'Mute the media player for yourself' }).click();
  await player(boss).getByRole('button', { name: 'Mute the media player for yourself' }).waitFor();
  ok('the volume is everyone\'s own');

  await player(boss).getByLabel('Position').fill('50');
  await until(async () => Number(await player(bob).getByLabel('Position').inputValue()) >= 50, 'the jump at bob');
  await player(boss).getByRole('button', { name: 'Pause', exact: true }).click();
  await bob.locator('[data-media-status=paused]').waitFor();
  const paused = await player(bob).getByLabel('Position').inputValue();
  await delay(1200);
  assert.equal(await player(bob).getByLabel('Position').inputValue(), paused);
  await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
  await bob.locator('[data-media-status=playing]').waitFor();
  ok('seek, pause and play for everyone');

  // Who added what plays now, with their profile behind the name
  {
    await player(boss).getByRole('button', { name: 'Added by you', exact: true }).waitFor();
    await player(bob).getByRole('button', { name: 'Added by SuperUser', exact: true }).click();
    const card = bob.getByRole('dialog', { name: /SuperUser/ });
    await card.waitFor();
    if (process.env.SHOTS_DIR) await bob.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-added-by.png') });
    await bob.keyboard.press('Escape');
    await card.waitFor({ state: 'detached' });
  }
  ok('who added it');

  // The plus button adds an address without the dialog
  {
    const plus = player(boss).getByRole('button', { name: 'Add to queue' }), address = player(boss).getByLabel('Address', { exact: true });
    assert.equal(await player(bob).getByRole('button', { name: 'Add to queue' }).count(), 0, 'no adding without the right');
    await plus.click();
    await address.press('Escape');
    await address.waitFor({ state: 'detached' });
    await plus.click();
    await address.fill('nonsense');
    await address.press('Enter');
    await player(boss).getByRole('alert').waitFor();
    assert.equal(await address.inputValue(), 'nonsense', 'a refused address stays to be corrected');
    await address.fill(film);
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-add.png') });
    await player(boss).getByRole('button', { name: 'Add', exact: true }).click();
    await address.waitFor({ state: 'detached' });
    await player(boss).getByTitle('(2 in the queue)').waitFor();
    assert.equal(await player(boss).getByRole('alert').count(), 0);
    await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
    await dialog.getByRole('button', { name: 'Remove Test film' }).first().click(); // the newest is on top
    await player(boss).getByTitle('(1 in the queue)').waitFor();
    await dialog.getByRole('button', { name: 'Close' }).last().click();
  }
  // And the address of what plays now can be copied there
  assert.equal(await player(bob).getByRole('button', { name: /^Copy address/ }).count(), 0, 'no address without the right');
  await player(boss).getByRole('button', { name: 'Copy address of Test film' }).click();
  await player(boss).getByRole('button', { name: 'Copied', exact: true }).waitFor();
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-copy.png') });
  await player(boss).getByRole('button', { name: 'Copy address of Test film' }).waitFor();
  await player(boss).getByRole('button', { name: 'Add to queue' }).click();
  await player(boss).getByLabel('Address', { exact: true }).press('ControlOrMeta+v');
  assert.equal(await player(boss).getByLabel('Address', { exact: true }).inputValue(), film);
  await player(boss).getByLabel('Address', { exact: true }).fill('');
  await player(boss).getByLabel('Address', { exact: true }).press('Escape');
  ok('an address added right in the player, and copied from it');

  // Right-clicking the buttons customizes them, for yourself only
  {
    const editor = boss.getByRole('dialog', { name: 'Customize player buttons' }), buttons = player(boss).locator('.buttons');
    const stop = buttons.getByRole('button', { name: 'Stop', exact: true });
    const names = () => buttons.locator('[data-tool]').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
    const before = await names();
    await stop.click({ button: 'right' });
    await editor.waitFor();
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-buttons.png') });
    await editor.getByRole('button', { name: 'Add spacer' }).click();
    await buttons.locator('.sep').waitFor();
    await editor.getByRole('checkbox', { name: 'Show Stop' }).uncheck();
    await stop.waitFor({ state: 'detached' });
    await editor.getByRole('button', { name: /^Move Queue \d+ up$/ }).click();
    assert.ok((await names()).indexOf('Queue') < (await names()).indexOf('Repeat: off'), 'moved in front of repeat');
    assert.equal(await boss.evaluate(() => JSON.parse(localStorage.getItem('mumh5.settings')!).toolbar), undefined, 'the other toolbar is left alone');
    assert.equal(await player(bob).getByRole('button', { name: 'Queue', exact: true }).count(), 1);
    // With every button hidden the row still opens the editor
    for (const box of await editor.getByRole('checkbox').all()) await box.uncheck();
    await boss.keyboard.press('Escape');
    await editor.waitFor({ state: 'detached' });
    assert.deepEqual((await names()).filter(Boolean), []);
    await player(boss).getByLabel('Your volume').click({ button: 'right' });
    await editor.getByRole('button', { name: 'Reset' }).click();
    await stop.waitFor();
    assert.deepEqual(await names(), before);
    await boss.keyboard.press('Escape');
    await editor.waitFor({ state: 'detached' });
  }
  ok('the player buttons can be reordered, hidden and set apart');

  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Library' }).click();
  await dialog.locator('input[type=file]').setInputFiles(path.join(dir, 'song.mp3'));
  await dialog.getByText('Short song').waitFor();
  await dialog.getByRole('button', { name: 'Pin Short song' }).click();
  await dialog.locator('[aria-pressed=true]').waitFor();
  await dialog.getByRole('button', { name: 'Add Short song to the queue' }).click();
  await dialog.getByRole('tab', { name: 'Queue' }).click();
  {
    const queue = dialog.getByRole('list', { name: 'Queue' }), pinned = dialog.getByRole('list', { name: 'Pinned' });
    const titles = () => queue.locator('.t').allInnerTexts();
    const order = (...want: string[]) => until(async () => (await titles()).map(x => x.trim()).join() === want.join(), `the queue to show ${want.join(', ')}`);
    await pinned.getByText('Short song').waitFor();
    await order('Short song', 'Test film');
    await queue.locator('li.current').getByText('Test film').waitFor();
    await copyAddress('Test film', film);
    assert.equal(await dialog.getByRole('button', { name: 'Copy address of Short song' }).count(), 0, 'an upload has no address');
    // Who may not add sources does not get the address of a file
    await player(bob).getByRole('button', { name: 'Queue', exact: true }).click();
    await bob.getByRole('dialog').getByText('Test film').waitFor();
    assert.equal(await bob.getByRole('dialog').getByRole('button', { name: /^Copy address/ }).count(), 0);
    await bob.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
    // A long queue opens at what plays now
    for (let i = 0; i < 14; i++) await pinned.getByRole('button', { name: 'Add Short song to the queue' }).click();
    await until(async () => (await titles()).length === 16, 'the long queue');
    await dialog.getByRole('tab', { name: 'Library' }).click();
    await dialog.getByRole('tab', { name: 'Queue' }).click();
    await until(() => queue.locator('li.current').evaluate(li => { const a = li.getBoundingClientRect(), b = li.closest('.body')!.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom + 1; }), 'the current title to be in view');
    for (let n = 16; n > 2; n--) {
      await queue.getByRole('button', { name: 'Remove Short song' }).first().click();
      await until(async () => (await titles()).length === n - 1, 'one title less');
    }
    await pinned.getByText('Short song').waitFor();
  }
  ok('the queue with the newest on top and pinned titles above it');
  // Sorting by the handle, with the pointer and the arrow keys
  {
    const grips = (d = dialog) => d.getByRole('button', { name: /^Move .*: drag/ });
    const order = async () => (await grips().evaluateAll(list => list.map(g => g.getAttribute('aria-label')!.replace(/^Move (.*): drag.*$/, '$1')))).join(', ');
    const dragTo = async (from: number, to: number, release = true, page = boss, d = dialog) => {
      const a = (await grips(d).nth(from).boundingBox())!, b = (await grips(d).nth(to).boundingBox())!;
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, to > from ? b.y + b.height : b.y, { steps: 4 });
      if (release) await page.mouse.up();
    };
    const settled = async (want: string, what: string) => {
      await until(async () => await order() === want, what);
      // By then the media server's own list replaced the one shown at once
      await delay(500);
      assert.equal(await order(), want, `${what}, kept`);
      assert.equal(await dialog.getByRole('alert').count(), 0);
    };
    // A long title leaves the icon in front of it its size
    const icon = await dialog.locator('.names .t').first().evaluate(row => {
      const text = [...row.childNodes].find(n => n.nodeType === 3 && (n as Text).data.trim()) as Text, was = text.data;
      text.data = 'A long title '.repeat(20);
      const { width, height } = row.querySelector('svg')!.getBoundingClientRect();
      text.data = was;
      return [width, height];
    });
    assert.deepEqual(icon, [13, 13], 'the icon keeps its size');
    assert.equal(await order(), 'Short song, Test film');
    await dragTo(0, 1, false);
    await dialog.locator('li[data-drop=after]').waitFor();
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-sort.png') });
    await boss.keyboard.press('Escape');
    await boss.mouse.up();
    await settled('Short song, Test film', 'a cancelled drag');
    await dragTo(0, 1);
    await settled('Test film, Short song', 'the song dragged down');
    await dialog.locator('li.current').getByText('Test film').waitFor();
    await dialog.locator('li.played').getByText('Short song').waitFor();
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-queue.png') });
    await dragTo(1, 0);
    await settled('Short song, Test film', 'the song dragged up');
    await grips().first().press('ArrowDown');
    await settled('Test film, Short song', 'the song moved by key');
    assert.match(await boss.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /^Move Short song/, 'the handle keeps the focus');
    await boss.keyboard.press('ArrowUp');
    await settled('Short song, Test film', 'the song moved back by key');
    // A list longer than its room scrolls while the pointer rests at the edge
    const scroller = dialog.locator('.body');
    await boss.setViewportSize({ width: 1280, height: 420 }); // the first handle under the pins still shows
    await scroller.evaluate(b => (b.scrollTop = 0));
    const g = (await grips().first().boundingBox())!, edge = (await scroller.boundingBox())!;
    await boss.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await boss.mouse.down();
    assert.ok(g.y + g.height < edge.y + edge.height, 'the handle is in view');
    await boss.mouse.move(g.x + g.width / 2, edge.y + edge.height - 4);
    await until(() => scroller.evaluate(b => b.scrollTop > 0 && b.scrollTop + b.clientHeight >= b.scrollHeight - 1), 'the list to scroll');
    await boss.keyboard.press('Escape');
    await boss.mouse.up();
    await boss.setViewportSize({ width: 1280, height: 900 });
    // The same in the player's own window
    await dialog.getByRole('button', { name: 'Close' }).last().click();
    const popup = await popOut(boss), lists = popup.getByRole('dialog');
    await player(popup).getByRole('button', { name: 'Queue', exact: true }).click();
    await grips(lists).nth(1).waitFor();
    await lists.getByRole('button', { name: 'Copy address of Test film' }).click();
    await lists.getByRole('button', { name: 'Copied', exact: true }).waitFor();
    await dragTo(0, 1, false, popup, lists);
    await lists.locator('li[data-drop=after]').waitFor();
    await popup.keyboard.press('Escape');
    await lists.locator('li[data-drop]').waitFor({ state: 'detached' });
    await popup.mouse.up();
    assert.equal(await lists.count(), 1, 'Escape ends the drag, not the dialog');
    await dragTo(0, 1, true, popup, lists);
    await until(async () => /^Move Test film/.test(await grips(lists).first().getAttribute('aria-label') ?? ''), 'the song dragged in the window');
    await delay(500);
    await dragTo(1, 0, true, popup, lists);
    await until(async () => /^Move Short song/.test(await grips(lists).first().getAttribute('aria-label') ?? ''), 'the song dragged back in the window');
    await popup.close();
    await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
    await settled('Short song, Test film', 'the order from the window');
  }
  ok('the queue sorted by dragging and by key');

  await dialog.getByRole('button', { name: 'Save as playlist' }).click();
  await boss.getByRole('dialog').last().getByLabel('Name').fill('Evening');
  await boss.getByRole('dialog').last().getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.first().getByRole('tab', { name: 'Playlists' }).click();
  await dialog.first().getByRole('button', { name: /Evening.*Titles: 2/ }).click();
  await dialog.first().getByRole('button', { name: /^Move Short song/ }).press('ArrowUp');
  await until(async () => /^Move Short song/.test(await dialog.first().getByRole('button', { name: /^Move / }).first().getAttribute('aria-label') ?? ''), 'the playlist in its new order');
  await delay(500);
  assert.equal(await dialog.first().getByRole('alert').count(), 0);
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-lists.png') });
  await dialog.first().getByRole('button', { name: 'Close' }).last().click();
  await player(boss).getByRole('button', { name: 'Next', exact: true }).click();
  await player(boss).getByText('Short song').waitFor();
  await boss.locator('.media-stage').waitFor({ state: 'detached' });
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-audio.png') });
  await player(bob).getByText('Short song').waitFor();
  await player(bob).locator('.byline').getByText('The Testers', { exact: true }).waitFor();
  await player(bob).getByRole('button', { name: 'added by SuperUser', exact: true }).waitFor();
  await flows(bob, 'audio');
  ok('upload, library, playlist, next');

  // A title that an add-on plays: the media server keeps the time, the add-on in each client plays
  {
    const example = path.join(root, 'docs/example.mumh5-addon.js');
    const frame = (page: Page) => page.frames().find(f => /^(mumh5-addon:|http:\/\/addons\.localhost)/.test(f.url()));
    // The example shows its time
    const clip = async (page: Page) => { const text = await frame(page)?.evaluate(() => document.body.innerText).catch(() => null); return text ? Number.parseInt(text) : null; };
    const position = async (page: Page) => { const [m, sec] = (await player(page).locator('.time span').first().innerText()).split(':').map(Number); return m * 60 + sec; };
    const together = (what: string) => until(async () => {
      const [a, b, at] = await Promise.all([clip(boss), clip(bob), position(boss)]);
      return a != null && b != null && Math.abs(a - b) <= 1 && Math.abs(a - at) <= 1;
    }, `both to be where the channel is after ${what}`, 20000);
    const install = (page: Page, file: string) => setting(page, 'Plugins', async d => {
      await d.getByLabel('Import add-on file').setInputFiles(file);
      await d.getByText(/installed\.$/).waitFor();
    });
    writeFileSync(path.join(dir, 'broken.js'), 'nothing');
    await setting(boss, 'Plugins', async d => {
      await d.getByLabel('Import add-on file').setInputFiles(path.join(dir, 'broken.js'));
      await d.getByText('not a working add-on').waitFor();
      await d.getByLabel('Import add-on file').setInputFiles(example);
      await d.getByText('Connects to nothing').waitFor();
    });
    await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
    await dialog.getByLabel('Address', { exact: true }).fill('https://tone.example/220?seconds=300&title=Low%20tone');
    await dialog.getByText('The add-on Test tone looks up this link.').waitFor();
    await dialog.getByRole('button', { name: 'Play now' }).click();
    await dialog.getByText('Low tone').waitFor();
    await copyAddress('Low tone', 'https://tone.example/?tone=220%2F300');
    await dialog.getByRole('button', { name: 'Close' }).last().click();
    // Nothing of an add-on runs before the person agrees, and without it only the title shows
    await boss.getByRole('button', { name: 'Play with the add-on' }).waitFor();
    assert.equal(frame(boss), undefined, 'no frame before consent');
    if (!process.env.E2E_WEB) {
      await player(bob).getByText('You do not have the add-on “Test tone”').waitFor();
      await player(bob).getByText('Low tone', { exact: true }).waitFor();
      assert.equal(await bob.locator('.addon').count(), 0);
      await install(bob, example);
    }
    await boss.getByRole('button', { name: 'Play with the add-on' }).click();
    await until(async () => (await clip(boss)) != null, 'the title at boss');
    await bob.getByRole('button', { name: 'Play with the add-on' }).click();
    await together('joining later');
    // The add-on names this address, so it needs no right
    await player(bob).getByRole('button', { name: 'Copy address of Low tone' }).click();
    await player(bob).getByRole('button', { name: 'Copied', exact: true }).waitFor();
    // The add-on is a stranger to the app
    for (const page of [boss, bob]) {
      const seen = await frame(page)!.evaluate(async () => ({
        app: (() => { try { return !!parent.document; } catch { return false; } })(), native: 'mumh5Native' in window,
        net: await fetch('https://example.com/').then(() => true, () => false)
      }));
      assert.deepEqual(seen, { app: false, native: false, net: false });
    }
    await player(boss).getByLabel('Position').fill('100');
    await until(async () => ((await clip(bob)) ?? 0) >= 100, 'the jump at bob');
    await together('a jump');
    await player(boss).getByRole('button', { name: 'Pause', exact: true }).click();
    await delay(1500);
    const stood = [await clip(boss), await clip(bob)];
    await delay(1500);
    assert.deepEqual([await clip(boss), await clip(bob)], stood, 'paused for both');
    await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
    await together('a pause');
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-addon.png') });
    assert.equal(await player(boss).locator('.noart').count(), 0, 'no icon in front of a video without a thumbnail');
    // In the player's window the add-on starts anew and gets back in step, and again on the way back.
    // Bob had hidden the picture before
    await player(bob).getByRole('button', { name: 'Show the picture' }).click();
    for (const page of [boss, bob]) {
      const popup = await popOut(page), other = page === boss ? bob : boss;
      // A browser lets it make sound only after a click there
      if (page === bob && process.env.E2E_WEB) {
        await popup.getByRole('button', { name: 'Play here' }).waitFor();
        assert.equal(frame(popup), undefined, 'no frame before the click');
        await popup.getByRole('button', { name: 'Play here' }).click();
      }
      await popup.locator('.addon:not(.docked) iframe').waitFor();
      assert.equal(await page.locator('.addon').count(), 0, 'one frame only');
      await until(async () => { const [a, b] = await Promise.all([clip(popup), clip(other)]); return a != null && b != null && Math.abs(a - b) <= 1; }, 'the add-on in step in the window', 30000);
      if (process.env.SHOTS_DIR) await popup.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-window-addon.png') });
      await player(page).getByRole('button', { name: 'Bring back' }).click();
      await page.locator('.addon:not(.docked) iframe').waitFor();
      await together('coming back from the window');
    }
    // Out of sight it goes on in the same frame
    const same = await frame(bob)!.evaluate(() => performance.timeOrigin);
    await bob.locator('.addon:not(.docked)').waitFor();
    await player(bob).getByRole('button', { name: /^Hide the media player/ }).click();
    await player(bob).waitFor({ state: 'detached' });
    await bob.locator('.addon.unseen').waitFor({ state: 'attached' });
    await together('hiding the player');
    await bob.locator('.sidebar').getByTitle('Show the media player').click();
    await bob.locator('.addon:not(.docked)').waitFor();
    assert.equal(await frame(bob)!.evaluate(() => performance.timeOrigin), same);
    await player(bob).getByRole('button', { name: 'Hide the picture' }).click();
    await bob.locator('.addon.unseen').waitFor({ state: 'attached' });
    // One that has to stay in sight does, also after that
    if (!process.env.E2E_WEB) {
      const stays = path.join(dir, 'stays.js');
      writeFileSync(stays, readFileSync(example, 'utf8').replace('"hosts": []', '"visible": true, "hosts": []').replace('1.1.0', '1.1.1'));
      await install(bob, stays);
      await bob.locator('.addon:not(.docked):not(.unseen)').waitFor();
      assert.equal(await player(bob).getByRole('button', { name: /^(Hide|Show) the picture$/ }).count(), 0);
      await player(bob).getByRole('button', { name: /^Hide the media player/ }).click();
      await bob.locator('.addon.docked:not(.unseen)').waitFor();
      await together('a new version');
      await bob.locator('.sidebar').getByTitle('Show the media player').click();
    }
    await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
    await player(bob).getByText('Short song').waitFor();
    await until(() => !frame(bob), 'the frame to go');
    await flows(bob, 'audio');
    ok('a title for an add-on, in step, between files');

    // One from outside, for as long as it takes to see that it plays in step
    if (process.env.ADDON && process.env.ADDON_LINK) {
      await install(boss, process.env.ADDON);
      if (!process.env.E2E_WEB) await install(bob, process.env.ADDON);
      await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
      await dialog.getByLabel('Address', { exact: true }).fill(process.env.ADDON_LINK);
      await dialog.getByRole('button', { name: 'Play now' }).click();
      await dialog.getByLabel('Address', { exact: true }).and(boss.locator(':placeholder-shown')).waitFor({ timeout: 60000 });
      await dialog.getByRole('button', { name: 'Close' }).last().click();
      for (const page of [boss, bob]) await page.getByRole('button', { name: 'Play with the add-on' }).click();
      const video = async (page: Page) => {
        for (const f of page.frames()) if (f.parentFrame() === frame(page)) return f.evaluate(() => { const v = document.querySelector('video'); return v && !v.paused ? v.currentTime - Date.now() / 1000 : null; }).catch(() => null);
        return null;
      };
      const apart = async () => { const [a, b] = await Promise.all([video(boss), video(bob)]); return a != null && b != null ? Math.abs(a - b) : 99; };
      await until(async () => await apart() < 0.5, 'the real add-on to be in step', 60000);
      await delay(5000);
      console.log(`   ${(await apart()).toFixed(2)} s apart`);
      if (process.env.SHOTS_DIR) for (const [i, page] of [boss, bob].entries()) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `media-real-${i}.png`) });
      await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
      await player(bob).getByText('Low tone', { exact: true }).waitFor();
      await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
      await player(bob).getByText('Short song').waitFor();
      ok('a title of a real add-on, in step');
    }
  }

  // Switched off and reset: both apply at once
  await setting(bob, 'Chat and files', async d => {
    await d.getByLabel('Use the media server of a Mumble server').uncheck();
    await player(bob).waitFor({ state: 'detached' });
    await d.getByRole('button', { name: /^Reset/ }).last().click();
    await bob.getByRole('button', { name: 'Reset', exact: true }).click();
    await player(bob).waitFor();
  });
  await player(bob).getByRole('button', { name: 'Listen', exact: true }).click();
  assert.equal(await player(bob).getByLabel('Your volume').inputValue(), '0.7');
  await flows(bob, 'audio');
  ok('a reset of the settings applies at once');

  // Leaving the channel ends it for the one who leaves only
  await player(boss).waitFor();
  const chatTop = (await box(boss.locator('.logbox'))).y;
  await boss.locator('.sidebar .channel, .sidebar').getByText('Root', { exact: true }).first().dblclick();
  await until(async () => (await received(boss)).audio === 0, 'the sound to end at boss');
  await player(boss).waitFor({ state: 'detached' });
  // The chat stays where it is in a channel without a player too, and on the way back
  const chatSteady = (where: string) => until(async () => Math.abs((await box(boss.locator('.logbox'))).y - chatTop) <= 2, `the chat in its place ${where}`);
  await chatSteady('without a player');
  await flows(bob, 'audio');
  await row(boss).dblclick();
  await player(boss).waitFor();
  await chatSteady('back at the player');
  ok('goes on after the initiator left the channel');

  // The media server goes away: only the player does. A channel dialog open meanwhile holds on to
  // changes for it, and without any it saves the rest.
  await settings(boss);
  const allowVideo = dialog.getByLabel('Allow video');
  await allowVideo.click();
  await stopService();
  await player(boss).waitFor({ state: 'detached' });
  await dialog.getByRole('tab', { name: 'General' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.locator('.error').waitFor();
  assert.equal(await dialog.getByRole('tab', { name: 'Media player' }).getAttribute('aria-selected'), 'true', 'back on the tab that was refused');
  await allowVideo.click();
  await dialog.getByRole('tab', { name: 'General' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await player(bob).waitFor({ state: 'detached' });
  await player(boss).waitFor({ state: 'detached' });
  await bob.getByText(/Connected/).first().waitFor();
  assert.equal(await bob.getByRole('alert').count(), 0, 'no error where nothing is wrong with Mumble');
  await startService();
  await player(bob).waitFor({ timeout: 30000 });
  // Bob was listening; the player comes back paused and he is connected again without a click
  await bob.locator('[data-media-status=paused]').waitFor();
  await player(bob).getByRole('button', { name: 'Leave', exact: true }).waitFor();
  // Joined without the picture, then shown
  await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
  await player(boss).getByText('Test film').waitFor();
  if (await player(boss).getByRole('button', { name: 'Play', exact: true }).count()) await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
  await flows(bob, 'audio');
  assert.equal((await received(bob)).video, 0, 'still without the picture');
  await player(bob).getByRole('button', { name: 'Show the picture' }).click();
  await flows(bob, 'video');
  ok('the media server may go and come back');

  // A media server that only keeps the time: no files, and stations play in each client
  await stopService();
  await player(boss).waitFor({ state: 'detached' });
  await startService('off');
  // Bob is connected again without a click, now with nothing to receive
  await player(bob).getByRole('button', { name: 'Leave', exact: true }).waitFor({ timeout: 30000 });
  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Library' }).click();
  assert.equal(await dialog.locator('input[type=file]').count(), 0, 'no uploads');
  assert.equal(await dialog.getByText('Short song').count(), 0, 'the uploaded file is out of sight');
  await dialog.getByRole('tab', { name: 'Queue' }).click();
  await dialog.getByLabel('Address', { exact: true }).fill(film);
  await dialog.getByRole('button', { name: 'Play now' }).click();
  await dialog.getByText('This media server takes no files').waitFor();
  await dialog.getByLabel('Address', { exact: true }).fill(film.replace('film.mp4', 'station'));
  await dialog.getByRole('button', { name: 'Play now' }).click();
  await dialog.getByText('Test station').waitFor();
  await copyAddress('Test station', film.replace('film.mp4', 'station'));
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  for (const page of [boss, bob]) await page.evaluate(() => { const A = Audio; (window as any).Audio = function () { return ((window as any).radio = new A()); }; });
  await player(boss).getByRole('button', { name: 'Listen', exact: true }).click();
  for (const page of [boss, bob]) await player(page).getByText('from 127.0.0.1').waitFor();
  await delay(1000);
  assert.equal(stations.size, 0, 'nobody contacts the station before they agree');
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-radio-ask.png') });
  for (const page of [boss, bob]) await player(page).getByRole('button', { name: 'Play the station' }).click();
  const radio = (page: Page) => page.evaluate(() => { const a = (window as any).radio as HTMLAudioElement | undefined; return a && !a.paused ? { time: a.currentTime, volume: a.volume } : null; });
  const plays = async (what: string) => {
    for (const page of [boss, bob]) await until(async () => { const a = await radio(page); await delay(400); const b = await radio(page); return a && b && b.time > a.time; }, what);
  };
  await plays('the station to play for both');
  await bob.locator('[data-media-status=playing]').waitFor();
  assert.equal(stations.size, 2, 'each has a connection of their own');
  assert.equal((await received(bob)).audio, 0, 'nothing comes from the media server');
  await player(boss).getByLabel('Your volume').fill('0.2');
  await until(async () => Math.abs((await radio(boss))!.volume - 0.2) < 0.01, 'the own volume');
  // Bob muted the player for themselves long ago
  assert.equal((await radio(bob))!.volume, 0);
  await player(bob).getByRole('button', { name: 'Unmute the media player for yourself' }).click();
  await until(async () => Math.abs((await radio(bob))!.volume - 0.7) < 0.01, 'the volume of bob, which is their own');
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-radio.png') });
  for (const s of stations) s.destroy();
  await until(() => stations.size === 2, 'both to connect again');
  await plays('the station again');
  await player(boss).getByRole('button', { name: 'Pause', exact: true }).click();
  await until(() => stations.size === 0, 'the connections to end with the pause');
  await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
  await plays('the station after the pause');
  await player(boss).getByRole('button', { name: 'Leave', exact: true }).click();
  await until(() => stations.size === 1, 'only bob to listen');
  ok('radio without a media connection, after consent, for each on their own');

  // "Always" is for the station the question named, not for the next one someone adds
  await player(bob).getByRole('button', { name: 'Leave', exact: true }).click();
  await until(() => stations.size === 0, 'nobody to listen');
  const listen = () => player(boss).getByRole('button', { name: 'Listen', exact: true }).click();
  const leave = () => player(boss).getByRole('button', { name: 'Leave', exact: true }).click();
  await listen();
  await player(boss).getByRole('button', { name: 'Always', exact: true }).click();
  await until(() => stations.size === 1, 'the station that is always allowed');
  await leave();
  await until(() => stations.size === 0, 'the station to end');
  await listen();
  await until(() => stations.size === 1, 'the station without a question');
  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByLabel('Address', { exact: true }).fill(film.replace('film.mp4', 'station').replace('127.0.0.1', 'localhost'));
  await dialog.getByRole('button', { name: 'Play now' }).click();
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await player(boss).getByText('from localhost').waitFor();
  await until(() => stations.size === 0, 'the first station to end');
  await delay(1500);
  assert.equal(stations.size, 0, 'another station asks first');
  await setting(boss, 'Plugins', async d => {
    await d.getByRole('button', { name: 'Ask again for 127.0.0.1' }).scrollIntoViewIfNeeded();
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-always.png') });
    await d.getByRole('button', { name: 'Ask again for 127.0.0.1' }).click();
    await d.getByText('because you chose Always').waitFor({ state: 'detached' });
  });
  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByLabel('Address', { exact: true }).fill(film.replace('film.mp4', 'station'));
  await dialog.getByRole('button', { name: 'Play now' }).click();
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await player(boss).getByText('from 127.0.0.1').waitFor();
  assert.equal(stations.size, 0, 'asked again after taking it back');
  ok('Always is for one station and can be taken back');

  await settings(boss);
  await dialog.getByLabel('Media player in this channel').uncheck();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await player(bob).waitFor({ state: 'detached' });
  ok('switched off, and gone for everyone');

  assert.deepEqual(heard, [], 'other clients got no messages');
  assert.deepEqual([...carol.users.values()].map(u => u.name).filter(n => /media|bot/i.test(n)), [], 'the media server is no user');
  for (const page of [boss, bob]) assert.equal(await page.getByText('mumh5-media-ticket').count(), 0, 'the ticket is not in the chat');
  ok('classic clients notice nothing');
  console.log('E2E PASSED');
} catch (e) {
  if (process.env.SHOTS_DIR) for (const [i, app] of apps.entries()) await app.windows()[0]?.screenshot({ path: path.join(process.env.SHOTS_DIR, `media-failure-${i}.png`) }).catch(() => {});
  throw e;
} finally {
  for (const app of apps) await app.close().catch(() => {});
  await stopService();
  carol?.disconnect();
  if (made) {
    const last = await headless('SuperUser', MUMBLE_SUPERUSER_PASSWORD);
    const c = [...last.channels.values()].find(x => x.name === channelName);
    if (c) last.removeChannel(c.id);
    await delay(300);
    last.disconnect();
  }
  files.close();
  gateway?.process.kill();
  rmSync(dir, { recursive: true, force: true });
}
