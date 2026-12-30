// The voice engine in a real browser with a fake microphone: devices that come and go, starts and
// stops that overlap, lost packets. No Mumble server and no speakers; the page loads the sources.
//   npm run test:e2e:voice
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
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-audio-output', '--autoplay-policy=no-user-gesture-required'] });

let failed = 0;
const only = process.env.ONLY;
// The steps wait fixed times for voice, so a few at a time: all at once, a slow machine is late for
// every one of them. The first runs alone, while Vite compiles the engine.
const AT_ONCE = 3;
let running = 0, warm = false;
const waiting: (() => void)[] = [];
const next = () => { while (waiting.length && running < (warm ? AT_ONCE : 1)) { running++; waiting.shift()!(); } };
async function step(name: string, run: (page: Page) => Promise<void>): Promise<void> {
  if (only && !name.includes(only)) return;
  await new Promise<void>(go => { waiting.push(go); next(); });
  try { await runStep(name, run); } finally { running--; warm = true; next(); }
}
async function runStep(name: string, run: (page: Page) => Promise<void>): Promise<void> {
  // A fresh context each time: the engine keeps its settings in localStorage
  const context = await browser.newContext({ permissions: ['microphone'], locale: 'en-US' });
  const page = await context.newPage();
  if (process.env.LOG) page.on('console', m => console.log('  [page]', m.text()));
  try {
    await context.route('**/blank.html', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }));
    await page.goto(`http://127.0.0.1:${address.port}/blank.html`);
    await page.evaluate(async () => {
      const w = window as any;
      w.contexts = [];
      const Real = AudioContext;
      w.AudioContext = class extends Real { constructor(o?: AudioContextOptions) { super(o); w.contexts.push(this); } };
      w.sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
      w.voice = (await import('/src/lib/audio/voice.svelte.ts' as string)).voice;
      w.voice.update({ noiseSuppression: false, mode: 'continuous' });
      w.client = () => ({
        session: 1, synced: true, maxBandwidth: 0, protobufVoice: true, users: new Map([[2, { session: 2, hash: 'h', name: 'bob' }]]), sent: 0,
        self: { session: 1, channelId: 0, name: 'me', hash: 'm', selfMute: false, mute: false, suppress: false, selfDeaf: false, deaf: false },
        handlers: {} as Record<string, (x: unknown) => void>,
        on(ev: string, fn: (x: unknown) => void) { this.handlers[ev] = fn; return () => {}; },
        sendVoice() { this.sent++; }
      });
      // A chosen device that can be unplugged: "usb" stands for the fake microphone and output
      w.plugged = true;
      const media = navigator.mediaDevices, gum = media.getUserMedia.bind(media), list = media.enumerateDevices.bind(media);
      w.asked = [];
      media.getUserMedia = async c => {
        const audio = c!.audio as MediaTrackConstraints, id = (audio.deviceId as ConstrainDOMStringParameters)?.exact;
        w.asked.push(id ?? 'default');
        if (id === 'usb' && !w.plugged) throw new DOMException('', 'OverconstrainedError');
        w.stream = await gum({ audio: { ...audio, deviceId: undefined } });
        if (id === 'usb') for (const t of w.stream.getAudioTracks()) t.getSettings = () => ({ deviceId: 'usb' });
        return w.stream;
      };
      media.enumerateDevices = async () => [...await list(), ...(w.plugged ? ['audioinput', 'audiooutput'].map(kind =>
        ({ kind, deviceId: 'usb', label: 'USB', groupId: '', toJSON() {} }) as MediaDeviceInfo) : [])];
      w.sinks = [];
      (AudioContext.prototype as any).setSinkId = async (id: string) => {
        if (id === 'usb' && !w.plugged) throw new DOMException('not found', 'NotFoundError');
        w.sinks.push(id);
      };
      w.plug = (on: boolean) => { w.plugged = on; media.dispatchEvent(new Event('devicechange')); };
    });
    await run(page);
    console.log(`ok: ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAILED: ${name}\n  ${(e as Error).message.split('\n').slice(0, 12).join('\n  ')}`);
  } finally { await context.close(); }
}
const state = () => {
  const { voice, contexts } = window as any;
  return { running: voice.running, micOpen: voice.micOpen, contexts: contexts.filter((c: AudioContext) => c.state !== 'closed').length, error: voice.error };
};

