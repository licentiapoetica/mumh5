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
// before: runs in the page ahead of the app's code
async function step(name: string, run: (page: Page) => Promise<void>, before?: () => void): Promise<void> {
  if (only && !name.includes(only)) return;
  await new Promise<void>(go => { waiting.push(go); next(); });
  try { await runStep(name, run, before); } finally { running--; warm = true; next(); }
}
async function runStep(name: string, run: (page: Page) => Promise<void>, before?: () => void): Promise<void> {
  // A fresh context each time: the engine keeps its settings in localStorage
  const context = await browser.newContext({ permissions: ['microphone'], locale: 'en-US' });
  const page = await context.newPage();
  if (process.env.LOG) page.on('console', m => console.log('  [page]', m.text()));
  if (before) await context.addInitScript(before);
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
      w.show = (shown: boolean) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => !shown });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      // Firefox gives a hidden tab no microphone, which the engine knows Chromium does
      w.asFirefox = () => { delete (Navigator.prototype as any).userAgentData; };
      // The audio context no longer hears any microphone
      w.deafen = () => {
        const v = w.voice, ctx = v.ctx;
        ctx.createMediaStreamSource = () => { const zeros = new ConstantSourceNode(ctx, { offset: 0 }); zeros.start(); return zeros; };
        v.source.disconnect(); v.source = ctx.createMediaStreamSource(); v.source.connect(v.inputGainNode);
      };
      // Long waits pass faster: the engine takes the time from here
      const real = performance.now.bind(performance);
      let start = 0, from = 0, rate = 1;
      performance.now = () => start + (real() - from) * rate;
      w.speed = (n: number) => { start = performance.now(); from = real(); rate = n; };
      // A microphone with a gate or a mute button: exact zeros unless it has sound. lose() leaves the
      // open capture at zeros for good, while a new one works. Asked for in the moment the old one is
      // closed, Firefox goes on with that one (seen on real ones), so it does here.
      w.gated = () => {
        const ctx = new Real(), tone = new OscillatorNode(ctx), gate = new GainNode(ctx, { gain: 0 }), residue = new GainNode(ctx, { gain: 0 });
        let out: MediaStreamAudioDestinationNode, track: MediaStreamTrack, lost = false, closed = -Infinity;
        tone.connect(gate); tone.connect(residue); tone.start();
        const mic = {
          opened: 0, muted: false,
          dead: false,      // delivers nothing any more, not even zeros
          counted: true,    // the browser tells how much it delivered, as Chromium does
          sound(on: boolean, level = 0.3) { gate.gain.value = on ? level : 0; },
          // Others talk: the browser's echo canceller adds -75 dBFS (measured), whatever the
          // microphone gives, and automatic gain can lift that
          echo(on: boolean, dbfs = -75) { residue.gain.value = on ? Math.SQRT2 * 10 ** (dbfs / 20) : 0; },
          lose() { lost = true; gate.disconnect(out); },
          end() { track.stop(); track.dispatchEvent(new Event('ended')); },
          mute(on: boolean) { mic.muted = on; track.dispatchEvent(new Event(on ? 'mute' : 'unmute')); }
        };
        media.getUserMedia = async () => {
          mic.opened++;
          out = ctx.createMediaStreamDestination();
          if (real() - closed > 30) lost = false;
          if (!lost) gate.connect(out);
          residue.connect(out);
          track = out.stream.getAudioTracks()[0];
          const stop = track.stop.bind(track);
          track.stop = () => { closed = real(); stop(); };
          // Else each has an id of its own, as another device would
          track.getSettings = () => ({ deviceId: 'default' });
          Object.defineProperty(track, 'muted', { get: () => mic.muted });
          let deliveredFrames = 0, at = real();
          Object.defineProperty(track, 'stats', { get: () => {
            if (!mic.dead) deliveredFrames += real() - at;
            at = real();
            return mic.counted ? { deliveredFrames } : undefined;
          } });
          return out.stream;
        };
        return mic;
      };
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
      const w = window as any, v = w.voice, c = w.client(), mic = w.gated(), look = () => ({ error: v.error, note: !!v.micNote, opened: mic.opened });
      const media = navigator.mediaDevices, open = media.getUserMedia;
      // A change of your own state may come in just while it is opened again
      media.getUserMedia = o => { if (mic.opened) c.handlers.user(c.self); return open(o); };
      v.attach(c); await w.sleep(500);
      const engine = v.ctx;
      let noted = false, blinks = 0;
      for (const until = Date.now() + 11_000; Date.now() < until; await w.sleep(10)) {
        if (noted && !v.micNote) blinks++;
        noted = !!v.micNote;
      }
      const quiet = { ...look(), blinks };
      mic.sound(true); await w.sleep(1000);
      const talking = look();
      mic.sound(false); await w.sleep(7000);
      return { quiet, talking, later: look(), sameEngine: v.ctx === engine };
    });
    // Opened again once, while it could still be a lost capture. Then its silence ended by itself.
    assert.deepEqual(seen, { quiet: { error: '', note: true, opened: 2, blinks: 0 }, talking: { error: '', note: false, opened: 2 }, later: { error: '', note: true, opened: 2 }, sameEngine: true });
  }),
  step('others talking does not end the silence of a microphone', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), look = () => ({ note: !!v.micNote, error: v.error, sameEngine: v.ctx === engine });
      v.attach(w.client()); await w.sleep(500);
      const engine = v.ctx;
      await w.sleep(7000);
      const quiet = look();
      let gone = 0;
      mic.echo(true, -52);
      for (let i = 0; i < 60; i++) { await w.sleep(50); if (!v.micNote) gone++; }
      const others = { ...look(), gone, level: v.level > -100 };
      // Tries go on, and what others say is not taken for sound that got lost in the engine
      w.speed(8); await w.sleep(3000);
      const later = { ...look(), again: mic.opened > 2 };
      w.speed(1); mic.sound(true); await w.sleep(1000);
      return { quiet, others, later, talking: look() };
    });
    const quiet = { note: true, error: '', sameEngine: true };
    assert.deepEqual(seen, { quiet, others: { ...quiet, gone: 0, level: true }, later: { ...quiet, again: true }, talking: { ...quiet, note: false } });
  }),
  step('others talking does not hide that the system muted the microphone', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), said = () => /muted/.test(v.micNote);
      mic.sound(true); v.attach(w.client()); await w.sleep(700);
      mic.sound(false); mic.mute(true); await w.sleep(2500);
      const before = said();
      let gone = 0;
      mic.echo(true);
      for (let i = 0; i < 80; i++) { await w.sleep(50); if (!said()) gone++; }
      mic.echo(false); mic.mute(false); mic.sound(true); await w.sleep(2500);
      return { before, gone, after: v.micNote, error: v.error, opened: mic.opened };
    });
    assert.deepEqual(seen, { before: true, gone: 0, after: '', error: '', opened: 1 });
  }),
  step('a microphone muted on the headset is no fault, however long it gave sound before', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); v.attach(w.client()); await w.sleep(700);
      const engine = v.ctx;
      w.speed(10); await w.sleep(4000);
      w.speed(3); mic.sound(false); await w.sleep(8000);
      const muted = { error: v.error, note: !!v.micNote };
      mic.sound(true); await w.sleep(500);
      return { muted, back: { error: v.error, note: !!v.micNote }, sameEngine: v.ctx === engine };
    });
    assert.deepEqual(seen, { muted: { error: '', note: true }, back: { error: '', note: false }, sameEngine: true });
  }),
  step('a capture that lost its device is opened again', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); v.attach(w.client()); await w.sleep(1000);
      mic.lose(); await w.sleep(1000);
      const lost = { level: v.level, opened: mic.opened };
      await w.sleep(5000);
      return { lost, back: { sound: v.level > -40, opened: mic.opened, error: v.error, note: v.micNote } };
    });
    assert.deepEqual(seen, { lost: { level: -100, opened: 1 }, back: { sound: true, opened: 2, error: '', note: '' } });
  }),
  // A microphone known to fall silent by itself is opened again only for a reason
  ...['devices changed', 'you unmute', 'you come back', 'the audio was interrupted', 'the computer slept', 'nothing is delivered'].map(reason => step(`a silent gate is opened again when ${reason}`, async page => {
    const seen = await page.evaluate(async reason => {
      const w = window as any, v = w.voice, mic = w.gated(), c = w.client();
      v.attach(c); await w.sleep(700);
      w.speed(3); await w.sleep(4000);
      mic.sound(true); await w.sleep(300); mic.sound(false);
      const known = mic.opened;
      // Past the wait after the first try
      await w.sleep(8000);
      const alone = mic.opened - known;
      w.speed(4);
      if (reason === 'devices changed') navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      else if (reason === 'you unmute') for (const selfMute of [true, false]) { c.self.selfMute = selfMute; c.handlers.user(c.self); await w.sleep(100); }
      else if (reason === 'you come back') { w.show(false); w.show(true); }
      else if (reason === 'the audio was interrupted') { await v.ctx.suspend(); await v.ctx.resume(); }
      else if (reason === 'the computer slept') { const now = Date.now; Date.now = () => now() + 60_000; }
      else mic.dead = true;
      await w.sleep(reason === 'nothing is delivered' ? 1500 : 7500);
      return { alone, then: mic.opened - known, error: v.error };
    }, reason);
    assert.deepEqual(seen, { alone: 0, then: 1, error: '' });
  })),
  step('a silent gate is opened again when the window of the desktop app is back', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      v.attach(w.client()); await w.sleep(700);
      w.speed(3); await w.sleep(4000);
      mic.sound(true); await w.sleep(300); mic.sound(false);
      const known = mic.opened;
      await w.sleep(8000);
      const alone = mic.opened - known;
      w.speed(4); w.shown(false); w.shown(true); await w.sleep(7500);
      return { alone, then: mic.opened - known, error: v.error };
    });
    assert.deepEqual(seen, { alone: 0, then: 1, error: '' });
  }, () => {
    const w = window as any;
    w.mumh5Native = { onWindowShown: (fn: (shown: boolean) => void) => { w.shown = fn; fn(true); return () => {}; } };
  }),
  step('a hidden Chromium tab has its microphone back at once', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), timer = window.setTimeout;
      v.attach(w.client()); await w.sleep(700);
      w.show(false);
      // Without a microphone such a tab gets its timers once a minute (measured: 100 ms took 40 s)
      w.setTimeout = (fn: () => void, ms: number) => timer(fn, v.micOpen ? ms : 60_000);
      w.speed(3); await new Promise(r => timer(r, 3000));
      return { opened: mic.opened, open: v.micOpen };
    });
    assert.deepEqual(seen, { opened: 2, open: true });
  }),
  step('a microphone that delivers nothing is an error, also while it is opened again', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); v.attach(w.client()); await w.sleep(700);
      w.speed(4); mic.sound(false); mic.dead = true; await w.sleep(4000);
      const dead = v.error;
      // Chromium ends such a capture after 15 s (measured)
      let gone = 0;
      for (let i = 0; i < 2; i++) {
        mic.end();
        for (let n = 0; n < 50; n++) { await w.sleep(20); if (!v.error) gone++; }
      }
      mic.dead = false; mic.sound(true); await w.sleep(1500);
      return { dead, gone, after: { error: v.error, sound: v.level > -40 } };
    });
    assert.deepEqual(seen, { dead: 'The microphone gives no audio. Others cannot hear you.', gone: 0, after: { error: '', sound: true } });
  }),
  step('a microphone the browser ends after every opening is an error', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), media = navigator.mediaDevices, open = media.getUserMedia;
      let ends = true;
      mic.counted = false;
      media.getUserMedia = async o => { const s = await open(o); if (ends) setTimeout(() => mic.end(), 300); return s; };
      v.attach(w.client()); await w.sleep(300);
      w.speed(4); await w.sleep(3000);
      const failing = v.error;
      let gone = 0;
      for (let n = 0; n < 100; n++) { await w.sleep(20); if (!v.error) gone++; }
      ends = false; await w.sleep(3000);
      return { failing, gone, after: v.error, open: v.micOpen };
    });
    assert.match(seen.failing, /Others cannot hear you/);
    assert.deepEqual({ ...seen, failing: '' }, { failing: '', gone: 0, after: '', open: true });
  }),
  ...[true, false].map(connected => step(`an audio context that no longer hears any microphone is replaced${connected ? '' : ', also with only Voice settings open'}`, async page => {
    const seen = await page.evaluate(async connected => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); if (connected) v.attach(w.client()); else v.start(); await w.sleep(700);
      const engine = v.ctx;
      w.deafen(); await w.sleep(300);
      const before = v.level;
      w.speed(3); await w.sleep(4000);
      const after = { renewed: v.ctx !== engine, sound: v.level > -40, error: v.error };
      // Voice settings closed just then: it must not start again for nobody
      if (!connected) { const renewing = v.rebuild(); v.stopUnused(); await renewing; await w.sleep(300); }
      return { before, ...after, running: v.running };
    }, connected);
    assert.deepEqual(seen, { before: -100, renewed: true, sound: true, error: '', running: connected });
  })),
  // A new audio context listens before each try. The first is a word that ends before it looks
  ...([['a short word', 0.3, true], ['less than any room gives', 1e-6, false]] as const).map(([what, level, renewed]) => step(`${what} in a new audio context ${renewed ? 'shows' : 'does not show'} that the old one is deaf`, async page => {
    const seen = await page.evaluate(async level => {
      const w = window as any, v = w.voice, mic = w.gated(), Real = AnalyserNode;
      v.attach(w.client()); await w.sleep(700);
      const engine = v.ctx;
      w.deafen();
      w.AnalyserNode = class extends Real {
        constructor(c: BaseAudioContext, o?: AnalyserOptions) { super(c, o); setTimeout(() => mic.sound(true, level), 310); setTimeout(() => mic.sound(false), 350); }
      };
      w.speed(3); await w.sleep(3500);
      return { renewed: v.ctx !== engine, opened: mic.opened };
    }, level);
    assert.deepEqual(seen, { renewed, opened: 2 });
  })),
  step('a tab that gets its timers rarely still brings the audio back', async page => {
    const running = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      v.attach(w.client()); await w.sleep(1000);
      clearInterval(v.levelTimer); await v.ctx.suspend();
      for (let i = 0; i < 2; i++) { await w.sleep(1600); v.watchdog(); }
      await w.sleep(200);
      return v.ctx.state;
    });
    assert.equal(running, 'running');
  }),
  step('a tab that gets its timers rarely still brings back a microphone that ended', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); v.attach(w.client()); await w.sleep(700);
      w.show(false); clearInterval(v.levelTimer);
      // The second time too soon after the first to be acted on at once
      mic.end(); await w.sleep(300); mic.end(); await w.sleep(100);
      const opened = mic.opened;
      w.speed(4);
      for (let i = 0; i < 2; i++) { await w.sleep(1600); v.watchdog(); }
      await w.sleep(200);
      return { opened, then: mic.opened, live: v.track?.readyState };
    });
    assert.deepEqual(seen, { opened: 2, then: 3, live: 'live' });
  }),
  step('a microphone the system muted is said so and left alone', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated();
      mic.sound(true); v.attach(w.client()); await w.sleep(700);
      w.speed(3); mic.sound(false); mic.muted = true; await w.sleep(4000);
      const muted = { note: v.micNote, error: v.error };
      mic.sound(true); mic.muted = false; await w.sleep(300);
      return { muted, note: v.micNote, opened: mic.opened };
    });
    assert.deepEqual(seen, { muted: { note: 'The microphone is muted outside mumh5, by the system or the browser.', error: '' }, note: '', opened: 1 });
  }),
  step('a microphone paused with the button of the browser is left alone until you unmute here', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client(), mic = w.gated(), media = navigator.mediaDevices, open = media.getUserMedia;
      const mute = (on: boolean) => { c.self.selfMute = on; c.handlers.user(c.self); };
      // As Safari does: it does not count, and a new request ends the pause (WebKit's source)
      mic.counted = false; mic.sound(true); v.attach(c); await w.sleep(700);
      media.getUserMedia = o => { mic.muted = false; mic.sound(true); return open(o); };
      w.speed(4); mic.sound(false); mic.mute(true); await w.sleep(3000);
      w.show(false); w.show(true); w.plug(true); await v.ctx.suspend(); await v.ctx.resume(); await w.sleep(3000);
      v.settings.noiseSuppression = true; v.applyMicNoise(); await w.sleep(300);
      const paused = { opened: mic.opened, note: v.micNote, error: v.error };
      // Unplugged: another microphone must not take over, which would be live
      mic.end(); await w.sleep(2000);
      const unplugged = mic.opened;
      mute(true); mute(false); await w.sleep(3000);
      return { paused, unplugged, then: { opened: mic.opened, note: v.micNote, sound: v.level > -40 } };
    });
    assert.deepEqual(seen, { paused: { opened: 1, note: 'The microphone is muted outside mumh5, by the system or the browser.', error: '' }, unplugged: 1, then: { opened: 2, note: '', sound: true } });
  }),
  // On iOS another tab that opens the microphone takes it away
  step('a microphone the browser muted while the page was hidden is taken back on return', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), media = navigator.mediaDevices, open = media.getUserMedia;
      w.asFirefox(); mic.counted = false; mic.sound(true); v.attach(w.client()); await w.sleep(700);
      media.getUserMedia = o => { mic.muted = false; mic.sound(true); return open(o); };
      w.speed(4);
      // Once given back by itself, a pause after that is yours again
      w.show(false); mic.mute(true); mic.mute(false); w.show(true); await w.sleep(100);
      mic.sound(false); mic.mute(true); await w.sleep(3000);
      const yours = mic.opened;
      mic.mute(false); mic.sound(true); await w.sleep(100);
      w.show(false); mic.sound(false); mic.mute(true); await w.sleep(3000);
      const hidden = mic.opened;
      w.show(true); await w.sleep(3000);
      return { yours, hidden, back: mic.opened, sound: v.level > -40 };
    });
    assert.deepEqual(seen, { yours: 1, hidden: 1, back: 2, sound: true });
  }),
  step('no error stays behind once the microphone is there, or while settings change', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, mic = w.gated(), media = navigator.mediaDevices, open = media.getUserMedia;
      let allow = () => {};
      const allowed = new Promise<void>(res => { allow = res; });
      // Firefox and Safari do not count what they delivered. The first request waits for you to allow it.
      mic.counted = false; mic.sound(true);
      media.getUserMedia = async o => { await allowed; await w.sleep(70); return open(o); };
      v.attach(w.client()); await w.sleep(500);
      w.speed(10); await w.sleep(800); w.speed(1);
      const waiting = v.error;
      allow(); await w.sleep(400);
      const there = v.error;
      let errors = 0;
      w.speed(4);
      for (let i = 0; i < 30; i++) {
        if (i % 5 === 0) v.update({ echoCancellation: i % 2 === 0 });
        await w.sleep(60);
        if (v.error) errors++;
      }
      return { waiting, there, errors };
    });
    assert.deepEqual(seen, { waiting: 'The microphone is not open. Others cannot hear you.', there: '', errors: 0 });
  }),
  // In a hidden Firefox tab a microphone once closed is gone until the tab is back (seen on real ones)
  step('a working microphone is kept in the background when the noise model becomes ready', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client(), media = navigator.mediaDevices, open = media.getUserMedia;
      const sends = async () => { const n = c.sent; await w.sleep(600); return c.sent - n > 10; };
      w.asFirefox(); v.update({ noiseSuppression: true, noiseEngine: 'browser' }); v.attach(c); await w.sleep(1000);
      w.show(false); media.getUserMedia = () => new Promise(() => {});
      v.update({ noiseEngine: 'deepfilter' });
      for (let i = 0; i < 100 && v.denoise === 'loading'; i++) await w.sleep(100);
      await w.sleep(300);
      // The two filters never run together
      const hidden = { sends: await sends(), model: v.denoise, running: !v.denoisePaused, browserFilter: v.micNoise };
      media.getUserMedia = open; w.show(true); await w.sleep(1000);
      return { hidden, shown: { sends: await sends(), model: v.denoise, running: !v.denoisePaused, browserFilter: v.micNoise } };
    });
    assert.deepEqual(seen, { hidden: { sends: true, model: 'on', running: false, browserFilter: true }, shown: { sends: true, model: 'on', running: true, browserFilter: false } });
  }),
  step('a page or an output that hangs does not make the microphone look dead', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      v.attach(w.client()); await w.sleep(1000);
      // Everything waits, and the timer comes before the frames
      const at = Date.now(); while (Date.now() - at < 2500); v.watchdog();
      await w.sleep(300);
      const held = w.asked.length;
      // The output stalls: no frames, and the audio's own clock stands still
      const ctx = v.ctx, time = ctx.currentTime;
      v.capture.port.onmessage = null;
      const stall = () => Object.defineProperty(ctx, 'currentTime', { configurable: true, get: () => time });
      stall(); await w.sleep(2600);
      const stalled = w.asked.length;
      // Only the frames are missing: this is the microphone
      delete ctx.currentTime; await w.sleep(300);
      const dead = w.asked.length;
      // Nothing moves for long: worth a try too
      stall(); w.speed(10); await w.sleep(1300);
      return { held, stalled, dead, long: w.asked.length };
    });
    assert.deepEqual(seen, { held: 1, stalled: 1, dead: 2, long: 3 });
  }),
  step('the Android app opens a silent microphone again only after a touch', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, mic = w.gated();
      w.Capacitor = { isNativePlatform: () => true, nativePromise: async () => ({}) };
      const touch = () => window.dispatchEvent(new Event('pointerdown'));
      // Joined by a touch, then the screen was locked
      touch(); w.voice.attach(w.client()); await w.sleep(700);
      w.speed(3); await w.sleep(3500);
      const locked = mic.opened;
      w.speed(1); touch(); await w.sleep(1500);
      return { locked, touched: mic.opened };
    });
    assert.deepEqual(seen, { locked: 1, touched: 2 });
  }),
  step('the Android app waits for a touch when the microphone is not answered', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice;
      w.Capacitor = { isNativePlatform: () => true, nativePromise: async () => ({}) };
      // As with the screen off
      let asked = 0;
      navigator.mediaDevices.getUserMedia = () => { asked++; return new Promise(() => {}); };
      v.attach(w.client()); await w.sleep(700);
      const engine = v.ctx;
      w.speed(20); await w.sleep(4000);
      const locked = { asked, sameEngine: v.ctx === engine };
      window.dispatchEvent(new Event('pointerdown')); await w.sleep(300);
      return { locked, touched: asked };
    });
    assert.deepEqual(seen, { locked: { asked: 1, sameEngine: true }, touched: 2 });
  }),
  step('the Android app buffers more in the background and logs how voice did there', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client();
      v.update({ noiseSuppression: true, noiseEngine: 'deepfilter' });
      v.attach(c);
      for (let i = 0; i < 150 && v.denoise !== 'on'; i++) await w.sleep(100);
      // The switch from the browser's filter waits for a touch in the app
      v.micNoise = false; v.syncDenoisePause();
      const { connLog } = await import('/src/lib/conn-log.svelte.ts' as string);
      const buffers: number[] = [], port = v.playback.port, real = port.postMessage.bind(port);
      port.postMessage = (m: any, t: any) => { if (m.jitterMs !== undefined) buffers.push(m.jitterMs); real(m, t ?? []); };
      w.toPage({ background: true }); w.toPage({ background: true }); await w.sleep(300);
      const model = [v.denoisePaused];
      v.denoiser.node.port.onmessage({ data: { overloaded: true } }); model.push(v.denoisePaused);
      w.toPage({ background: false }); model.push(v.denoisePaused);
      return { model, buffers, hint: w.hint, log: connLog.entries.map((e: { text: string }) => e.text).filter((l: string) => l.startsWith('voice in the background')) };
    });
    assert.deepEqual(seen.model, [false, true, false], 'a slow noise model rests until the app is back');
    assert.deepEqual(seen.buffers, [190, 90]);
    assert.equal(seen.hint, 0.03);
    assert.equal(seen.log.length, 1);
    assert.match(seen.log[0], /0 packets received, 0 gaps, buffer ran dry 0 times, output underruns (unknown|\d+), noise model on \(paused\)$/);
  }, () => {
    const w = window as any;
    w.Capacitor = {
      isNativePlatform: () => true, nativePromise: async () => ({}),
      nativeCallback: (_plugin: string, _method: string, o: { eventName: string }, fn: (d: unknown) => void) => { if (o.eventName === 'background') w.toPage = fn; }
    };
    const Real = AudioContext;
    w.AudioContext = class extends Real { constructor(o?: AudioContextOptions) { super(o); w.hint ??= o?.latencyHint; } };
  }),
  step('the noise model runs beside the audio thread, and its loss does not stop the microphone', async page => {
    const seen = await page.evaluate(async () => {
      const w = window as any, v = w.voice, c = w.client();
      const mic = w.gated(); mic.sound(true);
      v.update({ noiseSuppression: true, noiseEngine: 'deepfilter' });
      v.attach(c);
      for (let i = 0; i < 150 && (v.denoise !== 'on' || v.micNoise); i++) await w.sleep(100);
      await w.sleep(1000);
      let frames = 0, zeros = 0;
      const real = v.capture.port.onmessage;
      v.capture.port.onmessage = (e: MessageEvent) => { frames++; if (!e.data.rms) zeros++; real(e); };
      await w.sleep(2000);
      const running = { state: v.denoise, frames: frames > 150, gaps: zeros };
      v.denoiser.worker.terminate();
      await w.sleep(2000);
      const n = c.sent; await w.sleep(600);
      const lost = { state: v.denoise, sends: c.sent - n > 10, filter: v.micNoise };
      await v.stop();
      return { running, lost, left: v.denoiser };
    });
    assert.deepEqual(seen, { running: { state: 'on', frames: true, gaps: 0 }, lost: { state: 'overloaded', sends: true, filter: true }, left: null });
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
      const { voice, client, sleep, gated } = window as any;
      // Exact zeros, as from a headset muted on the device
      const c = client(), mic = gated();
      const set = (patch: object) => { Object.assign(c.self, patch); c.handlers.user(c.self); };
      const look = () => ({ error: voice.error, note: voice.micNote, opened: mic.opened, sameEngine: voice.ctx === engine });
      c.self.selfMute = true;
      voice.attach(c); await sleep(1500);
      const engine = voice.ctx;
      const start = look();
      await sleep(7000);
      const muted = look();
      set({ selfMute: false }); await sleep(7000);
      const talking = look();
      set({ selfMute: true });
      const mutedAgain = look();
      return { start, muted, talking, mutedAgain, open: voice.micOpen };
    });
    assert.deepEqual(seen.muted, seen.start, 'muted: no error, the microphone and the engine are left alone');
    assert.equal(seen.start.error, '');
    assert.match(seen.talking.note, /only silence/, 'unmuted: noted');
    assert.equal(seen.talking.error, '', 'no error, it may have a noise gate');
    assert.deepEqual([seen.muted.opened, seen.talking.opened], [1, 2], 'after opening it again');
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
      const w = window as any, { voice, sleep, show } = w;
      const look = () => ({ error: voice.error, asked: w.asked.length, contexts: w.contexts.length, open: voice.micOpen });
      w.asFirefox(); voice.attach(w.client()); await sleep(1500);
      show(false);
      for (const track of w.stream.getAudioTracks()) track.enabled = false;
      await sleep(12000);
      const hidden = look();
      show(true); await sleep(2000);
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
