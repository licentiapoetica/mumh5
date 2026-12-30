import { androidVoiceStart, androidVoiceStop, inAndroidShell } from '../android-shell.ts';
import { WasmEncoder, WasmDecoder, type Opus } from './opus-wasm.ts';
import { loadOpus } from './opus-load.ts';
import captureUrl from './capture.worklet.ts?worker&url';
import playbackUrl from './playback.worklet.ts?worker&url';
import denoiseUrl from './denoise.worklet.ts?worker&url';
import { loadDeepFilter } from './denoise-load.ts';
import { MicSilence, describeSamples } from './mic-silence.ts';
import { encodeVoice, decodeVoice } from '../../core/voice-packet.ts';
import { VoiceOrder, opusFrames, type Ordered } from '../../core/voice-order.ts';
import type { MumbleClient } from '../../core/client.ts';
import { atDefaults, changedFrom, load, save } from '../storage.ts';
import { desktop } from '../native.ts';
import { connLog } from '../conn-log.svelte.ts';
import { uniqueBy } from '../../core/unique.ts';
import { t } from '../i18n.svelte.ts';

export type TransmitMode = 'vad' | 'ptt' | 'continuous';
export type NoiseEngine = 'browser' | 'deepfilter';
export type DenoiseState = 'off' | 'loading' | 'on' | 'failed' | 'overloaded';

export interface VoiceSettings {
  inputDevice: string;
  outputDevice: string;
  mode: TransmitMode;
  pttKey: string;            // KeyboardEvent.code
  vadThreshold: number;      // dBFS; louder frames open the voice activity gate
  vadHoldMs: number;         // keep sending this long after the level drops
  inputGain: number;         // 0..3
  outputVolume: number;      // 0..2
  echoCancellation: boolean;
  noiseSuppression: boolean;
  noiseEngine: NoiseEngine;  // which filter noiseSuppression uses
  autoGainControl: boolean;
  bitrate: number;           // Opus bits per second
  frameMs: 10 | 20 | 40 | 60;
  jitterMs: number;
  forceTcp: boolean;         // send voice through the TCP connection even when UDP works
  // Give the microphone back while muted. An open microphone puts a Bluetooth headset into its
  // telephone mode, which also makes what you hear sound like a phone call.
  releaseMicMuted: boolean;
  // Keep the screen on while in voice, since a locked phone loses the microphone
  keepAwake: boolean;
  // Per-user local volume and mute, keyed by certificate hash (or name without one)
  userVolumes: Record<string, number>;
  localMutes: Record<string, boolean>;
}

// Phones and tablets, where Bluetooth headsets are the usual case
export const handheld = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/.test(navigator.userAgent);
// Android stops background pages that play no media it knows about (see startOutputElement)
const android = typeof navigator !== 'undefined' && /Android/.test(navigator.userAgent);

const defaults: VoiceSettings = {
  inputDevice: 'default',
  outputDevice: 'default',
  mode: 'vad',
  pttKey: 'Backquote',
  vadThreshold: -45,
  vadHoldMs: 350,
  inputGain: 1,
  outputVolume: 1,
  echoCancellation: true,
  noiseSuppression: true,
  // In the browser the strong filter is a large download, so it is a choice there
  noiseEngine: desktop ? 'deepfilter' : 'browser',
  autoGainControl: true,
  bitrate: 40000,
  frameMs: 20,
  jitterMs: 60,
  forceTcp: false,
  releaseMicMuted: handheld,
  keepAwake: false,
  userVolumes: {},
  localMutes: {}
};

const SAMPLE_RATE = 48000;
const FRAME = 480; // 10 ms
// Rough per-packet cost of IP, TCP/TLS or UDP, and Mumble headers, for the bandwidth limit
const PACKET_OVERHEAD_BYTES = 60;

export const userKey = (u: { hash: string; name: string }) => u.hash || `name:${u.name}`;

// How long a packet may wait for one that is missing before it. Short, since most missing packets
// are lost and waiting drains the playback buffer; longer, with a buffer to match, once packets
// turn out to arrive late.
const WAIT_MS = 10, MAX_WAIT_MS = 40, WAIT_CALM_MS = 60000;

// How long an open microphone is kept for an automatic reconnect
const KEEP_MS = 5 * 60000;
// Connected without a microphone for this long is shown as an error
const NO_MIC_MS = 5000;

export interface DeviceInfo { id: string; label: string }

interface Incoming {
  decoder: AudioDecoder | WasmDecoder;
  order: VoiceOrder<Uint8Array>;
  gaps: Map<number, number>;   // by packet timestamp: samples lost before it, until it is decoded
  timer: ReturnType<typeof setTimeout> | null;   // speaking ends
  wait: ReturnType<typeof setTimeout> | null;    // a missing packet is given up
}

class VoiceEngine {
  settings = $state<VoiceSettings>(load('mumh5.voice', structuredClone(defaults)));
  inputDevices = $state<DeviceInfo[]>([]);
  outputDevices = $state<DeviceInfo[]>([]);
  running = $state(false);
  micOpen = $state(false);     // the microphone is held right now
  // Each part reports its own trouble, so one that works does not hide another that does not
  private engineError = $state('');
  private inputError = $state('');
  private outputError = $state('');
  micNote = $state('');        // only silence, which is normal for some microphones: no error
  private micMissing = $state(false);   // connected and not muted, but the microphone does not open
  get error(): string { return this.engineError || this.inputError || (this.micMissing ? t('voice.micNotOpen') : '') || this.outputError; }
  // The chosen device is not there: the system's default stands in until it is back
  inputMissing = $state(false);
  outputMissing = $state(false);
  // The output for everything that plays, as setSinkId wants it
  get sink(): string { return this.outputMissing || this.settings.outputDevice === 'default' ? '' : this.settings.outputDevice; }
  denoise = $state<DenoiseState>('off');
  level = $state(-100);        // current input level, dBFS
  transmitting = $state(false);
  pttDown = $state(false);
  testing = $state(false);     // hear yourself
  talking = $state<Record<number, boolean>>({});
  effectiveBitrate = $state(0);
  stats = $state({ sent: 0, received: 0, decoded: 0, lost: 0 });

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private inputGainNode: GainNode | null = null;
  private outputGainNode: GainNode | null = null;
  private capture: AudioWorkletNode | null = null;
  private playback: AudioWorkletNode | null = null;
  private denoiser: AudioWorkletNode | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  // Phones, and another device in Firefox: voice plays through a media element, see startOutputElement
  private outputEl: HTMLAudioElement | null = null;
  private outputDest: MediaStreamAudioDestinationNode | null = null;
  private direct = false;        // the output gain also feeds the context's own destination
  playingMedia = $state(false);  // the media element is playing (Media Session controls apply)
  private denoiseRun = 0;        // a load or node from an earlier run is stale
  private micNoise = false;      // whether the open microphone uses the browser's filter
  // The browser's Opus codec (WebCodecs), or our own in WebAssembly where the browser has none
  private opus: Opus | null = null;
  private encoder: AudioEncoder | WasmEncoder | null = null;
  private decoders = new Map<number, Incoming>();
  private client: MumbleClient | null = null;
  private sessionGains = new Map<number, number>();
  private unsubscribe: (() => void)[] = [];
  // Push-to-talk press/release, for the notification sounds
  onPtt: ((down: boolean) => void) | null = null;
  // Speaking (or pressing push to talk) while muted, for the reminder sound
  onTalkingWhileMuted: (() => void) | null = null;
  private lastMutedReminder = 0;

