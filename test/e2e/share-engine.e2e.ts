// The share engine and the share dialog in a real browser with a fake camera, on made-up sessions:
// what happens between servers, while something is still starting, and when there is no room.
// No Mumble server needed.
//   npm run test:e2e:share-engine
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const cacheDir = mkdtempSync(path.join(tmpdir(), 'mumh5-e2e-vite-'));
const vite = await createServer({ root, mode: 'web', cacheDir, logLevel: 'error',
  // The app's own copy of Svelte; a second one would not run the components' cleanup
  plugins: [{ name: 'e2e-svelte', resolveId: id => id === '/e2e-svelte.js' ? id : undefined, load: id => id === '/e2e-svelte.js' ? "export * from 'svelte'" : undefined }],
  server: { host: '127.0.0.1', port: 0, fs: { strict: false } } });
await vite.listen();
const address = vite.httpServer!.address() as { port: number };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

let failed = 0;
async function step(name: string, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  if (process.env.LOG) page.on('console', m => console.log('  [page]', m.text()));
  try {
    await context.route('**/blank.html', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }));
    // No gateway behind this page
    await context.route('**/api/**', r => r.fulfill({ status: 404, body: '' }));
    await page.goto(`http://127.0.0.1:${address.port}/blank.html`);
    await page.evaluate(async () => {
      const w = window as any;
      const load = (file: string) => import(file);
      w.share = (await load('/src/lib/share.svelte.ts')).share;
      w.store = (await load('/src/lib/settings.svelte.ts')).store;
      w.signal = await load('/src/core/share-signal.ts');
      // Mumpeer offered, so the connection setting counts
      (await load('/src/lib/web.svelte.ts')).proxyInfo.mumpeer = true;
      Object.assign(w.store.settings, { shareNoticeSeen: true, autoCameras: true, screenShareRoute: 'automatic' });
      w.sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
      // You are session 1; the others are in your channel
      w.server = (name: string, people = 3) => {
        const users = new Map(Array.from({ length: people }, (_, i) => [i + 1, { session: i + 1, channelId: 0, name: `${name}${i + 1}`, hash: '' }]));
        const sent: { to: number; type: number }[] = [];
        return {
          name, sent, sharing: {} as Record<number, string>, mumpeer: { capability: () => '' },
          setSharing(id: number, kind: string | false) { if (kind) this.sharing[id] = kind; else delete this.sharing[id]; },
          clearSharing() { this.sharing = {}; },
          client: { session: 1, serverVersionNum: 0x010500, users, self: users.get(1),
            sendPluginData: (to: number[], _id: string, data: Uint8Array) => { for (const id of to) sent.push({ to: id, type: data[0] }); } }
        };
      };
      w.receive = async (s: unknown, from: number, type: number, text?: string) => {
        for (const p of await w.signal.encodeShare(type, text)) await w.share.receive(s, from, w.signal.SHARE_DATA_ID, p);
        await w.sleep(50);
      };
      w.watches = () => w.share.watches.map((x: any) => `${x.host.name}:${x.session}:${x.kind}:${x.state}`);
      const media = navigator.mediaDevices, gum = media.getUserMedia.bind(media);
      // Every camera opened, and a gate that holds the opening back
      w.opened = [];
      w.gate = null;
      w.refuse = false;
      media.getUserMedia = async c => {
        await w.gate;
        if (w.refuse) throw new DOMException('gone', 'NotFoundError');
        const stream = await gum(c); w.opened.push(stream); return stream;
      };
      w.hold = () => { let go!: () => void; w.gate = new Promise<void>(r => { go = r; }); return () => { w.gate = null; go(); }; };
      w.on = () => w.opened.filter((s: MediaStream) => s.getTracks().some(t => t.readyState === 'live')).length;
      w.picture = () => {
        const canvas = document.createElement('canvas'); canvas.getContext('2d');
        return canvas.captureStream(5);
      };
      w.screen = (s: unknown) => { w.share.dialog = s; w.share.go(s, w.picture(), false, 'screen'); };
    });
    await run(page);
    console.log(`ok: ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAILED: ${name}\n  ${(e as Error).message.split('\n').slice(0, 12).join('\n  ')}`);
  } finally { await context.close(); }
}

