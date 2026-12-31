// Drives the browser build through the web proxy against a real Mumble server.
//   npm run build:web && MUMBLE_TEST_HOST=localhost:64739 npm run test:e2e:web
// The page runs in a plain Chromium window (Electron without the preload), served by the Rust gateway (test/e2e/gateway.ts).
import './english.ts';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { startGateway } from './gateway.ts';
import { mkdtempSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCodec } from '../../src/core/proto.ts';
import { decodeVoice, encodeVoice, type VoicePacket } from '../../src/core/voice-packet.ts';
import { readFileSync } from 'node:fs';
import { instantiateOpus, WasmDecoder } from '../../src/lib/audio/opus-wasm.ts';
import { MumbleClient } from '../../src/core/client.ts';
import type { Transport } from '../../src/core/transport.ts';
import { openTls } from '../../electron/tls-transport.ts';
import { generateIdentity } from '../../electron/identity.ts';
import { FILE, FILE_DATA_ID, takeFiles, encodeFileSignal, isPiece, parsePiece, decode15, pieceCount, pieceSize } from '../../src/core/file-transfer.ts';
import { attach } from './attach.ts';

const target = process.env.MUMBLE_TEST_HOST;
if (!target) {
  console.log('MUMBLE_TEST_HOST not set, skipping');
  process.exit(0);
}
const [host, port] = target.split(':');
const root = path.resolve(import.meta.dirname, '../..');

function headless(username: string): Promise<MumbleClient> {
  const id = generateIdentity(username);
  const client = new MumbleClient(createCodec());
  const t: Transport = { onData: null, onClose: null, send: b => conn.send(b), close: () => conn.close() };
  const conn = openTls(host, Number(port), id.certPem, id.keyPem, {
    onSecure: () => {}, onData: c => t.onData?.(c), onClose: r => t.onClose?.(r)
  });
  client.connect(t, { username, os: 'test' });
  return new Promise((res, rej) => { client.on('synced', () => res(client)); client.on('close', rej); });
}

function within<T>(p: Promise<T>, label: string, ms = 10000): Promise<T> {
  // Cleared afterwards: a timer left running keeps the process open once the test is over
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new Error(`Timed out waiting for: ${label}`)), ms); })])
    .finally(() => clearTimeout(timer));
}

// The gateway, as it would be deployed: one allowed server, serving dist-web
const proxyPort = 18000 + Math.floor(Math.random() * 1000);
const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
const { process: proxy } = await within(startGateway({
  ...env, MUMH5_PORT: String(proxyPort), MUMH5_SERVERS: `${target}=Test Server`, MUMH5_DEFAULT_SERVER: target, MUMH5_STUN_PORT: String(proxyPort + 1000), MUMH5_STUN_BIND: '127.0.0.1',
  // Everything is on this machine. The relay announces loopback and may always reach its own
  // address; MUMH5_ALLOW_PRIVATE does not open it to other private peers (it did in the Node proxy)
  MUMH5_ALLOW_PRIVATE: '1', MUMH5_TURN_IP: '127.0.0.1'
}), 'gateway start', 600000);