  private frameCounter = 0;      // Mumble sequence, in 10 ms frames
  private sampleTime = 0;        // encoder timestamps, microseconds
  private lastVoiceAt = 0;       // for VAD hold
  private open = false;          // gate state
  private stopping = false;      // flushing the last packet of a transmission
  private held: Uint8Array[] = [];
  private levelRaw = -100;
  private levelTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('keydown', e => this.onKey(e, true));
    window.addEventListener('keyup', e => this.onKey(e, false));
    // Released keys are not reported while the window is in the background
    window.addEventListener('blur', () => { this.pttDown = false; });
    // iOS and Android suspend the audio context on a call, a lock or a route change
    const wake = () => {
      if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') this.ctx.resume().catch(() => {});
      if (this.outputEl?.paused) this.outputEl.play().catch(e => this.mediaNote(`blocked (${(e as Error).name}), waiting for a tap`));
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      wake();
      this.syncAwake();
      this.autoOpens = 0;
      // Not counted while hidden, so it starts over
      this.resetSilence();
      // After the log's own "page visible" line
      if (this.running && this.client) setTimeout(() => connLog.add(this.health()));
    });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake, { passive: true });
    navigator.mediaDevices?.addEventListener('devicechange', () => { void this.onDevices(); });
  }

  save(): void {
    save('mumh5.voice', changedFrom($state.snapshot(this.settings), defaults));
  }

  // Volumes and mutes set for other people are theirs, not settings of the Voice tab
  private static readonly RESET_KEYS = (Object.keys(defaults) as (keyof VoiceSettings)[]).filter(k => k !== 'userVolumes' && k !== 'localMutes');

  isDefault(): boolean { return atDefaults(this.settings, defaults, VoiceEngine.RESET_KEYS); }

  reset(): void {
    this.update(structuredClone(Object.fromEntries(VoiceEngine.RESET_KEYS.map(k => [k, defaults[k]]))) as Partial<VoiceSettings>);
  }

  update(patch: Partial<VoiceSettings>): void {
    Object.assign(this.settings, patch);
    this.save();
    if ('inputGain' in patch && this.inputGainNode) this.inputGainNode.gain.value = this.settings.inputGain;
    if ('outputVolume' in patch) this.playback?.port.postMessage({ volume: this.settings.outputVolume });
    if ('jitterMs' in patch) this.playback?.port.postMessage({ jitterMs: this.bufferMs });
    if ('keepAwake' in patch) this.syncAwake();
    if ('inputDevice' in patch) this.inputMissing = false;
    if ('outputDevice' in patch) { this.outputMissing = false; this.applyOutputDevice(); }
    if ('bitrate' in patch || 'frameMs' in patch) this.configureEncoder();
    if ('noiseSuppression' in patch || 'noiseEngine' in patch) {
      // A new choice gets a new try after a failure
      if (this.denoise === 'failed' || this.denoise === 'overloaded') this.denoise = 'off';
      this.syncDenoise();
      this.applyMicNoise();
    }
    if (['inputDevice', 'echoCancellation', 'autoGainControl'].some(k => k in patch)) this.syncInput(true);
    else if ('releaseMicMuted' in patch) this.syncInput();
    if ('mode' in patch) this.syncDenoisePause();
  }

  // ─── Devices ────────────────────────────────────────────────────────────────

  async refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    const map = (kind: MediaDeviceKind) => {
      const list = uniqueBy(all.filter(d => d.kind === kind && d.deviceId !== 'communications'), d => d.deviceId)
        .map(d => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? t('common.systemDefault') : t('voice.unnamedDevice')) }));
      // Firefox lists no default entry, which would leave no way back to following the system
      return list.some(d => d.id === 'default') ? list : [{ id: 'default', label: t('common.systemDefault') }, ...list];
    };
    this.inputDevices = map('audioinput');
    this.outputDevices = map('audiooutput');
    // Before the microphone is allowed, browsers hide the ids, which says nothing about a device
    const missing = (kind: MediaDeviceKind, id: string) =>
      id !== 'default' && all.some(d => d.kind === kind && d.deviceId) && !all.some(d => d.kind === kind && d.deviceId === id);
    this.inputMissing = missing('audioinput', this.settings.inputDevice);
    const gone = missing('audiooutput', this.settings.outputDevice);
    if (gone === this.outputMissing) return;
    this.outputMissing = gone;
    connLog.add(gone ? 'chosen output device is gone, using the default' : 'chosen output device is back');
    await this.applyOutputDevice();
  }

  private async onDevices(): Promise<void> {
    await this.refreshDevices().catch(() => {});
    await this.checkMicDevice();
  }

  private lastLook = 0;
  private lastResume = 0;

  // Two things the browser leaves to us. A device that comes back may be announced before the sound
  // server has it, which Chromium then never reports, so a missing one is looked for. And losing
  // the output in use suspends the whole audio context, the microphone with it.
  private tendDevices(now: number): void {
    if ((this.inputMissing || this.outputMissing) && now - this.lastLook > 3000) {
      this.lastLook = now;
      void this.refreshDevices().then(() => this.useReturnedMic()).catch(() => {});
    }
    if (this.ctx?.state === 'suspended' && now - this.lastResume > 1000) {
      this.lastResume = now;
      this.ctx.resume().catch(() => {});
    }
  }

  // Goes back to the chosen microphone when the default stands in for it and it is there again
  private useReturnedMic(): boolean {
    const chosen = this.settings.inputDevice;
    const id = this.stream?.getAudioTracks()[0]?.getSettings().deviceId;
    if (chosen === 'default' || !id || id === chosen || !this.inputDevices.some(d => d.id === chosen)) return false;
    connLog.add('chosen microphone is back, opening it');
    this.reopenNow();
    return true;
  }

  // ─── Screen wake lock ───────────────────────────────────────────────────────

  // The browser drops the lock whenever the page is hidden, so it is asked for again on return
  private async syncAwake(): Promise<void> {
    const want = this.settings.keepAwake && this.running && (!!this.client || !!this.waiting) && !document.hidden;
    if (!want) {
      const lock = this.wakeLock;
      this.wakeLock = null;
      await lock?.release().catch(() => {});
      return;
    }
    if (this.wakeLock || !navigator.wakeLock) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (this.wakeLock || !this.running) return void lock.release().catch(() => {});
      this.wakeLock = lock;
      lock.addEventListener('release', () => { if (this.wakeLock === lock) this.wakeLock = null; });
    } catch { /* refused: low battery or no permission */ }
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────────

  private starting: { run: number; done: Promise<void> } | null = null;
  private run = 0;               // raised by every stop, so a start still under way notices

  // Starts the audio graph; safe to call repeatedly
  start(): Promise<void> {
    if (this.starting?.run === this.run) return this.starting.done;
    const starting = { run: this.run, done: this.boot(this.run) };
    this.starting = starting;
    return starting.done.finally(() => { if (this.starting === starting) this.starting = null; });
  }

  private async boot(run: number): Promise<void> {
    // A stop still closing the old context (a reconnect right after a drop) must finish first
    await this.pendingStop;
    const stopped = () => run !== this.run;
    if (stopped() || this.ctx) return;
    this.engineError = '';
    try {
      const builtIn = typeof AudioEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined' &&
        (await AudioEncoder.isConfigSupported(this.encoderConfig()).catch(() => ({ supported: false }))).supported;
      // mumh5.forceWasmOpus in localStorage: use the built-in codec regardless, for testing it
      let forced = false;
      try { forced = localStorage.getItem('mumh5.forceWasmOpus') === '1'; } catch { /* storage unavailable */ }
      if (!builtIn || forced) {
        // Firefox on Android, for one, has no audio codec for pages; bring our own
        try {
          this.opus = await loadOpus();
        } catch (e) {
          throw new Error(t('voice.noOpus', { error: (e as Error).message }));
        }
      }
      if (stopped()) return;
      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(captureUrl);
      await ctx.audioWorklet.addModule(playbackUrl);
      if (stopped()) return;

      this.outputGainNode = new GainNode(ctx);
      this.playback = new AudioWorkletNode(ctx, 'mumh5-playback', { numberOfInputs: 0, outputChannelCount: [2] });
      this.wait = WAIT_MS;
      this.playback.port.postMessage({ jitterMs: this.bufferMs });
      this.playback.port.postMessage({ volume: this.settings.outputVolume });
      for (const [s, g] of this.sessionGains) this.playback.port.postMessage({ session: s, gain: g });
      this.playback.connect(this.outputGainNode).connect(ctx.destination);
      this.direct = true;

      this.inputGainNode = new GainNode(ctx, { gain: this.settings.inputGain });
      this.capture = new AudioWorkletNode(ctx, 'mumh5-capture', { numberOfOutputs: 0 });
      this.capture.port.onmessage = e => this.onFrame(e.data.frame, e.data.rms);
      this.inputGainNode.connect(this.capture);

      ctx.addEventListener('statechange', () => {
        if (this.ctx !== ctx) return;
        connLog.add(`audio ${ctx.state}`);
        if ((ctx.state as string) === 'interrupted') ctx.resume().catch(() => {});
      });
      // Not awaited: an output that does not answer must not keep the microphone closed
      void this.applyOutputDevice();
      // Not awaited: a browser may hold the request while the tab is hidden, and the watchdog
      // opens the microphone later if it did not come
      void this.syncInput();
      this.configureEncoder();
      // Safari can leave this pending outside a gesture; the wake handlers above finish it later
      ctx.resume().catch(() => {});
      this.levelTimer = setInterval(() => { this.level = this.levelRaw; this.watchdog(); }, 50);
      this.running = true;
      androidVoiceStart(t('android.inVoice'));
      this.syncAwake();
      // Not awaited: voice works with the browser's filter until the model is ready
      this.syncDenoise();
      await this.refreshDevices();
    } catch (e) {
      // Stopped meanwhile: the error is about the closed context, and a newer engine may run
      if (stopped()) return;
      this.engineError = (e as Error).message;
      await this.stop();
    }
  }

  private pendingStop: Promise<void> | null = null;

  stop(): Promise<void> {
    const earlier = this.pendingStop, halted = this.halt();
    return this.pendingStop = Promise.all([earlier, halted]).then(() => {});
  }

  // For whoever started the engine without a connection (the settings): ends it unless voice uses it
  stopUnused(): void {
    if (!this.client && !this.waiting) void this.stop();
  }

  private async halt(): Promise<void> {
    this.run++;
    this.endTransmission();
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.micOpen = false;
    this.noMicSince = 0;
    this.micMissing = false;
    // A request still out belongs to this graph; the next start asks anew
    this.inputRequest++;
    this.openingSince = 0;
    for (const d of this.decoders.values()) this.closeIncoming(d);
    this.decoders.clear();
    try { this.encoder?.close(); } catch { /* closed */ }
    this.encoder = null;
    this.denoiseRun++;
    this.denoiser = null;
    // A device that was too slow stays on the browser's filter until the setting changes
    if (this.denoise !== 'overloaded') this.denoise = 'off';
    this.stopOutputElement();
    // Let go of everything before waiting, so an engine started meanwhile keeps its own
    const ctx = this.ctx;
    this.ctx = null;
    this.outputGainNode = this.inputGainNode = null;
    this.capture = this.playback = null;
    this.running = false;
    androidVoiceStop();
    this.syncAwake();
    this.transmitting = false;
    this.talking = {};
    this.level = -100;
    await ctx?.close().catch(() => {});
  }

  private wasSilent = false;

  // Muted or deafened, by us or the server
  private silent(): boolean {
    const self = this.client?.self;
    return !!self && (self.selfMute || self.mute || self.suppress || self.selfDeaf || self.deaf);
  }

  // Deafened on the server with voice, by yourself or the server (background servers are deafened by us)
  get deafened(): boolean {
    const self = this.client?.self;
    return !!self && (self.selfDeaf || self.deaf);
  }

  // The microphone is not needed while we cannot talk anyway (muted or deafened, by us or the server)
  private micWanted(): boolean {
    // The Android app cannot open the microphone again with the screen off (getUserMedia just waits),
    // so unmuting from the notification would not bring it back
    if (!this.settings.releaseMicMuted || this.testing || inAndroidShell()) return true;
    return this.waiting ? this.waiting.mic : !this.silent();
  }

  // Opens or gives back the microphone as the mute state asks. restart: open it anew (settings changed).
  private async syncInput(restart = false): Promise<void> {
    if (!this.ctx) return;
    const wanted = this.micWanted();
    // A request still out is not doubled (the self state arriving after connect would do that);
    // the watchdog asks again if it is never answered
    if (wanted && (restart || (!this.stream && !this.openingSince))) return this.restartInput();
    if (!wanted && this.stream) {
      this.endTransmission();
      this.source?.disconnect();
      this.source = null;
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
      this.micOpen = false;
      this.levelRaw = -100;
    }
  }

  private async restartInput(): Promise<void> {
    if (!this.ctx || !this.inputGainNode) return;
    // The graph this request is for; a stop and a new start can replace it while the browser answers
    const ctx = this.ctx, gain = this.inputGainNode;
    // Nothing more comes from the old microphone; the new one starts its own transmission
    this.endTransmission();
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.micOpen = false;
    const s = this.settings;
    const browserNoise = this.browserNoise();
    let stream: MediaStream;
    // Only the newest request counts, also for the time it took
    const request = ++this.inputRequest;
    const since = this.openingSince = performance.now();
    const chosen = s.inputDevice && s.inputDevice !== 'default' ? s.inputDevice : null;
    const open = (id: string | null) => navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: id ? { exact: id } : undefined,
        echoCancellation: s.echoCancellation,
        noiseSuppression: browserNoise,
        autoGainControl: s.autoGainControl,
        channelCount: 1,
        sampleRate: SAMPLE_RATE
      }
    });
    try {
      stream = await open(chosen).catch(e => {
        // Unplugged: the default stands in. onDevices goes back once the chosen one returns.
        const gone = chosen && ['OverconstrainedError', 'NotFoundError'].includes((e as Error).name);
        if (!gone || request !== this.inputRequest) throw e;
        connLog.add('chosen microphone is not there, using the default');
        return open(null);
      });
    } catch (e) {
      if (request !== this.inputRequest) return;
      this.openingSince = 0;
      this.inputError = t('voice.micUnavailable', { error: (e as Error).message || (e as Error).name });
      connLog.add(`microphone unavailable (${(e as Error).name})${document.hidden ? ' while the page was hidden' : ''}`);
      return;
    }
    const waited = performance.now() - since;
    if (waited > 3000) connLog.add(`microphone request answered after ${Math.round(waited / 1000)} s`);
    // A newer request replaced this one: it decides
    if (request !== this.inputRequest) return stream.getTracks().forEach(t => t.stop());
    this.openingSince = 0;
    this.autoOpens = this.rebuilds = 0;
    // Muted again, opened a second time, or the audio graph replaced while the browser was getting the microphone
    if (this.ctx !== ctx || this.inputGainNode !== gain || this.stream || !this.micWanted()) return stream.getTracks().forEach(t => t.stop());
    this.stream = stream;
    this.lastFrameAt = this.lastSoundAt = performance.now();
    this.silence.opened([stream.getAudioTracks()[0]?.getSettings().deviceId, s.echoCancellation, s.autoGainControl, s.noiseSuppression, s.noiseEngine].join());
    // The browser or the sound server can end the microphone (a device change, the audio service
    // restarting, suspend). Nothing else would notice: playback is a separate path.
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream !== stream) return;
        connLog.add('microphone ended by the browser, opening it again');
        this.reopenInput();
      });
      track.addEventListener('mute', () => { if (this.stream === stream) connLog.add('microphone muted by the system'); });
      track.addEventListener('unmute', () => { if (this.stream === stream) connLog.add('microphone unmuted by the system'); });
    }
    this.micNoise = browserNoise;
    this.micOpen = true;
    // A silent microphone stays reported until sound comes (onSilence)
    if (this.inputError !== t('voice.micSilent')) this.inputError = '';
    this.source = ctx.createMediaStreamSource(this.stream);
    this.source.connect(gain);
    this.refreshDevices();
    // The model became ready, or failed, while the browser was getting the microphone
    this.applyMicNoise();
  }

  // A browser may keep the track of an unplugged microphone live and feed it silence, so a device that
  // went away is noticed here, and the microphone opened again (the default device then)
  private async checkMicDevice(): Promise<void> {
    const track = this.stream?.getAudioTracks()[0];
    const id = track?.getSettings().deviceId;
    if (!track) {
      connLog.add('audio devices changed');
      // The one that was missing may be here now
      if (this.running && !this.openingSince && this.micWanted()) this.reopenNow();
      return;
    }
    if (!id) return connLog.add('audio devices changed');
    if (this.useReturnedMic()) return;
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => null);
    if (!all || this.stream?.getAudioTracks()[0] !== track) return;
    if (all.some(d => d.kind === 'audioinput' && d.deviceId === id)) return connLog.add('audio devices changed');
    connLog.add('audio devices changed, the microphone in use is gone, opening it again');
    this.reopenNow();
  }

  // Without the wait between tries: something changed, so this one can work
  private reopenNow(): void {
    this.autoOpens = 0;
    this.lastHeal = -Infinity;
    this.reopenInput();
  }

  // One line for the connection log: what the microphone and the audio engine do right now
  private health(): string {
    const now = performance.now();
    const track = this.stream?.getAudioTracks()[0];
    let mic: string;
    if (this.openingSince) mic = `microphone requested ${Math.round((now - this.openingSince) / 1000)} s ago`;
    else if (!this.stream) mic = this.micWanted() ? 'microphone not open' : 'microphone given back while muted';
    else if (now - this.lastFrameAt > 2000) mic = 'microphone gives no audio frames';
    else if (now - this.lastSoundAt > 2000) mic = `microphone gives only silence for ${Math.round((now - this.lastSoundAt) / 1000)} s`;
    else mic = 'microphone gives audio';
    if (track && (track.readyState !== 'live' || track.muted || !track.enabled)) mic += ` (track ${track.readyState}${track.muted ? ', muted' : ''}${track.enabled ? '' : ', disabled'})`;
    return `voice: ${mic}, audio ${this.ctx?.state ?? 'closed'}, ${this.noiseState()}, ${this.stats.sent} packets sent`;
  }

  private noiseState(): string {
    return `noise model ${this.denoise}${this.denoiser && this.denoisePaused ? ' (paused)' : ''}`;
  }

  // Where the audio is lost, for the log: what reaches the capture (zeros or not a number), the
  // microphone before gain and noise model in this audio context, and in a new one
  private async probe(): Promise<string> {
    const parts = [`capture gets ${Number.isNaN(this.lastRms) ? 'not a number' : 'zeros'}`];
    const ctx = this.ctx, source = this.source, stream = this.stream;
    if (!ctx || !source || !stream) return parts.join(', ');
    const read = (a: AnalyserNode) => {
      const samples = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(samples);
      return describeSamples(samples);
    };
    const here = new AnalyserNode(ctx, { fftSize: 2048 });
    source.connect(here);
    let fresh: AudioContext | null = null;
    let there: AnalyserNode | null = null;
    try {
      fresh = new AudioContext();
      there = new AnalyserNode(fresh, { fftSize: 2048 });
      fresh.createMediaStreamSource(stream).connect(there);
      void fresh.resume().catch(() => {});
    } catch (e) {
      parts.push(`no new audio context (${(e as Error).name})`);
    }
    await new Promise(r => setTimeout(r, 300));
    parts.push(`microphone in this audio context ${read(here)}`);
    try { source.disconnect(here); } catch { /* replaced meanwhile */ }
    // A context the browser holds suspended reads zeros, which would say nothing
    if (fresh && there) parts.push(`in a new one ${fresh.state === 'running' ? read(there) : fresh.state}`);
    void fresh?.close().catch(() => {});
    parts.push(this.noiseState());
    return parts.join(', ');
  }

  // ─── Noise suppression ──────────────────────────────────────────────────────

  // Two filters in a row damage speech, so the browser's runs only without the model
  private browserNoise(): boolean {
    return this.settings.noiseSuppression && !this.denoiser;
  }

  private applyMicNoise(): void {
    if (this.stream && this.micNoise !== this.browserNoise()) this.syncInput(true);
  }

  private routeMic(): void {
    // The microphone gain comes first, so the model sees the level the user set
    if (!this.inputGainNode || !this.capture) return;
    this.inputGainNode.disconnect();
    this.inputGainNode.connect(this.denoiser ?? this.capture);
  }

  private async syncDenoise(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.inputGainNode) return;
    const s = this.settings;
    if (!s.noiseSuppression || s.noiseEngine !== 'deepfilter') {
      this.dropDenoiser();
      this.denoise = 'off';
      return;
    }
    if (this.denoiser || this.denoise === 'loading' || this.denoise === 'overloaded') return;
    const run = ++this.denoiseRun;
    this.denoise = 'loading';
    try {
      const { module, model } = await loadDeepFilter();
      if (run !== this.denoiseRun) return;
      await ctx.audioWorklet.addModule(denoiseUrl);
      if (run !== this.denoiseRun) return;
      const node = new AudioWorkletNode(ctx, 'mumh5-denoise', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 1, channelCountMode: 'explicit', processorOptions: { module, model }
      });
      node.port.onmessage = e => this.onDenoiser(node, run, e.data);
      node.onprocessorerror = () => this.onDenoiser(node, run, { failed: 'Processor error' });
    } catch (e) {
      console.warn('DeepFilterNet could not load:', e);
      if (run === this.denoiseRun) this.denoise = 'failed';
    }
  }

  private onDenoiser(node: AudioWorkletNode, run: number, msg: { ready?: boolean; failed?: string; overloaded?: boolean; restarted?: boolean }): void {
    if (run !== this.denoiseRun || !this.inputGainNode) return this.closeDenoiser(node);
    if (msg.restarted) return connLog.add('noise model gave samples that are not a number, restarted it');
    if (msg.ready) {
      if (this.capture) node.connect(this.capture);
      this.denoiser = node;
      this.denoise = 'on';
      this.denoisePaused = false;
      this.syncDenoisePause();
      this.routeMic();
      this.applyMicNoise();
      return;
    }
    if (msg.failed) console.warn('DeepFilterNet could not start:', msg.failed);
    connLog.add(msg.overloaded ? 'noise model too slow, using the browser filter' : `noise model failed (${msg.failed ?? 'unknown'})`);
    this.closeDenoiser(node);
    this.dropDenoiser();
    this.denoise = msg.overloaded ? 'overloaded' : 'failed';
  }

  private denoisePaused = false;

  // The filter's output matters only while it can be sent, heard (testing) or trigger the reminder
  // for speaking while muted. Otherwise it passes the microphone unfiltered, which saves most of the
  // processing time of an idle connection. Resuming is immediate.
  private syncDenoisePause(): void {
    const self = this.client?.self;
    const silent = this.silent();
    const reminder = this.settings.mode === 'vad' && !!self && (self.selfMute || self.mute) && !self.selfDeaf;
    const paused = !this.testing && silent && !reminder;
    if (!this.denoiser || paused === this.denoisePaused) return;
    this.denoisePaused = paused;
    this.denoiser.port.postMessage({ paused });
  }

  private dropDenoiser(): void {
    this.denoiseRun++;
    const node = this.denoiser;
    this.denoiser = null;
    this.routeMic();
    if (node) this.closeDenoiser(node);
    this.applyMicNoise();
  }

  private closeDenoiser(node: AudioWorkletNode): void {
    node.port.onmessage = null;
    node.onprocessorerror = null;
    node.disconnect();
    node.port.postMessage({ close: true });
  }

  // Android stops a page in the background unless it plays media it knows about, which shows as a
  // notification with controls. Web Audio alone does not count, so on phones the mix goes through
  // an audio element (the shell has its own service notification). Firefox can send only media
  // elements to another device (no setSinkId on the context), so there it does too while one is
  // chosen. The context's own output carries the mix until the element really plays, and again
  // whenever the element is paused (blocked autoplay, or the system took the audio).
  private wantsOutputElement(ctx: AudioContext): boolean {
    if (android && !inAndroidShell()) return true;
    return !!this.sink && !('setSinkId' in ctx) && 'setSinkId' in HTMLMediaElement.prototype;
  }

  // Not played here: the device is set first, so nothing starts on the wrong one
  private startOutputElement(ctx: AudioContext): void {
    const out = this.outputGainNode;
    if (!out) return;
    const dest = ctx.createMediaStreamDestination();
    out.connect(dest);
    const el = new Audio();
    el.srcObject = dest.stream;
    const route = (viaElement: boolean) => {
      if (this.outputEl !== el) return;
      if (android) this.playingMedia = viaElement;
      if (viaElement && this.direct) { out.disconnect(ctx.destination); this.direct = false; }
      if (!viaElement && !this.direct) { out.connect(ctx.destination); this.direct = true; }
    };
    el.addEventListener('playing', () => { this.mediaNote('playing'); route(true); });
    el.addEventListener('pause', () => { this.mediaNote('paused'); route(false); });
    el.addEventListener('error', () => this.mediaNote(`error ${el.error?.code ?? ''}`.trim()));
    this.outputEl = el;
    this.outputDest = dest;
    this.mediaNote('started');
  }

  private lastMediaNote = '';

  // One line per change, not one per tap
  private mediaNote(text: string): void {
    if (text === this.lastMediaNote) return;
    this.lastMediaNote = text;
    connLog.add(`voice media element ${text}`);
  }

  private stopOutputElement(): void {
    const el = this.outputEl;
    const dest = this.outputDest;
    this.outputEl = null;
    this.outputDest = null;
    this.lastMediaNote = '';
    this.playingMedia = false;
    if (!el) return;
    el.pause();
    el.srcObject = null;
    const out = this.outputGainNode;
    if (!out || !this.ctx || this.ctx.state === 'closed') return;
    if (dest) out.disconnect(dest);
    if (!this.direct) { out.connect(this.ctx.destination); this.direct = true; }
  }

  private async applyOutputDevice(): Promise<void> {
    const device = this.sink;
    const ctx = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    this.outputError = '';
    if (ctx) {
      const want = this.wantsOutputElement(ctx);
      if (want && !this.outputEl) this.startOutputElement(ctx);
      else if (!want && this.outputEl) this.stopOutputElement();
    }
    const el = this.outputEl as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el) {
      try {
        if (el.setSinkId) await el.setSinkId(device);
      } catch (e) {
        // Only the element carries voice where the context cannot change its device
        if (this.ctx === ctx && !ctx?.setSinkId) this.outputError = t('voice.outputUnavailable', { error: (e as Error).message });
      }
      if (this.outputEl === el && el.paused) el.play().catch(e => this.mediaNote(`blocked (${(e as Error).name}), waiting for a tap`));
    }
    if (!ctx?.setSinkId) return;
    try {
      await ctx.setSinkId(device);
    } catch (e) {
      // The error of a closed context says nothing about a newer one
      if (this.ctx === ctx) this.outputError = t('voice.outputUnavailable', { error: (e as Error).message });
    }
  }

  // ─── Connection ─────────────────────────────────────────────────────────────

  attach(client: MumbleClient): void {
    this.unsubscribe.forEach(off => off());
    this.client = client;
    this.endWaiting();
    this.autoOpens = this.rebuilds = 0;
    // Kept through an engine restart (the silence steps go on) and a reconnect
    this.resetSilence();
    this.quietLogged = false;
    this.wasSilent = this.silent();
    this.stats = { sent: 0, received: 0, decoded: 0, lost: 0 };
    this.unsubscribe = [
      client.on('voice', raw => { if (this.client === client) this.receive(raw); }),
      client.on('userRemove', u => this.dropSession(u.session)),
      client.on('user', u => {
        if (this.client !== client || u.session !== client.session) return;
        const silent = this.silent();
        if (this.wasSilent && !silent) this.autoOpens = this.rebuilds = 0;
        this.wasSilent = silent;
        if (!this.silenceMatters()) this.resetSilence();
        this.syncInput();
        this.syncDenoisePause();
      })
    ];
    this.limitBitrate();
    this.syncDenoisePause();
    this.start();
    // An engine kept through a reconnect has the microphone as it was before
    void this.syncInput();
  }

  // Set while the server reconnects by itself: the engine stays, and the microphone if it was open.
  // A browser may not open it again while the page is hidden, and then nobody would hear you.
  private waiting: { mic: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  private endWaiting(): void {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
  }

  // retrying: an automatic reconnect follows. Called again before each try, which changes nothing.
  detach(retrying = false): void {
    if (retrying && this.waiting) return;
    this.endWaiting();
    if (retrying && this.client) {
      this.waiting = { mic: !this.silent(), timer: setTimeout(() => {
        connLog.add('still not connected, giving the microphone back');
        this.detach();
      }, KEEP_MS) };
    }
    this.endTransmission();
    this.unsubscribe.forEach(off => off());
    this.unsubscribe = [];
    this.client = null;
    for (const s of [...this.decoders.keys()]) this.dropSession(s);
    this.playback?.port.postMessage({ clear: true });
    this.talking = {};
    this.transmitting = false;
    this.syncDenoisePause();
    // Release the microphone while not connected (unless testing it)
    if (!this.testing && !this.waiting) {
      this.resetSilence();
      this.stop();
    }
  }

  // Opus bitrate that keeps bitrate plus packet overhead inside the server's per-user limit
  private allowedBitrate(): number {
    const max = this.client?.maxBandwidth ?? 0;
    const overhead = PACKET_OVERHEAD_BYTES * 8 * (1000 / this.settings.frameMs);
    return Math.min(this.settings.bitrate, max ? Math.max(8000, max - overhead) : Infinity);
  }

  private limitBitrate(): void {
    if (this.allowedBitrate() !== this.effectiveBitrate) this.configureEncoder();
  }

  // ─── Sending ────────────────────────────────────────────────────────────────

  private encoderConfig(): AudioEncoderConfig {
    return {
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: 1,
      bitrate: this.effectiveBitrate || this.allowedBitrate(),
      opus: { frameDuration: this.settings.frameMs * 1000, complexity: 10, usedtx: false }
    } as AudioEncoderConfig;
  }

  private configureEncoder(): void {
    this.effectiveBitrate = this.allowedBitrate();
    if (!this.ctx) return;
    try { this.encoder?.close(); } catch { /* closed */ }
    if (this.opus) {
      this.encoder = new WasmEncoder(this.opus, this.effectiveBitrate, this.settings.frameMs, packet => this.onPacket(packet));
      return;
    }
    const encoder = new AudioEncoder({
      output: chunk => this.onEncoded(chunk),
      // A browser may take back the codec of a tab in the background that sat idle (quiet in voice
      // activity mode); onFrame builds a new one when speech starts. Only a fault while talking is shown.
      error: e => {
        if (e.name === 'QuotaExceededError') return;
        connLog.add(`encoder failed: ${e.message}`);
        if (this.open) this.engineError = `Encoder: ${e.message}`;
      }
    });
    encoder.configure(this.encoderConfig());
    this.encoder = encoder;
  }

  private autoOpens = 0;         // tries by the watchdog since the last connection or success
  private openingSince = 0;     // a request for the microphone is out since then, 0 when none
  private lastFrameAt = 0;       // when the capture worklet last delivered audio
  private lastSentAt = 0;        // when a voice packet last left
  private talkingSince = 0;
  private lastHeal = -Infinity;
  private rebuilds = 0;          // audio engine restarts since the microphone last opened
  private lastRms = 0;           // of the last capture frame; NaN when it held samples that are not a number
  private inputRequest = 0;      // counts microphone requests; an answer to an older one is dropped
  private lastSoundAt = 0;       // the last capture frame that was not exact silence
  private readonly silence = new MicSilence();

  // Opens the microphone anew, at most every 5 seconds so a device that cannot work does not loop
  private reopenInput(): void {
    const now = performance.now();
    if (now - this.lastHeal < 5000) return;
    this.lastHeal = now;
    this.syncInput(true);
  }

  private noMicSince = 0;

  // Also with the page hidden, where the browser may never answer: you hear others, they do not hear you
  private noteMissingMic(now: number): void {
    if (this.stream || !this.client?.self || this.silent()) {
      this.noMicSince = 0;
      this.micMissing = false;
      return;
    }
    this.noMicSince ||= now;
    if (this.micMissing || now - this.noMicSince < NO_MIC_MS) return;
    this.micMissing = true;
    connLog.add(`connected without a microphone for ${NO_MIC_MS / 1000} s, others cannot hear you`);
  }

  // Two things that fail without any event: the microphone going quiet for good (no audio frames
  // although it is open), and speech that reaches the encoder but never leaves
  private watchdog(): void {
    const now = performance.now();
    this.tendDevices(now);
    this.noteMissingMic(now);
    // Wanted but not open: the request failed or was held while the page was hidden (a reconnect
    // that happened in the background), or never came. Only tried with the page visible, where the
    // browser answers; a request still out after 10 s is tried again.
    // At most three tries, so a microphone that is denied or missing does not ask over and over;
    // unmuting or coming back to the page gives three more
    if (this.running && !this.stream && !document.hidden && this.micWanted() && now - this.lastHeal > 5000) {
      const unanswered = !!this.openingSince && now - this.openingSince > 10000;
      if (this.autoOpens < 3 && (!this.openingSince || unanswered)) {
        this.autoOpens++;
        connLog.add(unanswered ? 'microphone request unanswered for 10 s, asking again' : 'microphone is not open, opening it');
        this.openingSince = 0;
        this.reopenInput();
      } else if (unanswered && !this.rebuilds) {
        // Firefox can stop answering for the microphone after it ended it; a reload fixed that,
        // so first try what a reload renews: the audio context with everything in it
        this.rebuilds++;
        connLog.add('microphone requests unanswered, restarting the audio engine');
        void this.rebuild();
      } else if (unanswered && !this.inputError) {
        connLog.add('microphone requests still unanswered after restarting the audio engine');
        this.inputError = t('voice.micStuck');
      }
    }
    if (this.micOpen && this.ctx?.state === 'running' && now - this.lastFrameAt > 2000) {
      connLog.add('microphone gave no audio for 2 s, opening it again');
      this.lastFrameAt = now;
      this.reopenInput();
    }
    if (this.transmitting && now - this.talkingSince > 2000 && now - this.lastSentAt > 2000) {
      this.lastSentAt = now;
      this.rebuildEncoder('speech was not sent for 2 s');
    }
  }

  // Muted or deafened, a silent microphone is no fault: many headsets give exact zeros while muted on
  // the device, and restarting the engine for it would interrupt the people you hear. Nor
  // while waiting for a reconnect: nobody hears you then, and attach() starts the count anew.
  private silenceMatters(): boolean {
    return this.testing || (!this.waiting && !this.silent());
  }

  private silenceRun = 0;
  private quietLogged = false;

  // Silence counts from the start again, and what was said about it is gone
  private resetSilence(): void {
    this.silenceRun++;
    this.silence.restart();
    this.micNote = '';
    if (this.inputError === t('voice.micSilent')) this.inputError = '';
  }

  private async onSilence(report: ReturnType<MicSilence['frame']>): Promise<void> {
    if (report === 'reopen' || report === 'rebuild') {
      const client = this.client, ctx = this.ctx, run = this.silenceRun, asked = performance.now();
      const found = await this.probe();
      // Gone, replaced, muted or hidden while probing, or somebody spoke
      if (this.client !== client || this.ctx !== ctx || this.silenceRun !== run || document.hidden || this.lastSoundAt > asked) return;
      if (report === 'reopen') {
        connLog.add(`microphone gives only silence (${found}), opening it again`);
        this.reopenNow();
      } else {
        // What a reload renews: the audio context, the noise model and the microphone
        connLog.add(`microphone still gives only silence (${found}), restarting the audio engine`);
        void this.rebuild();
      }
    } else if (report === 'stuck') {
      connLog.add(`microphone still gives only silence after restarting the audio engine (${this.noiseState()})`);
      this.inputError = t('voice.micSilent');
    } else if (report === 'quiet') {
      // Once, since a noise gate does this at every pause
      if (!this.quietLogged) connLog.add(`microphone gives only silence, which may be normal for it (${this.noiseState()})`);
      this.quietLogged = true;
      this.micNote = t('voice.micQuiet');
    } else if (report === 'back') {
      if (!this.micNote) connLog.add('microphone gives audio again');
      this.micNote = '';
      if (this.inputError === t('voice.micSilent')) this.inputError = '';
    }
  }

  // Everything a reload would make anew, for the same connection
  private async rebuild(): Promise<void> {
    const client = this.client;
    await this.stop();
    if ((client || this.waiting) && this.client === client) await this.start();
  }

  private lastRebuild = 0;

  // The one way to make the encoder again (closed by the browser or failed, or sending nothing).
  // At most once a second, so a codec that cannot start does not make a loop.
  private rebuildEncoder(why: string): boolean {
    const now = performance.now();
    if (!this.ctx || now - this.lastRebuild < 1000) return false;
    this.lastRebuild = now;
    connLog.add(`encoder rebuilt: ${why}`);
    try { this.configureEncoder(); } catch (e) { this.engineError = `Encoder: ${(e as Error).message}`; }
    return this.encoder?.state === 'configured';
  }

  private encoderReady(): boolean {
    return this.encoder?.state === 'configured' || this.rebuildEncoder('encoder was closed');
  }

  private canTalk(): boolean {
    const self = this.client?.self;
    return !!self && this.client!.synced && !self.selfMute && !self.mute && !self.suppress && !self.selfDeaf && !self.deaf;
  }

  private onFrame(frame: Float32Array<ArrayBuffer>, rms: number): void {
    this.lastFrameAt = performance.now();
    const db = rms > 0 ? 20 * Math.log10(rms) : -100;
    this.levelRaw = Math.max(-100, db);
    const now = performance.now();
    const s = this.settings;
    this.lastRms = rms;
    if (rms > 0) this.lastSoundAt = now;
    // A gain of zero makes the silence itself. With the page hidden an open microphone is never given
    // up for this: the browser may not open it again, and one muted on the device would have come back.
    if (this.micOpen && s.inputGain > 0 && !document.hidden && this.silenceMatters()) {
      const report = this.silence.frame(rms, now);
      if (report) void this.onSilence(report);
    }

    if (this.testing) this.playback?.port.postMessage({ session: -1, pcm: frame.slice() });

    let wanted: boolean;
    if (s.mode === 'continuous') wanted = true;
    else if (s.mode === 'ptt') wanted = this.pttDown;
    else {
      if (db > s.vadThreshold) this.lastVoiceAt = now;
      wanted = now - this.lastVoiceAt < s.vadHoldMs;
    }
    // Speaking into a muted microphone: remind, at most every 8 seconds
    const self = this.client?.self;
    if (wanted && s.mode === 'vad' && self && (self.selfMute || self.mute) && !self.selfDeaf && now - this.lastMutedReminder > 8000) {
      this.lastMutedReminder = now;
      this.onTalkingWhileMuted?.();
    }
    // Not while testing: that is for your own ears. Frames of a closed microphone may still arrive.
    wanted &&= this.micOpen && !this.testing && this.canTalk() && this.encoderReady();

    if (wanted && !this.open) { this.open = true; this.transmitting = true; this.talkingSince = this.lastSentAt = performance.now(); }
    if (!wanted && this.open) { this.endTransmission(); return; }
    if (!this.open) return;

    const encoder = this.encoder!;
    if (encoder instanceof WasmEncoder) return encoder.push(frame);
    const data = new AudioData({
      format: 'f32-planar', sampleRate: SAMPLE_RATE, numberOfFrames: FRAME, numberOfChannels: 1,
      timestamp: this.sampleTime, data: frame
    });
    this.sampleTime += 10000;
    encoder.encode(data);
    data.close();
  }

  private onEncoded(chunk: EncodedAudioChunk): void {
    const opus = new Uint8Array(chunk.byteLength);
    chunk.copyTo(opus);
    this.onPacket(opus);
  }

  private onPacket(opus: Uint8Array): void {
    if (this.stopping) { this.held.push(opus); return; }
    this.sendPacket(opus, false);
  }

  private sendPacket(opus: Uint8Array, last: boolean): void {
    const client = this.client;
    if (!client) return;
    this.lastSentAt = performance.now();
    if (this.engineError) this.engineError = '';  // it works again
    client.sendVoice(encodeVoice({ target: 0, frame: this.frameCounter, opus, last }, client.protobufVoice));
    this.frameCounter += this.settings.frameMs / 10;
    this.stats.sent++;
  }

  // Flush what the encoder still holds and mark the final packet, so receivers end the stream cleanly
  private endTransmission(): void {
    if (!this.open) return;
    this.open = false;
    this.transmitting = false;
    const enc = this.encoder;
    if (!enc || enc.state !== 'configured') return;
    this.stopping = true;
    enc.flush().then(() => {
      const held = this.held;
      this.held = [];
      this.stopping = false;
      held.forEach((opus, i) => this.sendPacket(opus, i === held.length - 1));
      if (!held.length) this.sendPacket(new Uint8Array(0), true);
    }).catch(() => { this.stopping = false; this.held = []; });
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (e.code !== this.settings.pttKey || e.repeat) return;
    // Typing in a text field does not trigger push to talk
    const t = e.target as HTMLElement | null;
    if (down && t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (this.pttDown === down) return;
    this.pttDown = down;
    if (this.settings.mode === 'ptt' && this.client) {
      const self = this.client.self;
      if (down && self && (self.selfMute || self.mute)) this.onTalkingWhileMuted?.();
      else this.onPtt?.(down);
    }
  }

  // ─── Receiving ──────────────────────────────────────────────────────────────

  private receive(raw: Uint8Array): void {
    const p = decodeVoice(raw);
    if (!p) return;
    this.stats.received++;
    const self = this.client?.self;
    if (!this.ctx || !this.playback || self?.selfDeaf || self?.deaf) return;
    const user = this.client?.users.get(p.session);
    if (user && this.settings.localMutes[userKey(user)]) return;

    const d = this.incoming(p.session);
    const now = performance.now(), late = d.order.late;
    this.decode(p.session, d, d.order.push(p.opus, p.frame, opusFrames(p.opus), p.last, now, this.wait));
    if (d.order.late > late) this.setWait(Math.min(MAX_WAIT_MS, this.wait + 10), now);
    else if (this.wait > WAIT_MS && now - this.waitSetAt > WAIT_CALM_MS) this.setWait(this.wait - 10, now);
    if (d.wait) clearTimeout(d.wait);
    d.wait = d.order.waiting ? setTimeout(() => {
      d.wait = null;
      if (this.decoders.get(p.session) === d) this.decode(p.session, d, d.order.due(Infinity, 0));
    }, this.wait) : null;

    if (!this.talking[p.session]) this.talking[p.session] = true;
    if (d.timer) clearTimeout(d.timer);
    // Speaking ends with the terminator, or when packets stop arriving
    d.timer = setTimeout(() => { delete this.talking[p.session]; }, p.last ? this.bufferMs + 60 : 400);
  }

  private wait = WAIT_MS;
  private waitSetAt = 0;

  // The buffer grows with the wait, so waiting does not make it run dry
  private setWait(ms: number, now: number): void {
    this.waitSetAt = now;
    if (ms === this.wait) return;
    this.wait = ms;
    this.playback?.port.postMessage({ jitterMs: this.bufferMs, network: true });
  }

  private get bufferMs(): number { return this.settings.jitterMs + this.wait - WAIT_MS; }

  private incoming(session: number): Incoming {
    const known = this.decoders.get(session);
    if (known) return known;
    const d: Incoming = { decoder: this.makeDecoder(session), order: new VoiceOrder(), gaps: new Map(), timer: null, wait: null };
    this.decoders.set(session, d);
    const user = this.client?.users.get(session);
    if (user) this.setSessionGain(session, this.settings.userVolumes[userKey(user)] ?? 1);
    return d;
  }

  private makeDecoder(session: number): AudioDecoder | WasmDecoder {
    if (this.opus) return new WasmDecoder(this.opus);
    const decoder: AudioDecoder = new AudioDecoder({
      output: data => this.onDecoded(session, data),
      error: () => { if (this.decoders.get(session)?.decoder === decoder) this.replaceDecoder(session, 'decoder failed'); }
    });
    decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
    return decoder;
  }

  private decode(session: number, d: Incoming, packets: Ordered<Uint8Array>[]): void {
    for (const p of packets) {
      if (p.gap) this.stats.lost++;
      const gap = p.gap * FRAME;
      if (d.decoder instanceof WasmDecoder) {
        const pcm = d.decoder.decode(p.item);
        if (pcm) this.play(session, pcm, gap);
        if (p.last) this.playback?.port.postMessage({ end: session });
        continue;
      }
      // The browser took the decoder back (a tab in the background): start a new one
      if (d.decoder.state === 'closed') this.replaceDecoder(session, 'decoder was closed');
      const decoder = d.decoder;
      try {
        const timestamp = p.frame * 10000;
        if (p.item.length) {
          if (gap) d.gaps.set(timestamp, gap);
          decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data: p.item }));
        }
        // The end counts once everything before it is decoded
        if (p.last) decoder.flush().then(() => {
          d.gaps.clear();
          if (this.decoders.get(session) === d) this.playback?.port.postMessage({ end: session });
        }).catch(() => { /* closed meanwhile */ });
      } catch { this.replaceDecoder(session, 'decoder failed'); }
    }
  }

  private play(session: number, pcm: Float32Array<ArrayBuffer>, gap: number): void {
    this.stats.decoded++;
    this.playback?.port.postMessage({ session, pcm, gap }, [pcm.buffer]);
  }

  private onDecoded(session: number, data: AudioData): void {
    const pcm = new Float32Array(data.numberOfFrames);
    data.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
    const gaps = this.decoders.get(session)?.gaps, gap = gaps?.get(data.timestamp) ?? 0;
    gaps?.delete(data.timestamp);
    data.close();
    this.play(session, pcm, gap);
  }

  private lastDecoderLog = 0;

  // The one way to replace a closed or failing decoder. The order of the packets goes on.
  private replaceDecoder(session: number, why: string): void {
    const now = performance.now();
    if (now - this.lastDecoderLog >= 1000) {
      this.lastDecoderLog = now;
      connLog.add(`${why}, replacing it`);
    }
    const d = this.decoders.get(session);
    if (!d) return;
    try { d.decoder.close(); } catch { /* closed */ }
    d.gaps.clear();
    d.decoder = this.makeDecoder(session);
  }

  private closeIncoming(d: Incoming): void {
    if (d.timer) clearTimeout(d.timer);
    if (d.wait) clearTimeout(d.wait);
    try { d.decoder.close(); } catch { /* closed */ }
  }

  private dropSession(session: number): void {
    const d = this.decoders.get(session);
    if (d) {
      this.closeIncoming(d);
      this.decoders.delete(session);
    }
    this.playback?.port.postMessage({ drop: session });
    delete this.talking[session];
  }

  // ─── Per-user controls ──────────────────────────────────────────────────────

  private setSessionGain(session: number, gain: number): void {
    this.sessionGains.set(session, gain);
    this.playback?.port.postMessage({ session, gain });
  }

  setUserVolume(user: { session: number; hash: string; name: string }, volume: number): void {
    this.settings.userVolumes[userKey(user)] = volume;
    this.save();
    this.setSessionGain(user.session, volume);
  }

  setLocalMute(user: { session: number; hash: string; name: string }, muted: boolean): void {
    if (muted) this.settings.localMutes[userKey(user)] = true;
    else delete this.settings.localMutes[userKey(user)];
    this.save();
    if (muted) this.dropSession(user.session);
  }

  setTesting(on: boolean): void {
    this.testing = on;
    if (!this.silenceMatters()) this.resetSilence();
    this.syncInput();
    this.syncDenoisePause();
    if (on) this.start();
    else {
      this.playback?.port.postMessage({ drop: -1 });
      this.stopUnused();
    }
  }
}

export const voice = new VoiceEngine();