await step('a camera on another server leaves what you watch alone', async page => {
  const seen = await page.evaluate(async () => {
    const { share, server, receive, watches, signal, sleep } = window as any;
    const a = server('A'), b = server('B');
    share.voiceMoved?.(a);
    await receive(a, 2, signal.SHARE.on, 'screen');
    await share.watch(a, 2);
    await receive(b, 3, signal.SHARE.on, 'camera');
    const other = watches();
    await receive(a, 3, signal.SHARE.on, 'camera');
    return { other, own: watches() };
  });
  assert.deepEqual(seen.other, ['A:2:screen:connecting']);
  assert.deepEqual(seen.own, ['A:2:screen:connecting', 'A:3:camera:connecting'], 'cameras where you talk still come on');
});

await step('cameras follow your voice to another server', async page => {
  const seen = await page.evaluate(async () => {
    const { share, server, receive, watches, signal, sleep } = window as any;
    const a = server('A'), b = server('B');
    share.voiceMoved(a);
    await receive(a, 2, signal.SHARE.on, 'camera');
    await receive(b, 3, signal.SHARE.on, 'camera');
    const before = watches();
    share.voiceMoved(b); await sleep(50);
    return { before, after: watches() };
  });
  assert.deepEqual(seen, { before: ['A:2:camera:connecting'], after: ['B:3:camera:connecting'] });
});

await step('the same session number on two servers is two people', async page => {
  const seen = await page.evaluate(async () => {
    const { share, server, watches } = window as any;
    const a = server('A'), b = server('B');
    a.sharing[2] = b.sharing[2] = 'screen';
    await share.watch(a, 2);
    await share.watch(b, 2);
    return watches();
  });
  assert.deepEqual(seen, ['B:2:screen:connecting']);
});

await step('a stream that failed gives up its place and can be tried again', async page => {
  const seen = await page.evaluate(async () => {
    const { share, server, watches, sleep, signal } = window as any;
    const a = server('A');
    a.sharing[2] = 'screen';
    await share.watch(a, 2); await sleep(50);
    // What the timer does when nothing came
    share.watchFailed(2); await sleep(50);
    const gone = { watches: watches(), left: a.sent.some((x: any) => x.type === signal.SHARE.leave) };
    a.sent.length = 0;
    await share.watch(a, 2); await sleep(50);
    return { gone, again: watches(), asked: a.sent.filter((x: any) => x.type === signal.SHARE.watch).length };
  });
  assert.deepEqual(seen, { gone: { watches: ['A:2:screen:failed'], left: true }, again: ['A:2:screen:connecting'], asked: 1 });
});

await step('the ninth viewer is told there is no room', async page => {
  const seen = await page.evaluate(async () => {
    const { share, server, receive, screen, signal, sleep } = window as any;
    const { SHARE } = signal;
    const a = server('A', 11);
    const viewer = async (id: number, camera: boolean) => receive(a, id, SHARE.watch, camera ? undefined
      : JSON.stringify({ v: 1, id: String(id).padStart(16, '0'), relay: '', only: false, direct: false }));
    screen(a);
    for (let id = 2; id <= 9; id++) await viewer(id, false);
    await sleep(300); a.sent.length = 0;
    await viewer(10, false);
    const flow = a.sent.filter((x: any) => x.to === 10).map((x: any) => x.type);
    share.stop();
    share.go(a, (window as any).picture(), false, 'camera');
    for (let id = 2; id <= 9; id++) await viewer(id, true);
    await sleep(300); a.sent.length = 0;
    await viewer(10, true);
    const bare = a.sent.filter((x: any) => x.to === 10).map((x: any) => x.type);
    // And the other side of it
    const b = server('B');
    share.stop(); share.voiceMoved(b);
    await receive(b, 2, SHARE.on, 'camera');
    await receive(b, 2, SHARE.full);
    return { flow, bare, state: share.watches[0]?.state, error: share.watches[0]?.error };
  });
  assert.deepEqual(seen, { flow: [8], bare: [9], state: 'failed', error: 'The stream has no room for more viewers.' });
});