const downloads = mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-dl-'));
const browser = () => electron.launch({
  executablePath: electronPath as unknown as string,
  args: [path.join(root, 'test/e2e/web-shell.cjs'), `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-'))}`, '--ozone-platform=x11',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output'],
  env: { ...env, MUMH5_WEB_URL: `http://127.0.0.1:${proxyPort}/`, MUMH5_DOWNLOADS: downloads } as Record<string, string>
});
const app = await browser();
let second: Awaited<ReturnType<typeof browser>> | null = null;
const bob = await headless('bob');
const name = `webalice${Date.now() % 100000}`;
try {
  const page = await app.firstWindow();
  page.on('console', m => { if (m.type() === 'error') console.log('[page]', m.text()); });
  await page.setViewportSize({ width: 1280, height: 800 });
  // Settings in the page, where the steps look for it, not in a window of its own
  await page.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  assert.equal(await page.evaluate(() => 'mumh5Native' in window), false, 'no desktop API in the page');

  // Identity: created through the proxy, kept in the browser
  await page.getByRole('dialog', { name: 'Set up your identity' }).waitFor();
  await page.getByText(/passed to the proxy at/).waitFor();
  await page.getByRole('button', { name: /Create a new identity/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('alice');
  await page.getByText('Advanced', { exact: true }).click();
  await page.getByLabel('Key size').selectOption('3072');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('dialog', { name: 'Identity ready' }).waitFor({ state: 'detached' });
  // The steps below use the server list directly
  await page.getByRole('button', { name: 'Show servers' }).click();
  // Backup, from Settings: downloaded as a .p12 file
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Identities' }).click();
  await page.getByRole('button', { name: 'Back up', exact: true }).click();
  await page.getByLabel('Password for the backup file').fill('backup-pass');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByText(/^Saved to .*alice\.p12/).waitFor();
  await page.getByRole('button', { name: 'View certificate' }).click();
  const viewer = page.getByRole('dialog', { name: 'Certificate: alice' });
  assert.deepEqual(await viewer.locator('dl').first().locator('dt, dd').allTextContents(), ['Common name', 'alice']);
  await viewer.locator('footer').getByRole('button', { name: 'Close', exact: true }).click();
  const saved = path.join(downloads, 'alice.p12');
  for (let i = 0; i < 50 && !existsSync(saved + '.done'); i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(existsSync(saved + '.done') && statSync(saved).size > 1000, 'backup file downloaded');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  // Written for the Modern layout; Stacked is the default
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'Modern' }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('mumh5.identities')!));
  assert.equal(stored.identities.length, 1);
  assert.deepEqual([stored.identities[0].cert.subject, stored.identities[0].cert.keyBits], ['CN=alice', 3072]);
  const years = (Date.parse(stored.identities[0].cert.validTo) - Date.now()) / (365.25 * 86400000);
  assert.ok(Math.abs(years - 20) < 0.1, `valid for ${years} years`);
  assert.equal(stored.setupDone, true);
  console.log('ok: identity created through the proxy and backed up');

  // Desktop-only features are not offered
  assert.equal(await page.getByTitle('Browse public servers').count(), 0);
  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Chat and files' }).click();
  assert.ok(await page.getByLabel('Link previews').locator('option[value=direct]').isDisabled());
  await page.getByRole('tab', { name: 'Identities' }).click();
  await page.getByText('alice', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  console.log('ok: public list and direct previews are desktop only');

  // The site's default server (MUMH5_DEFAULT_SERVER) is saved already; the first connect asks for a
  // name in the connect dialog, which offers the proxy's servers
  await page.locator('li.server', { hasText: 'Test Server' }).getByRole('button', { name: 'Connect', exact: true }).click();
  const pick = page.getByLabel('Server', { exact: true });
  await pick.waitFor();
  await page.waitForFunction(v => (document.getElementById('c-host') as HTMLSelectElement)?.value === v, `${host}:${port}`);
  assert.equal(await page.getByLabel('Label').inputValue(), 'Test Server');
  await page.getByLabel('Username').fill(name);
  await page.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/Connected/).first().waitFor();
  await page.locator('.sidebar').getByText('bob').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mumh5.servers')!).length), 1, 'the default server was added once');
  console.log('ok: default server saved, connected through the proxy, sees bob');

  // Text both ways
  const got = new Promise<string>(res => bob.on('text', m => res(m.html)));
  await page.getByLabel('Message').fill('hello from the browser');
  await page.keyboard.press('Enter');
  assert.match(await within(got, 'text from the page'), /hello from the browser/);
  bob.sendText({ channels: [0] }, 'hello browser');
  await page.locator('.msg', { hasText: 'hello browser' }).waitFor();
  console.log('ok: text in both directions');

  // A file from the page, in pieces through the proxy and the server
  const data = Buffer.alloc(400_000);
  for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
  const announced = new Promise<string>(res => bob.on('text', m => { if (m.html.includes('<!--mumh5:file:')) res(m.html); }));
  await attach(page.locator('.chat .composer input[type=file]').first(), { name: 'page.bin', mimeType: 'application/octet-stream', buffer: data });
  const [f] = takeFiles(await within(announced, 'file announcement')).files;
  const count = pieceCount(f.meta);
  const parts: Buffer[] = [];
  const pieces = new Promise<void>(res => bob.on('text', m => {
    if (!isPiece(m.html)) return;
    const p = parsePiece(m.html)!;
    parts[p.index] = Buffer.from(decode15(p.payload, pieceSize(f.meta, p.index))!);
    if (parts.filter(Boolean).length === count) res();
  }));
  const pageSession = [...bob.users.values()].find(u => u.name === name)!.session;
  for (const packet of await encodeFileSignal(FILE.want, { i: f.meta.i, r: [[0, count]] })) bob.sendPluginData([pageSession], FILE_DATA_ID, packet);
  await within(pieces, 'file pieces', 20000);
  assert.ok(Buffer.concat(parts).equals(data));
  console.log(`ok: a file from the page arrives through the proxy (${count} pieces)`);

  // Voice goes through the TCP tunnel
  const session = () => [...bob.users.values()].find(u => u.name === name)!.session;
  const stream = new Promise<VoicePacket[]>(res => {
    const packets: VoicePacket[] = [];
    const off = bob.on('voice', raw => {
      const p = decodeVoice(raw);
      if (!p || p.session !== session()) return;
      packets.push(p);
      if (packets.length >= 20) { off(); res(packets); }
    });
  });
  await page.getByTitle('Settings').click();
  await page.getByRole('radio', { name: /Always on/ }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const packets = await within(stream, 'voice packets from the page', 20000);
  assert.ok(packets.every(p => p.opus.length > 0));
  console.log(`ok: page sends Opus voice through the proxy (${packets[0].opus.length} bytes per packet)`);

  await page.locator('.me').getByRole('button', { name: 'Server information' }).click();
  await page.getByRole('dialog', { name: 'Server information' }).getByText('Through the TCP connection').waitFor();
  // The proxy runs its relay, so it keeps mumpeer links for the page and the row shows
  await page.getByRole('dialog', { name: 'Server information' }).getByText('Mumpeer relay').waitFor();
  await page.getByRole('dialog', { name: 'Server information' }).getByRole('button', { name: 'Close', exact: true }).last().click();
  console.log('ok: server information shows voice over TCP and the mumpeer relay row');

  await page.getByTitle('Settings').click();
  await page.getByRole('tab', { name: 'Screen sharing' }).click();
  await page.getByLabel('Screen sharing connection').waitFor();
  await page.getByText(/The site you are on keeps the link to the relay/).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  console.log('ok: the screen sharing connection setting is offered in the browser');

  // Own information: with the proxy on this machine the server sees our own address, shown as such
  await page.locator('.sidebar .row.user.self').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Information' }).click();
  const own = page.getByRole('dialog', { name: /^Information:/ });
  await own.getByText('Address', { exact: true }).waitFor();
  assert.equal(await own.getByText('Seen by the server').count(), 0);
  // The server only knows the ping the page reports, with the ping after the one it measured
  await own.getByText(/^\d+\.\d ms/).first().waitFor({ timeout: 15000 });
  await own.getByText(/uses TCP for voice/).waitFor();
  assert.equal(await own.locator('table').count(), 0, 'no packet counts over TCP');
  await own.getByRole('button', { name: 'Close', exact: true }).last().click();
  console.log('ok: own information shows the address the server sees and the ping, and that voice over TCP has no loss to count');

  // The identity survives a reload and the server recognizes the same certificate
  const hash = () => [...bob.users.values()].find(u => u.name === name)?.hash;
  const before = hash();
  assert.ok(before, 'bob sees the certificate hash');
  // Marked to connect at start: after the reload it connects without a click
  await page.locator('.rail .tile[aria-label^="Test Server"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit...' }).click();
  await page.getByLabel('Connect when mumh5 starts').check();
  await page.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/Connected/).first().waitFor();
  await page.reload();
  await page.getByText(/Connected/).first().waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mumh5.servers')!).length), 1, 'the default server is not added again');
  const deadline = Date.now() + 5000;
  while (hash() !== before && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
  assert.equal(hash(), before, 'same certificate after a reload');
  console.log('ok: identity kept across a reload, connected at start');

  // Installable: a manifest with the install icons, and a service worker holding every file of the build
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href;
    const res = await fetch(href);
    const m = await res.json();
    const loads = await Promise.all(m.icons.map(async (i: any) => (await fetch(new URL(i.src, href))).ok));
    return { type: res.headers.get('content-type'), display: m.display, icons: m.icons.map((i: any) => `${i.sizes} ${i.purpose}`), loads };
  });
  assert.equal(manifest.type, 'application/manifest+json');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons, ['192x192 any', '512x512 any', '512x512 maskable']);
  assert.ok(manifest.loads.every(Boolean), 'every install icon loads');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
  const cached = await page.evaluate(async () => {
    const key = (await caches.keys()).find(k => k.startsWith('mumh5-'))!;
    return (await (await caches.open(key)).keys()).map(r => new URL(r.url).pathname);
  });
  assert.ok(cached.includes('/') && cached.includes('/manifest.webmanifest') && cached.some(u => u.endsWith('.wasm')), 'the build is cached');
  assert.ok(!cached.some(u => u.startsWith('/api/')), 'nothing from the API is cached');
  console.log(`ok: installable, the service worker keeps ${cached.length} files`);

  // Update check: the site now serves another build than the page runs (as after a redeploy).
  // Written to disk because the service worker's requests bypass Playwright routes.
  const versionFile = path.join(root, 'dist-web/version.json');
  const deployed = readFileSync(versionFile, 'utf8');
  const runs = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="mumh5-build"]')!.content);
  assert.equal(JSON.parse(deployed).build, runs, 'the page runs the build the site serves');
  const redeploy = (build: string) => writeFileSync(versionFile, JSON.stringify({ ...JSON.parse(deployed), build }));
  const checkNow = async (status: string) => {
    await page.getByTitle('Settings').click();
    await page.getByRole('tab', { name: 'About' }).click();
    assert.ok(await page.getByRole('checkbox', { name: 'Check for updates' }).isChecked());
    await page.getByRole('button', { name: 'Check now' }).click();
    await page.getByRole('status').filter({ hasText: status }).waitFor();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
  };
  const updateBar = page.locator('.update-bar');
  try {
    await checkNow('Up to date');
    redeploy('feedfacecafe');
    await checkNow('This site has a newer version.');
    await updateBar.getByText('This site has a newer version of mumh5.').waitFor();
    // The bar is the whole story here: no update button in the server list, no marker for it
    assert.equal(await page.locator('.rail .update, .server-btn.update, .menu.update').count(), 0);
    await updateBar.getByRole('button', { name: 'Not now' }).click();
    await updateBar.waitFor({ state: 'detached' });
    // Dismissed for that build only
    redeploy('deadbeef0042');
    await checkNow('This site has a newer version.');
    await updateBar.waitFor();
  } finally {
    writeFileSync(versionFile, deployed);
  }
  // Reload loads the page again, which runs what the site serves, and reconnects
  await Promise.all([page.waitForEvent('load'), updateBar.getByRole('button', { name: 'Reload' }).click()]);
  await page.getByText(/Connected/).first().waitFor();
  await checkNow('Up to date');
  assert.equal(await updateBar.count(), 0);
  console.log('ok: update check sees another build on the site, Reload loads it');

  // Screen sharing between two browsers: the proxy's own STUN is used without any setting
  assert.equal((await (await fetch(`http://127.0.0.1:${proxyPort}/api/config`)).json()).stun, proxyPort + 1000);
  second = await browser();
  const page2 = await second.firstWindow();
  page2.on('console', m => { if (m.type() === 'error') console.log('[page2]', m.text()); });
  await page2.setViewportSize({ width: 1280, height: 800 });
  await page2.evaluate(() => localStorage.setItem('mumh5.settingsInline', '1'));
  await page2.getByRole('button', { name: /Create a new identity/ }).click();
  const carol = `webcarol${Date.now() % 100000}`;
  // This browser is made to use the built-in Opus codec, as one without WebCodecs audio would
  await page2.evaluate(() => localStorage.setItem('mumh5.forceWasmOpus', '1'));
  await page2.getByLabel('Name', { exact: true }).fill(carol);
  await page2.getByRole('button', { name: 'Create', exact: true }).click();
  await page2.getByRole('button', { name: 'Done' }).click();
  // A removed default server stays removed
  await page2.waitForFunction(() => localStorage.getItem('mumh5.defaultServer'));
  await page2.evaluate(() => localStorage.setItem('mumh5.servers', '[]'));
  await page2.reload();
  await page2.getByText('No saved servers yet.').waitFor();
  await page2.waitForTimeout(1000);
  assert.equal(await page2.evaluate(() => localStorage.getItem('mumh5.servers')), '[]');
  await page2.getByRole('button', { name: 'Show servers' }).click();
  await page2.getByTitle('Add a server').click();
  await page2.locator('.modal footer').getByRole('button', { name: 'Connect', exact: true }).click();
  await page2.getByText(/Connected/).first().waitFor();

  // Talking with the built-in codec: its packets are real Opus, checked by decoding them here
  const carolSession = () => [...bob.users.values()].find(u => u.name === carol)!.session;
  const carolVoice = new Promise<VoicePacket[]>(res => {
    const packets: VoicePacket[] = [];
    const off = bob.on('voice', raw => {
      const p = decodeVoice(raw);
      if (!p || p.session !== carolSession() || !p.opus.length) return;
      packets.push(p);
      if (packets.length >= 100) { off(); res(packets); }
    });
  });
  await page2.getByTitle('Settings').click();
  await page2.getByRole('radio', { name: /Always on/ }).click();
  await page2.getByRole('button', { name: 'Done', exact: true }).click();
  const fromCarol = await within(carolVoice, 'voice from the built-in codec', 20000);
  const opus = await instantiateOpus(readFileSync(path.join(root, 'node_modules/@evan/opus/wasm/opus.wasm')));
  const check = new WasmDecoder(opus);
  const decoded = fromCarol.map(p => check.decode(p.opus));
  assert.ok(decoded.every(pcm => pcm && pcm.length === 960), 'every packet is 20 ms of decodable Opus');
  assert.ok(decoded.some(pcm => pcm!.some(v => Math.abs(v) > 0.01)), 'and carries the test tone, not silence');
  // Hearing: her own packets sent back as bob light him up, and no codec error shows
  const back = fromCarol.map((p, i) => encodeVoice({ target: 0, frame: 9000 + i * 2, opus: p.opus, last: i === fromCarol.length - 1 }, bob.protobufVoice));
  const pump = setInterval(() => { const pk = back.shift(); if (pk) bob.sendVoiceTunnel(pk); }, 20);
  await page2.locator('.sidebar .row.user', { hasText: 'bob' }).locator('.label.talking').waitFor({ timeout: 5000 });
  clearInterval(pump);
  assert.equal(await page2.getByText('Voice is not working').count(), 0);
  console.log(`ok: voice with the built-in Opus codec (${fromCarol[0].opus.length} bytes per packet)`);

  // The strong noise filter is a choice here: loaded from this site only, the engine compressed,
  // and kept out of the offline cache
  const filterAsked: string[] = [];
  const onFilterRequest = (r: { url(): string }) => { if (/\/assets\/(df-|DeepFilterNet3)/.test(r.url())) filterAsked.push(r.url()); };
  page.on('request', onFilterRequest);
  await page.getByTitle('Settings').click();
  assert.equal(await page.locator('#v-noise').inputValue(), 'browser');
  await page.locator('#v-noise').selectOption('deepfilter');
  await page.locator('[data-denoise="on"]').waitFor({ timeout: 60000 });
  await page.locator('#v-noise').selectOption('browser');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  page.off('request', onFilterRequest);
  const site = new URL(page.url()).origin;
  assert.equal(new Set(filterAsked).size, 2, 'the engine and the model');
  assert.ok(filterAsked.every(u => u.startsWith(`${site}/`)), 'from this site only');
  const engine = await fetch(filterAsked.find(u => u.endsWith('.wasm'))!, { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(engine.headers.get('content-encoding'), 'br');
  assert.ok(WebAssembly.validate(await engine.arrayBuffer()), 'decompresses to valid wasm');
  const worker = await (await fetch(`${site}/sw.js`)).text();
  assert.ok(!/df-[^"]*\.wasm|DeepFilterNet3/.test(worker), 'not in the offline cache');
  console.log('ok: DeepFilterNet in the browser');

  await page.locator('.me').getByRole('button', { name: 'Share your screen' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share your screen' });
  await dialog.getByRole('button', { name: 'Choose a screen or window...' }).click();
  await page.waitForFunction(() => (document.querySelector('.preview video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 60000 });
  await dialog.getByRole('button', { name: 'Start sharing' }).click();
  await page.locator('.stage .status', { hasText: '0 watching' }).waitFor();
  // The viewer is limited to what a browser without direct UDP has (Vanadium's default): only
  // the proxy's relay, reached over TCP
  await page2.evaluate(() => localStorage.setItem('mumh5.iceDebug', 'relay-tcp'));
  // Tiles for other people's streams are part of the Modern layout (stacked shows only a picture)
  await page2.getByTitle('Settings').click();
  await page2.getByRole('tab', { name: 'Appearance' }).click();
  await page2.getByRole('radio', { name: 'Modern' }).click();
  await page2.getByRole('button', { name: 'Done', exact: true }).click();
  await page2.locator('.stage .tile', { hasText: name }).click();
  await page2.getByRole('button', { name: 'Continue' }).click();
  await page2.waitForFunction(() => (document.querySelector('.spot .pic > video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 30000 });
  await page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  // Phone-sized window: the picture still has room and frames
  await page2.setViewportSize({ width: 390, height: 780 });
  await page2.waitForFunction(() => {
    const v = document.querySelector('.spot .pic > video') as HTMLVideoElement | null;
    return !!v && v.videoWidth > 0 && !v.paused && v.getBoundingClientRect().height > 100 && v.getBoundingClientRect().width > 300;
  }, null, { timeout: 15000 });
  if (process.env.SHOTS_DIR) await page2.screenshot({ path: `${process.env.SHOTS_DIR}/phone.png` });
  // The statistics confirm which way the stream came
  await page2.setViewportSize({ width: 1280, height: 800 });
  await page2.locator('.spot .pic > video').click({ button: 'right' });
  await page2.getByRole('menuitem', { name: 'Stats for nerds' }).click();
  const stats = page2.getByRole('status', { name: 'Stream statistics' });
  await stats.getByText(/^(direct|relayed)/).first().waitFor({ timeout: 8000 });
  const route = (await stats.innerText()).replace(/\n+/g, ' | ');
  assert.match(route, /relayed \(TURN\), reached over TCP/, route);
  assert.match(route, /0 direct, 0 through STUN, [1-9]\d* relayed/, route);
  await stats.getByText(/^\d+ kbit\/s$/).first().waitFor({ timeout: 8000 });
  console.log('ok: screen sharing to a browser without direct UDP, through the relay over TCP');

  // A camera instead, still watched through the relay over TCP
  await page.locator('.me').getByRole('button', { name: 'Stop sharing your screen' }).click();
  await page2.getByRole('region', { name: 'Screen share' }).waitFor({ state: 'detached' });
  await page.locator('.me').getByRole('button', { name: 'Share your screen or camera' }).click();
  await dialog.getByRole('tab', { name: 'Camera' }).click();
  await page.waitForFunction(() => (document.querySelector('.preview video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 30000 });
  await dialog.getByRole('button', { name: 'Start sharing' }).click();
  await page2.locator('.sidebar').getByRole('button', { name: `Watch the camera of ${name}`, exact: true }).click();
  await page2.waitForFunction(() => (document.querySelector('.stage .tile video') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 30000 });
  await page.locator('.stage .status', { hasText: '1 watching' }).waitFor();
  console.log('ok: camera shared between two browsers, shown in the tile, through the relay');

  // With the proxy gone the page still opens, from the service worker
  const exited = new Promise(r => proxy.once('exit', r));
  proxy.kill();
  await exited;
  await page.reload();
  await page.locator('.rail').waitFor();
  console.log('ok: opens without the proxy');

  console.log('WEB E2E PASSED');
} finally {
  bob.disconnect();
  await app.close().catch(() => {});
  await second?.close().catch(() => {});
  proxy.kill();
}