await Promise.all([
  step('leaving while voice starts closes the microphone', async page => {
    await page.evaluate(async () => { const { voice, client, sleep } = window as any; voice.attach(client()); voice.detach(); await sleep(1500); });
    assert.deepEqual(await page.evaluate(state), { running: false, micOpen: false, contexts: 0, error: '' });
  }),
  step('a noise gate that gives exact silence between sentences is not a fault', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      // Stands for a headset or driver with a gate: a tone while "talking", exact zeros otherwise
      const ctx = new AudioContext(), tone = new OscillatorNode(ctx), gate = new GainNode(ctx, { gain: 0 });
      tone.connect(gate); tone.start();
      let opened = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        opened++;
        const out = ctx.createMediaStreamDestination(); gate.connect(out);
        // Else each one has an id of its own, as another device would
        out.stream.getAudioTracks()[0].getSettings = () => ({ deviceId: 'default' });
        return out.stream;
      };
      v.attach(w.client()); await w.sleep(18_000);
      const quiet = { error: v.error, note: !!v.micNote };
      gate.gain.value = 0.3; await w.sleep(2000);
      const talking = { error: v.error, note: !!v.micNote }, before = opened, engine = v.ctx;
      gate.gain.value = 0; await w.sleep(8000);
      return { quiet, talking, later: { error: v.error, reopened: opened - before, sameEngine: v.ctx === engine } };
    });
    assert.deepEqual(seen, { quiet: { error: '', note: true }, talking: { error: '', note: false }, later: { error: '', reopened: 0, sameEngine: true } });
  }),
  step('two starts at once make one engine', async page => {
    await page.evaluate(async () => { const { voice, sleep } = window as any; voice.start(); voice.start(); await sleep(1500); });
    assert.deepEqual(await page.evaluate(state), { running: true, micOpen: true, contexts: 1, error: '' });
  }),
  step('moving voice while it starts, any moment', async page => {
    for (const gap of [0, 1, 5, 20, 60]) {
      const sent = await page.evaluate(async gap => {
        const { voice, client, sleep } = window as any;
        const next = client();
        voice.attach(client()); await sleep(gap); voice.detach(); voice.stop(); voice.attach(next); await sleep(1200);
        return next.sent;
      }, gap);
      assert.ok(sent > 10, `sends after a gap of ${gap} ms (${sent})`);
      assert.deepEqual(await page.evaluate(state), { running: true, micOpen: true, contexts: 1, error: '' });
      await page.evaluate(async () => { const { voice, sleep } = window as any; voice.detach(); await sleep(200); });
    }
  }),
  step('closing Voice settings keeps voice on another server', async page => {
    const sent = await page.evaluate(async () => {
      const w = window as any, c = w.client();
      w.voice.attach(c); await w.sleep(1000);
      const { mount, unmount } = await import('/e2e-svelte.js' as string);
      const Settings = (await import('/src/ui/VoiceSettings.svelte' as string)).default;
      const shown = mount(Settings, { target: document.getElementById('app')! });
      await w.sleep(300); await unmount(shown); await w.sleep(300);
      const before = c.sent; await w.sleep(700); return c.sent - before;
    });
    assert.ok(sent > 10, `still sending (${sent})`);
  }),
  step('an unplugged microphone falls back to the default and comes back', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, c = w.client(), v = w.voice;
      v.update({ inputDevice: 'usb' }); v.attach(c); await w.sleep(1000);
      const flowing = async () => { const n = c.sent; await w.sleep(500); return c.sent - n > 5; };
      const first = await flowing();
      w.plug(false); await w.sleep(700);
      const unplugged = { flows: await flowing(), asked: w.asked.at(-1), error: v.error };
      w.plug(true); await w.sleep(700);
      return { first, unplugged, back: { flows: await flowing(), asked: w.asked.at(-1) }, chosen: v.settings.inputDevice };
    });
    assert.deepEqual(seen, { first: true, unplugged: { flows: true, asked: 'default', error: '' }, back: { flows: true, asked: 'usb' }, chosen: 'usb' });
  }),
  // Both seen with real devices in a virtual machine (Chromium on PipeWire)
  step('devices that come back without an event are found', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      v.update({ inputDevice: 'usb', outputDevice: 'usb' }); v.attach(w.client()); await w.sleep(1000);
      w.plug(false); await w.sleep(700);
      const gone = [w.asked.at(-1), w.sinks.at(-1)];
      w.plugged = true; await w.sleep(4000);
      return { gone, back: [w.asked.at(-1), w.sinks.at(-1)] };
    });
    assert.deepEqual(seen, { gone: ['default', ''], back: ['usb', 'usb'] });
  }),
  step('voice goes on when losing the output suspended the audio', async page => {
    const sent = await page.evaluate(async () => {
      const w = window as any, c = w.client();
      w.voice.attach(c); await w.sleep(1000);
      await w.contexts.at(-1).suspend(); await w.sleep(1500);
      const n = c.sent; await w.sleep(500); return c.sent - n;
    });
    assert.ok(sent > 10, `sends again (${sent})`);
  }),
  // A browser may leave a request for the microphone unanswered while the page is hidden, so one given
  // back when the connection drops would leave you hearing everyone and nobody hearing you
  ...[false, true].map(muted => step(`voice is sent after a reconnect in the background${muted ? ', once unmuted' : ''}`, async page => {
    const seen = await page.evaluate(async muted => {
      const w = window as any, v = w.voice;
      const { sessions } = await import('/src/lib/session.svelte.ts' as string);
      const s = sessions.active, login = () => Object.assign(w.client(), { channels: new Map() });
      s.server = { id: 'x', host: 'h', port: 1, label: 'x' };
      s.client = login(); sessions.setVoice(s, true); await w.sleep(1000);
      const before = s.client.sent;
      // Muted with the microphone given back: the drop must not open it
      if (muted) { v.update({ releaseMicMuted: true }); s.client.self.selfMute = true; s.client.handlers.user(s.client.self); await w.sleep(100); }
      const answer = navigator.mediaDevices.getUserMedia;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      if (!muted) navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
      s.client = null; sessions.onClosed(s, true); await w.sleep(300);
      // As connect() does before each try
      sessions.onClosed(s, true); await w.sleep(700);
      const waiting = v.micOpen;
      s.client = login(); sessions.setVoice(s, true); await w.sleep(1500);
      const sent = s.client.sent;
      navigator.mediaDevices.getUserMedia = answer;
      // Giving up lets go of the microphone
      s.client = null; sessions.onClosed(s, true); sessions.onClosed(s); await w.sleep(300);
      return { before: before > 10, waiting, sent: sent > 10, open: v.micOpen, running: v.running };
    }, muted);
    assert.deepEqual(seen, { before: true, waiting: !muted, sent: true, open: false, running: false });
  })),
  step('an output that never answers does not keep the microphone closed', async page => {
    const sent = await page.evaluate(async () => {
      const w = window as any, c = w.client();
      (AudioContext.prototype as any).setSinkId = () => new Promise(() => {});
      w.voice.update({ outputDevice: 'usb' }); w.voice.attach(c); await w.sleep(1500);
      return c.sent;
    });
    assert.ok(sent > 10, `sends (${sent})`);
  }),
  step('a microphone request without an answer is shown, also in the background', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client(), media = navigator.mediaDevices, open = media.getUserMedia;
      let answer: (s: MediaStream) => void = () => {};
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      media.getUserMedia = () => new Promise(r => { answer = r; });
      v.attach(c); await w.sleep(2000);
      const early = v.error;
      await w.sleep(5000);
      const missing = v.error;
      // Nobody expects to be heard while muted
      c.self.selfMute = true; await w.sleep(1200);
      const muted = v.error;
      c.self.selfMute = false; await w.sleep(7000);
      const again = v.error;
      answer(await open({ audio: true })); await w.sleep(1200);
      return { early, missing, muted, again, opened: v.error, sent: c.sent > 5 };
    });
    const text = 'The microphone is not open. Others cannot hear you.';
    assert.deepEqual(seen, { early: '', missing: text, muted: '', again: text, opened: '', sent: true });
  }),
  step('a microphone that cannot open ends the transmission and says why', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      v.attach(w.client()); await w.sleep(1000);
      const before = v.transmitting;
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotReadableError'); };
      v.update({ echoCancellation: false }); await w.sleep(400);
      return { before, after: v.transmitting, error: v.error };
    });
    assert.equal(seen.before, true);
    assert.equal(seen.after, false, 'not shown as talking');
    assert.match(seen.error, /NotReadableError/);
  }),
  step('an output that goes away and comes back', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      v.update({ outputDevice: 'usb' }); v.attach(w.client()); await w.sleep(1000);
      const first = w.sinks.at(-1);
      w.plug(false); await w.sleep(300);
      const gone = w.sinks.at(-1);
      w.plug(true); await w.sleep(300);
      return { first, gone, back: w.sinks.at(-1) };
    });
    assert.deepEqual(seen, { first: 'usb', gone: '', back: 'usb' });
  }),
  step('an output error stays when the microphone opens', async page => {
    const error = await page.evaluate(async () => {
      const w = window as any;
      (AudioContext.prototype as any).setSinkId = async () => { throw new Error('busy'); };
      w.voice.update({ outputDevice: 'usb' }); w.voice.attach(w.client()); await w.sleep(1000);
      return w.voice.error;
    });
    assert.match(error, /busy/);
  }),
  step('screen share sound plays on the chosen output', async page => {
    const sinks = await page.evaluate(async () => {
      const w = window as any;
      const calls: string[] = [];
      (HTMLMediaElement.prototype as any).setSinkId = async (id: string) => { calls.push(id); };
      const { sessions } = await import('/src/lib/session.svelte.ts' as string);
      const { share } = await import('/src/lib/share.svelte.ts' as string);
      const { mount, flushSync } = await import('/e2e-svelte.js' as string);
      const s = sessions.active;
      s.server = { id: 'x', host: 'h', port: 1, label: 'x' };
      s.client = Object.assign(w.client(), { channels: new Map(), permissions: new Map() });
      s.client.users.set(1, s.client.self);
      w.voice.settings.outputDevice = 'usb';
      share.watches = [{ host: s, session: 2, kind: 'screen', state: 'live', sound: true, stream: new MediaStream() }];
      const Stage = (await import('/src/ui/VoiceStage.svelte' as string)).default;
      mount(Stage, { target: document.getElementById('app')!, props: { videoOnly: true } });
      flushSync(); await w.sleep(300);
      return { players: document.querySelectorAll('audio').length, calls };
    });
    assert.deepEqual(sinks, { players: 1, calls: ['usb'] });
  }),
  step('a microphone silent from the start is noted only while you can talk', async page => {
    const seen = await page.evaluate(async () => {
      const { voice, client, sleep, contexts } = window as any;
      const c = client();
      const set = (patch: object) => { Object.assign(c.self, patch); c.handlers.user(c.self); };
      const look = () => ({ error: voice.error, note: voice.micNote, asked: (window as any).asked.length, contexts: contexts.length });
      // Every microphone gives exact zeros, as a headset muted on the device does
      const media = navigator.mediaDevices, gum = media.getUserMedia.bind(media);
      media.getUserMedia = async (o: any) => { const s = await gum(o); for (const track of s.getAudioTracks()) track.enabled = false; return s; };
      c.self.selfMute = true;
      voice.attach(c); await sleep(1500);
      const start = look();
      await sleep(7000);
      const muted = look();
      set({ selfMute: false }); await sleep(20000);
      const talking = look();
      set({ selfMute: true });
      const mutedAgain = look();
      return { start, muted, talking, mutedAgain, open: voice.micOpen };
    });
    assert.deepEqual(seen.muted, seen.start, 'muted: no error, the microphone and the engine are left alone');
    assert.equal(seen.start.error, '');
    assert.match(seen.talking.note, /only silence/, 'unmuted: noted');
    assert.equal(seen.talking.error, '', 'no error, it may have a noise gate');
    assert.ok(seen.talking.asked > seen.muted.asked, 'after trying to open it again');
    assert.equal(seen.mutedAgain.note, '', 'muting takes the note away');
    assert.equal(seen.open, true);
  }),
  ...[true, false].map(muted => step(`a silent microphone is left alone while reconnecting${muted ? ' muted' : ''}`, async page => {
    const seen = await page.evaluate(async muted => {
      const w = window as any, { voice, sleep } = w;
      const { sessions } = await import('/src/lib/session.svelte.ts' as string);
      const s = sessions.active, look = () => ({ error: voice.error, asked: w.asked.length, contexts: w.contexts.length, open: voice.micOpen });
      const login = () => { const c = Object.assign(w.client(), { channels: new Map() }); c.self.selfMute = muted; return c; };
      s.server = { id: 'x', host: 'h', port: 1, label: 'x' };
      s.client = login(); sessions.setVoice(s, true); await sleep(1500);
      const before = look();
      s.client = null; sessions.onClosed(s, true);
      for (const track of w.stream.getAudioTracks()) track.enabled = false;
      await sleep(12000);
      const waiting = look();
      s.client = login(); sessions.setVoice(s, true); await sleep(7000);
      return { before, waiting, after: w.asked.length };
    }, muted);
    assert.deepEqual(seen.before, { error: '', asked: 1, contexts: 1, open: true });
    assert.deepEqual(seen.waiting, seen.before, 'no error, the microphone and the engine are left alone');
    assert.equal(seen.after > 1, !muted, 'connected again it is opened anew, unless muted');
  })),
  step('a silent microphone is kept while the page is hidden and opened again after', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, { voice, sleep } = w;
      const show = (hidden: boolean) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      const look = () => ({ error: voice.error, asked: w.asked.length, contexts: w.contexts.length, open: voice.micOpen });
      voice.attach(w.client()); await sleep(1500);
      show(true);
      for (const track of w.stream.getAudioTracks()) track.enabled = false;
      await sleep(12000);
      const hidden = look();
      show(false); await sleep(2000);
      const early = w.asked.length;
      await sleep(5000);
      return { hidden, early, after: w.asked.length, open: voice.micOpen };
    });
    assert.deepEqual(seen.hidden, { error: '', asked: 1, contexts: 1, open: true });
    assert.equal(seen.early, 1, 'the silence counts from the return');
    assert.ok(seen.after > 1, 'then it is opened again');
    assert.equal(seen.open, true);
  }),
  step('the microphone test is not sent to the channel', async page => {
    const sent = await page.evaluate(async () => {
      const w = window as any, c = w.client();
      w.voice.attach(c); await w.sleep(1000);
      w.voice.setTesting(true); await w.sleep(200);
      const n = c.sent; await w.sleep(600); const during = c.sent - n;
      w.voice.setTesting(false); await w.sleep(600);
      return { during, after: c.sent - n - during > 5 };
    });
    assert.deepEqual(sent, { during: 0, after: true });
  }),
  step('an encoder the browser closes while nobody talks is not shown as an error', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client(), Real = AudioEncoder;
      let fail: (e: DOMException) => void = () => {};
      w.AudioEncoder = class extends Real { constructor(i: AudioEncoderInit) { super(i); fail = i.error as typeof fail; } };
      v.update({ mode: 'ptt' }); v.attach(c); await w.sleep(1000);
      v.encoder.close(); fail(new DOMException('gone', 'EncodingError'));
      const error = v.error;
      v.pttDown = true; await w.sleep(1500);
      return { error, talks: c.sent > 10, after: v.error };
    });
    assert.deepEqual(seen, { error: '', talks: true, after: '' });
  }),
  ...['browser', 'wasm'].map(codec => step(`lost and swapped packets are put right (${codec} codec)`, async page => {
    const seen = await page.evaluate(async codec => {
      const w = window as any, c = w.client(), v = w.voice;
      if (codec === 'wasm') localStorage.setItem('mumh5.forceWasmOpus', '1');
      const { encodeVoice, relayAsServer } = await import('/src/core/voice-packet.ts' as string);
      const { loadOpus } = await import('/src/lib/audio/opus-load.ts' as string);
      const { WasmEncoder } = await import('/src/lib/audio/opus-wasm.ts' as string);
      const packets: Uint8Array[] = [];
      const enc = new WasmEncoder(await loadOpus(), 40000, 20, (p: Uint8Array) => packets.push(p));
      for (let f = 0; f < 60; f++) enc.push(Float32Array.from({ length: 480 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 200 * (f * 480 + i) / 48000)));
      v.attach(c); await w.sleep(1000);
      const posts: any[] = [], port = v.playback.port, real = port.postMessage.bind(port);
      port.postMessage = (m: any, t: any) => { if (m.pcm && m.session === 2) posts.push({ samples: m.pcm.length, gap: m.gap ?? 0 }); if (m.end === 2) posts.push('end'); real(m, t ?? []); };
      const order: number[] = [], decode = AudioDecoder.prototype.decode;
      AudioDecoder.prototype.decode = function (chunk) { order.push(chunk.timestamp / 20000); return decode.call(this, chunk); };
      // 5 is lost, 10 and 11 arrive swapped
      for (const i of [0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 10, 12, 13, 14, 15]) {
        c.handlers.voice(relayAsServer(encodeVoice({ target: 0, frame: i * 2, opus: packets[i], last: i === 15 }, true), 2, true));
        if (i !== 11) await w.sleep(20);
      }
      await w.sleep(400);
      const seen = { posts: [...posts], order: [...order], lost: v.stats.lost };
      // Packets that keep coming late, after they were given up: the player gets a larger buffer
      const buffers: number[] = [];
      const before = port.postMessage;
      port.postMessage = (m: any, t: any) => { if (m.network) buffers.push(m.jitterMs); before(m, t ?? []); };
      for (const i of [0, 1, 3, 2, 4, 6, 5, 7]) {
        c.handlers.voice(relayAsServer(encodeVoice({ target: 0, frame: 100 + i * 2, opus: packets[i], last: false }, true), 2, true));
        await w.sleep(25);
      }
      return { ...seen, buffers };
    }, codec);
    if (codec === 'browser') assert.deepEqual(seen.order, [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 'decoded in the order they were spoken');
    assert.equal(seen.lost, 1, 'one gap counted');
    assert.deepEqual(seen.posts.map((p: any) => p.gap).filter(Boolean), [960], 'the gap reaches the player, in samples');
    assert.equal(seen.posts.at(-1), 'end', 'and so does the end of the transmission');
    assert.equal(seen.buffers[0], 70, `the buffer grows (${seen.buffers})`);
  }))
]);

await browser.close();
await vite.close();
rmSync(cacheDir, { recursive: true, force: true });
if (failed) { console.log(`${failed} failed`); process.exit(1); }
process.exit(0);