await step('a camera keeps to a route chosen while it connects', async page => {
  const seen = await page.evaluate(async () => {
    const { share, store, server, receive, picture, signal, sleep } = window as any;
    const only: boolean[] = [], made: unknown[] = [];
    let go!: () => void;
    const first = new Promise<void>(r => { go = r; });
    share.rtcConfig = async (_route: string, relayOnly: boolean) => { if (only.push(relayOnly) === 1) await first; return { iceServers: [], iceTransportPolicy: relayOnly ? 'relay' : 'all' }; };
    const Real = RTCPeerConnection;
    (window as any).RTCPeerConnection = class extends Real { constructor(c: RTCConfiguration) { super(c); made.push(c.iceTransportPolicy); } };
    const a = server('A');
    share.go(a, picture(), false, 'camera');
    await receive(a, 2, signal.SHARE.watch);
    store.settings.screenShareRoute = 'relay-only';
    share.screenPolicyChanged();
    go(); await sleep(300);
    const sharer = [...made];
    // The same on the watching side, with an offer from someone
    share.stop(); made.length = only.length = 0;
    store.settings.screenShareRoute = 'automatic';
    const pc = new Real(); pc.addTransceiver('video'); const { sdp } = await pc.createOffer();
    const b = server('B'); b.sharing[2] = 'camera';
    await share.watch(b, 2);
    let late!: () => void;
    const second = new Promise<void>(r => { late = r; });
    share.rtcConfig = async (_route: string, relayOnly: boolean) => { if (only.push(relayOnly) === 1) await second; return { iceServers: [], iceTransportPolicy: relayOnly ? 'relay' : 'all' }; };
    await receive(b, 2, signal.SHARE.offer, sdp);
    store.settings.screenShareRoute = 'relay-only';
    share.screenPolicyChanged();
    late(); await sleep(300);
    return { sharer, viewer: made };
  });
  assert.deepEqual(seen, { sharer: ['relay'], viewer: ['relay'] });
});

await step('a camera switch that fails late does not stop the next share', async page => {
  const seen = await page.evaluate(async () => {
    const w = window as any, a = w.server('A');
    w.share.go(a, w.picture(), false, 'camera');
    const release = w.hold();
    const switching = w.share.useCamera('other');
    w.share.stop();
    w.screen(a);
    w.refuse = true; release();
    await switching;
    return { on: w.share.screenOn, error: w.share.error };
  });
  assert.deepEqual(seen, { on: true, error: '' });
});

const openDialog = (page: Page) => page.evaluate(async () => {
  const w = window as any;
  const { mount, unmount } = await import('/e2e-svelte.js' as string);
  const Dialog = (await import('/src/ui/ShareDialog.svelte' as string)).default;
  w.share.dialog = w.server('A');
  const shown = mount(Dialog, { target: document.getElementById('app')!, props: { onclose: () => { w.share.dialog = null; void unmount(shown); } } });
  w.release = w.hold();
});

await step('a dialog closed while the camera opens leaves no camera on', async page => {
  await openDialog(page);
  await page.getByRole('tab', { name: 'Camera' }).click();
  await page.keyboard.press('Escape');
  const seen = await page.evaluate(async () => { const w = window as any; w.release(); await w.sleep(700); return { opened: w.opened.length, on: w.on() }; });
  assert.deepEqual(seen, { opened: 1, on: 0 });
});

await step('a camera that comes up late is not offered as a screen', async page => {
  await openDialog(page);
  await page.getByRole('tab', { name: 'Camera' }).click();
  await page.getByRole('tab', { name: 'Screen or window' }).click();
  const on = await page.evaluate(async () => { const w = window as any; w.release(); await w.sleep(700); return { opened: w.opened.length, on: w.on() }; });
  assert.deepEqual(on, { opened: 1, on: 0 });
  assert.ok(await page.locator('footer .btn.primary').isDisabled(), 'nothing to start');
  // Asked for again, it works as before
  await page.getByRole('tab', { name: 'Camera' }).click();
  await page.locator('footer .btn.primary:not([disabled])').click();
  assert.equal(await page.evaluate(() => (window as any).share.cameraOn), true);
});

await browser.close();
await vite.close();
rmSync(cacheDir, { recursive: true, force: true });
if (failed) { console.log(`${failed} failed`); process.exit(1); }
process.exit(0);
