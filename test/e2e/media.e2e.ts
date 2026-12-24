// The media player of a channel: two built Electron apps, a real Mumble server and a real
// mumble-media-application-gateway, which this script starts from a checkout next to this one.
//   npm run build && MUMBLE_TEST_HOST=... MUMBLE_SUPERUSER_PASSWORD=... MUMBLE_ICE=... MUMBLE_ICE_SECRET=... \
//   MEDIA_SERVER_DIR=../mumble-media-application-gateway [MUMPEER_API=... MUMPEER_API_SECRET=...] npm run test:e2e:media
// E2E_INTERNET=1: also a title from YouTube Music. Its name comes from YouTube, the player is a stand-in below.
// E2E_INTERNET=youtube: the real player (not behind a VPN). No jump then: YouTube sends a browser that a test
// driver controls (navigator.webdriver) only the beginning of a title.
// E2E_WEB=1: the second person uses the browser build through the gateway (needs npm run build:web).
import './english.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

// Answers like YouTube's embedded player, with the time a jump takes there
const STAND_IN = `<!doctype html><script>
const id = location.pathname.split('/').pop();
let at = Number(new URLSearchParams(location.search).get('start')) || 0, since = Date.now(), state = 3, rate = 1, video = id, volume = 1, muted = false, ad = null, nextAd = null, live = null;
const now = () => state === 1 ? at + (Date.now() - since) / 1000 * rate : at;
const tell = () => ad ? parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: ad.state, currentTime: ad.runs ? (Date.now() - ad.start) / 1000 : 0, duration: ad.length || 15, videoData: { video_id: ad.video || video, isLive: false } } }), '*') : parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: state, currentTime: now(), duration: 201.6, playbackRate: rate, videoData: { video_id: video, isLive: !!live }, ...(live && { progressState: { isAtLiveHead: live.head } }) } }), '*');
const go = (s, to = now()) => { at = to; since = Date.now(); state = s; tell(); };
let timer; const load = to => { go(3, to); clearTimeout(timer); timer = setTimeout(() => go(1), 400); };
window.standIn = { get currentTime() { return now(); }, get paused() { return state !== 1; }, get live() { return live; }, get volume() { return volume; }, get muted() { return muted; } };
onmessage = e => {
  const { event, func, args = [] } = JSON.parse(e.data);
  if (event === 'listening') tell();
  // An ad, taken at its worst: a jump, and playing on from a pause, cut it off; loading the title starts it anew
  if (ad && func === 'pauseVideo') { ad.before = ad.state; ad.state = 2; return tell(); }
  if (ad && func === 'playVideo' && ad.before) { ad.state = ad.before; ad.before = 0; return tell(); }
  if (ad) { if (func === 'loadVideoById') { window.loads = (window.loads || 0) + 1; ad.end += ad.ms; } if (func === 'seekTo' || (func === 'playVideo' && ad.state === 2)) { window.cut = (window.cut || 0) + 1; ad.end = 0; } return; }
  const show = what => { ad = { ...what, start: Date.now(), end: Date.now() + what.ms }; tell(); const wait = setInterval(() => { if (Date.now() > ad.end) { clearInterval(wait); ad = null; load(now()); } }, 100); };
  if (func === 'ad') return show(args[0]);
  if (func === 'nextAd') nextAd = args[0];
  if (func === 'live') live = args[0];
  if (live && func === 'seekTo') live.head = args[0] >= 1e9;
  if (func === 'loadVideoById') { window.loads = (window.loads || 0) + 1; video = args[0].videoId; if (nextAd) { at = args[0].startSeconds; state = 3; show(nextAd); nextAd = null; } else load(args[0].startSeconds); }
  // What someone does with YouTube's own controls
  if (func === 'user') { if ('rate' in args[0]) rate = args[0].rate; if (args[0].video) { video = args[0].video; load(0); } if ('to' in args[0]) load(args[0].to); if (args[0].pause) { clearTimeout(timer); go(2); } }
  if (func === 'refuse') parent.postMessage(JSON.stringify({ event: 'onError', info: 150 }), '*');
  if (func === 'playVideo' && state !== 1) load(now());
  if (func === 'pauseVideo') { clearTimeout(timer); go(2); }
  if (func === 'seekTo') state === 2 ? go(2, args[0]) : load(args[0]);
  if (func === 'setVolume') volume = args[0] / 100;
  if (func === 'setPlaybackRate') rate = args[0];
  if (func === 'mute') muted = true;
  if (func === 'unMute') muted = false;
};
setInterval(tell, 250); load(at);
</script>`;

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
const files = http.createServer((req, res) => {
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
async function startService() {
  service = spawn(process.execPath, ['src/main.ts'], {
    cwd: path.resolve(MEDIA_SERVER_DIR!), stdio: ['ignore', process.env.VERBOSE ? 'inherit' : 'ignore', 'inherit'],
    env: {
      PATH: process.env.PATH, MEDIA_LOG: process.env.VERBOSE ? 'debug' : 'error', MEDIA_LISTEN: `${MEDIA_HOST}:${LISTEN}`, MEDIA_PUBLIC_URL: `http://${MEDIA_HOST}:${LISTEN}`,
      MEDIA_DATA_DIR: path.join(dir, 'data'), MEDIA_ALLOW_HOSTS: '127.0.0.1', MEDIA_DIRECT: 'on', MUMBLE_ICE, MUMBLE_ICE_SECRET, ...(MUMPEER_API ? { MUMPEER_API, MUMPEER_API_SECRET } : {})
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
const gateway: Gateway | null = process.env.E2E_WEB ? await startGateway({
  ...env, MUMH5_PORT: String(gatewayPort), MUMH5_SERVERS: `${MUMBLE_TEST_HOST}=Test Server`, MUMH5_DEFAULT_SERVER: MUMBLE_TEST_HOST, MUMH5_STUN_PORT: String(gatewayPort + 1000),
  MUMH5_STUN_BIND: '127.0.0.1', MUMH5_TURN_IP: '127.0.0.1', MUMH5_ALLOW_PRIVATE: '1', MUMH5_MUMPEER_PORTS: process.env.MUMPEER_TLS_PORT ?? '7443'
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
  await page.route('https://api.github.com/**', r => r.abort());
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
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Show servers' }).click();
  if (web) {
    await page.locator('li.server', { hasText: 'Test Server' }).getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByLabel('Username').fill(name);
  } else {
    await page.getByTitle('Add a server').click();
    await page.getByLabel('Address').fill(host);
    await page.getByLabel('Port').fill(port);
  }
  if (password) await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Save and connect' }).click();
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

  // The picture: a window of its own, then hidden, which also stops it on the wire
  const [popup] = await Promise.all([bob.waitForEvent('popup'), player(bob).locator('button[title*="window"]').first().click()]);
  await until(() => popup.locator('video').first().evaluate((v: HTMLVideoElement) => v.videoWidth > 0), 'the picture in its window');
  await player(bob).getByRole('button', { name: 'Bring back' }).click();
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
  ok('separate window; the picture and the whole player can be hidden');

  // A window that comes up broken gives the picture back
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
  ok('a broken window gives the picture back');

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

  // Personal volume stays personal; the shared one reaches everyone
  await player(bob).getByLabel('Your volume').fill('0.2');
  await player(boss).getByLabel('For everyone').fill('40');
  assert.equal(await player(boss).getByLabel('Your volume').inputValue(), '0.7');
  await player(bob).getByRole('button', { name: 'Mute the media player for yourself' }).click();
  await player(boss).getByRole('button', { name: 'Mute the media player for yourself' }).waitFor();
  ok('volumes: personal and shared');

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

  await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Library' }).click();
  await dialog.locator('input[type=file]').setInputFiles(path.join(dir, 'song.mp3'));
  await dialog.getByText('Short song').waitFor();
  await dialog.getByRole('button', { name: 'Favorite: Short song' }).click();
  await dialog.locator('[aria-pressed=true]').waitFor();
  await dialog.getByRole('button', { name: 'Add Short song to the queue' }).click();
  await dialog.getByRole('tab', { name: 'Queue' }).click();
  await dialog.getByText('Short song').waitFor();
  await dialog.getByRole('button', { name: 'Save as playlist' }).click();
  await boss.getByRole('dialog').last().getByLabel('Name').fill('Evening');
  await boss.getByRole('dialog').last().getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.first().getByRole('tab', { name: 'Playlists' }).click();
  await dialog.first().getByRole('button', { name: /Evening.*Titles: 2/ }).waitFor();
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-lists.png') });
  await dialog.first().getByRole('button', { name: 'Close' }).last().click();
  await player(boss).getByRole('button', { name: 'Next', exact: true }).click();
  await player(boss).getByText('Short song').waitFor();
  await boss.locator('.media-stage').waitFor({ state: 'detached' });
  if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-audio.png') });
  await player(bob).getByText('Short song').waitFor();
  await flows(bob, 'audio');
  ok('upload, library, playlist, next');

  if (process.env.E2E_INTERNET) {
    const real = process.env.E2E_INTERNET === 'youtube';
    if (!real) for (const page of [boss, bob]) await page.context().route('https://www.youtube-nocookie.com/**', r => r.fulfill({ contentType: 'text/html', body: STAND_IN }));
    const clip = async (page: Page) => {
      const frame = page.frames().find(f => f.url().startsWith('https://www.youtube-nocookie.com/embed/'));
      return frame ? frame.evaluate(() => { const v = document.querySelector('video') ?? (window as any).standIn as HTMLVideoElement | undefined; return v && { at: v.currentTime, when: Date.now(), paused: v.paused, volume: v.volume, muted: v.muted }; }).catch(() => null) : null;
    };
    const apart = async () => {
      const [a, b] = await Promise.all([clip(boss), clip(bob)]);
      return a && b && !a.paused && !b.paused ? Math.abs((a.at - a.when / 1000) - (b.at - b.when / 1000)) : 99;
    };
    const together = async (what: string) => {
      await until(async () => await apart() < 0.5, `the same position after ${what}`, 30000);
      await delay(1500);
      console.log(`   ${what}: ${(await apart()).toFixed(2)} s apart`);
    };
    // A plugin of our own, or the one in PLAYER_PLUGIN
    const plugin = process.env.PLAYER_PLUGIN ?? path.join(dir, 'test.mumh5-player.js');
    if (!process.env.PLAYER_PLUGIN) writeFileSync(plugin, '/* mumh5-player-plugin { "api": 1, "id": "test", "name": "Test plugin", "version": "1.0", "unseen": true } */\nwindow.pluginAt = document.readyState + (document.body ? " late" : "");');
    writeFileSync(path.join(dir, 'broken.js'), 'nothing');
    await setting(boss, 'Chat and files', async d => {
      await d.getByLabel('Import player plugin file').setInputFiles(path.join(dir, 'broken.js'));
      await d.getByText('not a working player plugin').waitFor();
      await d.getByLabel('Import player plugin file').setInputFiles(plugin);
      await d.getByText(/installed\.$/).waitFor();
      assert.equal(await d.getByLabel('Use player plugins').isChecked(), true);
    });
    await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
    await dialog.getByLabel('Address', { exact: true }).fill('https://music.youtube.com/watch?v=J7p4bzqLvCw&si=test');
    await dialog.getByRole('button', { name: 'Play now' }).click();
    await dialog.getByText('Blinding Lights').waitFor();
    await dialog.getByRole('button', { name: 'Close' }).last().click();
    // YouTube is asked for nothing before each person agrees
    for (const page of [boss, bob]) {
      await page.getByRole('button', { name: 'Play from YouTube' }).waitFor();
      assert.equal(page.frames().some(f => /youtube/.test(f.url())), false, 'no frame before consent');
    }
    await boss.getByRole('button', { name: 'Play from YouTube' }).click();
    await until(async () => (await clip(boss))?.paused === false, 'the title at boss', 25000);
    if (!process.env.PLAYER_PLUGIN) {
      const ran = (page: Page) => page.frames().find(f => f.url().includes('/embed/'))!.evaluate(() => (window as any).pluginAt);
      assert.equal(await ran(boss), 'loading', 'the plugin ran before the page');
      assert.equal(await boss.evaluate(() => (window as any).pluginAt), undefined, 'and not in the app');
      // A YouTube video from the chat is another frame
      await boss.evaluate(() => { const f = document.createElement('iframe'); f.id = 'chat-video'; f.src = 'https://www.youtube-nocookie.com/embed/chatvideo01'; document.body.append(f); });
      const chat = await until(() => boss.frames().find(f => f.url().includes('chatvideo01')), 'the video from the chat');
      if (real) await delay(2000);
      else await chat.waitForFunction(() => !!(window as any).standIn);
      assert.equal(await chat.evaluate(() => (window as any).pluginAt), undefined, 'nor in a video from the chat');
      await boss.evaluate(() => document.getElementById('chat-video')!.remove());
    }
    await bob.getByRole('button', { name: 'Play from YouTube' }).click();
    await together('joining later');
    await player(bob).getByText(/3:2[12]/).waitFor(); // the length, learned from the players
    if (!real) {
    await player(boss).getByLabel('Position').fill('100');
    await until(async () => ((await clip(bob))?.at ?? 0) >= 99, 'the jump at bob', 20000);
    await until(async () => ((await clip(bob))?.at ?? 0) > 101 && ((await clip(boss))?.at ?? 0) > 101, 'both to play on after the jump', 25000);
    await together('a jump');
    }
    if (process.env.SHOTS_DIR) await boss.screenshot({ path: path.join(process.env.SHOTS_DIR, 'media-youtube.png') });
    await player(boss).getByRole('button', { name: 'Pause', exact: true }).click();
    await until(async () => (await clip(boss))?.paused && (await clip(bob))?.paused, 'the pause for both');
    await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
    await together('a pause');
    await player(bob).getByLabel('Your volume').fill('0.5');
    await until(async () => { const c = await clip(bob); return c && !c.muted && Math.abs((await clip(boss))!.volume - c.volume) > 0.01; }, 'a volume of their own');
    // The sound goes on when something else is shown, in the same frame
    // Without a plugin YouTube's player stays in sight, here although Bob had hidden the picture before
    await bob.locator('.youtube:not(.docked)').waitFor();
    assert.equal(await player(bob).getByRole('button', { name: /^(Hide|Show) the picture$/ }).count(), 0);
    await player(bob).getByRole('button', { name: /^Hide the media player/ }).click();
    await player(bob).waitFor({ state: 'detached' });
    await bob.locator('.youtube.docked:not(.unseen)').waitFor();
    await together('hiding the player');
    await bob.locator('.sidebar').getByTitle('Show the media player').click();
    await bob.locator('.youtube:not(.docked)').waitFor();
    // The boss has one that allows it
    await player(boss).getByRole('button', { name: 'Hide the picture' }).click();
    await boss.locator('.youtube.unseen').waitFor({ state: 'attached' });
    await together('hiding the picture with a plugin');
    await player(boss).getByRole('button', { name: /^Hide the media player/ }).click();
    await player(boss).waitFor({ state: 'detached' });
    await boss.locator('.youtube.unseen').waitFor({ state: 'attached' });
    await boss.locator('.sidebar').getByTitle('Show the media player').click();
    await player(boss).getByRole('button', { name: 'Show the picture' }).click();
    await boss.locator('.youtube:not(.docked)').waitFor();
    if (real) {
      // The real player: a click on the picture pauses it, and Bob is brought back
      for (const page of [boss, bob]) await page.locator('.youtube iframe').hover();
      await delay(500);
      if (process.env.SHOTS_DIR) for (const [i, page] of [boss, bob].entries()) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `media-youtube-${i ? 'bob' : 'boss'}.png`) });
      await bob.locator('.youtube iframe').click();
      await until(async () => (await clip(bob))?.paused, 'the pause at Bob', 5000);
      await until(async () => (await clip(bob))?.paused === false, 'Bob to go on', 8000);
      await together('a click on the picture');
      if (process.env.PLAYER_PLUGIN) {
        await boss.locator('.youtube iframe').click();
        for (let i = 0; i < 10; i++) { await delay(100); assert.equal((await clip(boss))?.paused, false, 'the plugin keeps clicks away'); }
      }
    }
    if (!real) {
      // YouTube's own controls are only Bob's, and do not take him away from the others for long
      const user = (what: object) => bob.frames().find(f => f.url().includes('/embed/'))!.evaluate(w => window.postMessage(JSON.stringify({ func: 'user', args: [w] }), '*'), what);
      const same = async (what: string) => { await delay(600); await together(what); assert.equal((await clip(boss))?.paused, false, 'the others go on'); };
      await bob.locator('.youtube iframe').click();
      await user({ pause: true });
      await same('a pause of his own');
      await user({ to: 20 });
      await same('a jump of his own');
      await user({ rate: 2 });
      await same('another speed');
      await bob.locator('.youtube iframe').click();
      await user({ video: 'somethingelse' });
      await same('another video');
      const loads = (page: Page) => page.frames().find(f => f.url().includes('/embed/'))!.evaluate(() => (window as any).loads ?? 0) as Promise<number>;
      // Ads: what the real player reports then is not known, so it is tried as loading and as another video
      // that plays, then as a pause and as a time that stands still. No ad is cut off or started anew, the
      // title is not given up, and both are in step afterwards.
      const cut = (page: Page) => page.frames().find(f => f.url().includes('/embed/'))!.evaluate(() => (window as any).cut ?? 0) as Promise<number>;
      const inFrame = (page: Page, func: string, arg: object) => page.frames().find(f => f.url().includes('/embed/'))!.evaluate(m => window.postMessage(m, '*'), JSON.stringify({ func, args: [arg] }));
      const count = [await loads(boss), await loads(bob)];
      for (const [a, b] of [[{ state: 3 }, { state: 1, video: 'anadvertise' }], [{ state: 2 }, { state: 1 }]]) {
        await delay(6000); // nobody was in the frame lately
        await inFrame(boss, 'ad', { ...a, ms: 9000 });
        await inFrame(bob, 'ad', { ...b, ms: 9000 });
        await delay(9500);
        assert.deepEqual([await cut(boss), await cut(bob)], [0, 0], `no ad is cut off: ${JSON.stringify([a, b])}`);
      }
      assert.deepEqual([await loads(boss), await loads(bob)], count, 'no new start during an ad');
      assert.equal(await player(bob).getByText('YouTube does not play this title for you').count(), 0);
      assert.ok(await player(bob).getByText(/3:2[12]/).count(), 'the length is not the one of the ad');
      await until(async () => (await clip(boss))?.paused === false && (await clip(bob))?.paused === false, 'both to go on after the ad');
      await delay(8000);
      await together('an ad');
      // Paused and gone on for everyone while Bob sees an ad
      await inFrame(bob, 'ad', { state: 1, ms: 9000 });
      await delay(1500);
      await player(boss).getByRole('button', { name: 'Pause', exact: true }).click();
      await delay(3000);
      await player(boss).getByRole('button', { name: 'Play', exact: true }).click();
      await delay(5000);
      assert.equal(await cut(bob), 0, 'a pause for everyone does not cut off an ad');
      await together('a pause during an ad');
      // Refused, then the same video queued again: another try
      const before = await loads(bob);
      await bob.frames().find(f => f.url().includes('/embed/'))!.evaluate(() => window.postMessage(JSON.stringify({ func: 'refuse' }), '*'));
      await player(bob).getByText('YouTube does not play this title for you').waitFor();
      await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
      await dialog.getByLabel('Address', { exact: true }).fill('https://www.youtube.com/watch?v=J7p4bzqLvCw');
      await dialog.getByRole('button', { name: 'Play now' }).click();
      await dialog.getByRole('button', { name: 'Close' }).last().click();
      await until(async () => await loads(bob) > before, 'another try with the same video');
      await together('the same video again');
      await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
      await together('the one before');
      // An ad before a title of unknown length, which runs and names its own: the title does not end by it
      for (const page of [boss, bob]) await inFrame(page, 'nextAd', { state: 1, runs: true, length: 7, ms: 8000 });
      await player(boss).getByRole('button', { name: 'Queue', exact: true }).click();
      await dialog.getByLabel('Address', { exact: true }).fill('https://www.youtube.com/watch?v=J7p4bzqLvCw');
      await dialog.getByRole('button', { name: 'Play now' }).click();
      await dialog.getByRole('button', { name: 'Close' }).last().click();
      await delay(3500);
      assert.equal(await player(bob).getByText(/^0:07$/).count(), 0, 'the length of the ad is not shown as the one of the title');
      await delay(8000);
      await player(bob).getByText(/3:2[12]/).waitFor();
      await together('an ad before a title');
      await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
      await together('the one before that');
      await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
      await together('the first one');
      // A live stream: back to its live position after a jump of his own and after a pause
      const head = () => bob.frames().find(f => f.url().includes('/embed/'))!.evaluate(() => (window as any).standIn.live?.head as boolean | undefined);
      await inFrame(bob, 'live', { head: false });
      await until(head, 'the live position after a jump', 8000);
      await inFrame(bob, 'live', { head: false });
      await bob.locator('.youtube iframe').click();
      await user({ pause: true });
      await until(async () => await head() && (await clip(bob))?.paused === false, 'the live position after a pause', 8000);
    }
    // Mixed queue: back to a file from the media server
    await player(boss).getByRole('button', { name: 'Previous', exact: true }).click();
    await player(bob).getByText('Short song').waitFor();
    await until(async () => !(await clip(bob)), 'the frame to go');
    await flows(bob, 'audio');
    ok('a title from YouTube Music, in step, between files');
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
  await boss.locator('.sidebar .channel, .sidebar').getByText('Root', { exact: true }).first().dblclick();
  await until(async () => (await received(boss)).audio === 0, 'the sound to end at boss');
  await flows(bob, 'audio');
  await row(boss).dblclick();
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
