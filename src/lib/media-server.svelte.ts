// The media players of a server's channels, run by a mumble-media-application-gateway next to it. This side
// shows their state, asks for changes and, after a click on Listen, receives the sound and the
// picture. It is never the source. Without such a server nothing of this shows anywhere.
import {
  isMediaTicket, mayContact, mediaIdentity, mediaRoutes, MEDIA_API, newNonce, positionAt, readTicket,
  type MediaItem, type MediaLibrary, type MediaSettings, type MediaState
} from '../core/media-signal.ts';
import { RADIO, type Addon } from '../core/addon.ts';
import { stereoOpus } from '../core/stereo-opus.ts';
import { requestId } from '../core/mumpeer-signal.ts';
import type { RelayTransport } from '../core/transport.ts';
import { voice } from './audio/voice.svelte.ts';
import { AddonError, addons } from './addons.svelte.ts';
import { gathered, iceServers } from './ice.ts';
import type { RadioPlayer } from './radio.ts';
import { t } from './i18n.svelte.ts';
import type { Session } from './session.svelte.ts';
import { store } from './settings.svelte.ts';

const RETRY_MIN = 3000, RETRY_MAX = 60000;
const REJOIN = [1000, 3000, 8000];
const ANSWER_TIME = 40000;
const RESUME_WITHIN = 120000;
const STEADY = 60000;

export interface Listening {
  channel: number;
  state: 'connecting' | 'live' | 'waiting';
  route: 'relay' | 'direct' | null;
}

export class MediaError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

/** The reasons the media server gives, in the user's language. */
export function mediaErrorText(e: unknown): string {
  const code = e instanceof MediaError || e instanceof AddonError ? e.code : typeof e === 'string' ? e : '';
  switch (code) {
    case 'denied': return t('cm.error.denied');
    case 'stale': return t('cm.error.stale');
    case 'not-in-channel': return t('cm.error.notInChannel');
    case 'bad-url': return t('cm.error.badUrl');
    case 'blocked-address': return t('cm.error.blocked');
    case 'unreachable': return t('cm.error.unreachable');
    case 'unsupported': return t('cm.error.unsupported');
    case 'external-off': return t('cm.error.externalOff');
    case 'audio-off': return t('cm.error.audioOff');
    case 'files-off': return t('cm.error.filesOff');
    case 'addons-off': return t('cm.error.addonsOff');
    case 'not-playable': return t('cm.error.notPlayable');
    case 'video-off': return t('cm.error.videoOff');
    case 'not-allowed': return t('cm.error.notAllowed');
    case 'server-busy': case 'channel-full': return t('cm.error.busy');
    case 'queue-full': case 'library-full': return t('cm.error.full');
    case 'too-large': return t('cm.error.tooLarge');
    case 'storage-full': return t('cm.error.storage');
    case 'too-fast': return t('cm.error.tooFast');
    case 'empty': return t('cm.error.empty');
    case 'no-next': case 'no-previous': return t('cm.error.noMore');
    case 'bad-rule': return t('cm.error.badRule');
    case 'no-route': case 'relay-failed': case 'no-certificate': return t('cm.error.noRoute');
    case 'connection-lost': case 'relay-closed': return t('cm.error.lost');
    case 'source-failed': return t('cm.error.source');
    default: return t('cm.error.failed');
  }
}

export class MediaSession {
  /** Players of this server's channels, by channel. Empty without a media server. */
  channels = $state<Record<number, MediaState>>({});
  /** A media server answered and we are connected to it */
  available = $state(false);
  version = $state('');
  /** Host of a media server left alone because of the route setting */
  skipped = $state('');
  uploadMb = $state(0);
  features = $state<string[]>([]);
  /** The player for stations, while one plays */
  radio: RadioPlayer | null = null;
  /** The add-ons and stations agreed to since the last click on Listen (see addonConsent) */
  private agreed = $state.raw<readonly string[]>([]);
  /** The add-on cannot play the current title here */
  addonFailed = $state(false);
  listening = $state<Listening | null>(null);
  /** The picture, while there is one to show */
  picture = $state.raw<MediaStream | null>(null);
  hidden = $state(false);
  muted = $state(false);
  error = $state('');
  /** Counts up twice a second while something plays, for the time shown */
  beat = $state(0);

  private readonly session: Session;
  private relay: RelayTransport | null = null;
  private offRelay: (() => void) | null = null;
  private url = '';
  private token = '';
  private routes: string[] = [];
  private nonce = '';
  private ws: WebSocket | null = null;
  private calls = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private n = 0;
  private received = new Map<number, number>();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private delay = RETRY_MIN;
  private timer: ReturnType<typeof setInterval> | undefined;
  private audio: HTMLAudioElement | null = null;
  private pc: RTCPeerConnection | null = null;
  private rid = '';
  /** What the current connection runs over, also while it is being set up */
  private route: 'relay' | 'direct' | null = null;
  /** The media server's name for our current connection */
  private joined = '';
  private failUp: ((e: MediaError) => void) | null = null;
  private steady: ReturnType<typeof setTimeout> | undefined;
  /** Whether the media server was last told to send the picture */
  private toldPicture = false;
  private attempt = 0;
  private lost = 0;
  private waitingSince = 0;
  private rejoin: ReturnType<typeof setTimeout> | undefined;

  constructor(session: Session) { this.session = session; }

  // Finding the media server

  attach(relay: RelayTransport | null): void {
    this.close();
    this.relay = relay;
    this.offRelay = relay?.onRelayClose(rid => { if (rid === this.rid) this.broke(); }) ?? null;
  }

  /** Logged in (or the setting changed): say that we understand media servers, and wait. */
  start(): void {
    const client = this.session.client;
    if (!store.settings.mediaServer || !client?.synced || this.ws) return;
    this.nonce = newNonce();
    client.setPluginIdentity(mediaIdentity(this.nonce));
  }

  settingChanged(): void {
    if (store.settings.mediaServer) return this.start();
    if (this.nonce && this.session.client?.synced) this.session.client.setPluginIdentity('');
    this.nonce = '';
    this.disconnect();
  }

  /** The way for connections was changed in Settings: nothing may go on that it no longer allows. */
  policyChanged(): void {
    const setting = store.settings.screenShareRoute, host = this.session.server?.host;
    // Agreed to under another setting; "Mumpeer only" asks again
    if (setting === 'relay-only') this.agreed = [];
    if (this.skipped && setting !== 'relay-only') { this.skipped = ''; this.start(); return; }
    if (this.ws && host && !mayContact(setting, host, this.url)) {
      this.disconnect();
      this.skipped = new URL(this.url).host;
      return;
    }
    const { listening, route } = this;
    if (!listening || !route || this.allowedRoutes().includes(route)) return;
    this.hangUp();
    void this.join(listening.channel);
  }

  private allowedRoutes() {
    return mediaRoutes(store.settings.screenShareRoute, !!this.relay && !!this.session.self?.hash).filter(r => this.routes.includes(r));
  }

  ticket(html: string): void {
    const found = this.nonce && isMediaTicket(html) ? readTicket(html, this.nonce) : null;
    const host = this.session.server?.host;
    if (!found || !host || this.ws) return;
    const allowed = mayContact(store.settings.screenShareRoute, host, found.url);
    this.skipped = allowed ? '' : new URL(found.url).host;
    if (!allowed) { this.end(); return; }
    void this.connect(found.url, found.ticket);
  }

  private async connect(url: string, ticket: string): Promise<void> {
    const nonce = this.nonce;
    try {
      const answer = await fetch(`${url}/v1/capabilities`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
      const c = await answer.json();
      if (c?.service !== 'mumble-media-application-gateway' || !Array.isArray(c.api) || !c.api.includes(MEDIA_API)) return;
      if (this.nonce !== nonce || this.ws) return;
    } catch { return this.later(); }
    // The setting may have changed meanwhile
    if (!mayContact(store.settings.screenShareRoute, this.session.server?.host ?? '', url)) { this.end(); this.skipped = new URL(url).host; return; }
    this.url = url;
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/v1/ws`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: MEDIA_API, ticket }));
    ws.onmessage = e => { if (this.ws === ws) this.message(e.data); };
    ws.onclose = () => { if (this.ws === ws) this.away(); };
  }

  /** The media server is gone, or said goodbye. */
  private away(): void {
    const want = this.listening?.channel;
    this.disconnect();
    // Whoever listened goes on listening once it is back; they had agreed to it
    if (want != null) {
      this.listening = { channel: want, state: 'waiting', route: null };
      this.waitingSince = Date.now();
      playing.add(this);
    }
    this.later();
  }

  private later(): void {
    clearTimeout(this.retry);
    if (!this.nonce) return;
    // A new number makes the media server answer again, now or whenever it comes back
    this.retry = setTimeout(() => this.start(), this.delay);
    this.delay = Math.min(this.delay * 2, RETRY_MAX);
  }

  private message(data: unknown): void {
    let m: any;
    try { m = JSON.parse(String(data)); } catch { return; }
    switch (m.t) {
      case 'welcome':
        this.token = String(m.token);
        this.routes = Array.isArray(m.routes) ? m.routes : [];
        this.version = String(m.version ?? '');
        this.uploadMb = Number(m.uploadMb) || 0;
        this.features = Array.isArray(m.features) ? m.features : [];
        break;
      case 'ready':
        this.available = true;
        this.delay = RETRY_MIN;
        if (this.listening?.state === 'waiting') {
          const { channel } = this.listening;
          this.listening = null;
          playing.delete(this);
          // After a long time sound would come as a surprise
          const recent = Date.now() - this.waitingSince < RESUME_WITHIN;
          if (recent && this.channels[channel] && this.session.self?.channelId === channel) void this.begin(channel);
        }
        break;
      case 'bye': this.away(); break;
      case 'routes': this.routes = m.routes; break;
      case 'channel': {
        const state = m.state as MediaState;
        this.received.set(state.id, performance.now());
        this.channels[state.id] = state;
        if (this.listening?.channel === state.id) this.applyVolume();
        this.tick();
        break;
      }
      case 'gone':
        delete this.channels[m.channel];
        if (this.listening?.channel === m.channel) this.end();
        this.tick();
        break;
      case 'ended':
        // Not about one we already gave up
        if (!this.joined || m.id !== this.joined) break;
        if (m.reason === 'connection-lost' || m.reason === 'relay-closed') this.broke();
        else this.end();
        break;
      case 're': {
        const call = this.calls.get(m.n);
        this.calls.delete(m.n);
        if (m.ok) call?.resolve(m.result);
        else call?.reject(new MediaError(String(m.error)));
        break;
      }
    }
  }

  private ask<T = void>(type: string, fields: object = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return reject(new MediaError('failed'));
      const n = ++this.n;
      const timer = setTimeout(() => { this.calls.delete(n); reject(new MediaError('failed')); }, ANSWER_TIME);
      this.calls.set(n, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ ...fields, t: type, n }));
    });
  }

  private disconnect(): void {
    clearTimeout(this.retry);
    this.end();
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    for (const call of this.calls.values()) call.reject(new MediaError('failed'));
    this.calls.clear();
    this.available = false;
    this.skipped = '';
    this.channels = {};
    this.received.clear();
    this.tick();
  }

  /** Left the Mumble server. */
  close(): void {
    this.agreed = [];
    this.nonce = '';
    this.delay = RETRY_MIN;
    this.disconnect();
    this.offRelay?.();
    this.offRelay = null;
    this.relay = null;
    this.error = '';
  }

  /** For the server's information; '' when there is none to speak of. */
  get host(): string { return this.available ? new URL(this.url).host : ''; }

  // The shared player. The media server decides on every one of these.

  position(channel: number): number {
    void this.beat;
    const state = this.channels[channel];
    return state ? positionAt(state, this.received.get(channel) ?? 0, performance.now()) : 0;
  }

  private tick(): void {
    const moving = Object.values(this.channels).some(s => s.status === 'playing');
    if (moving && !this.timer) this.timer = setInterval(() => { this.beat++; }, 500);
    else if (!moving) { clearInterval(this.timer); this.timer = undefined; }
    this.beat++;
  }

  art(item: MediaItem | null | undefined): string | undefined { return item?.art ? `${this.url}/v1/art/${encodeURIComponent(item.art)}` : undefined; }

  /** Asks for a change; a refusal shows at the player. */
  async command(channel: number, type: string, fields: object = {}): Promise<boolean> {
    this.error = '';
    try {
      await this.ask(type, { rev: this.channels[channel]?.playRev, ...fields, channel });
      return true;
    } catch (e) {
      // Someone else was faster; what they did shows at once
      if (!(e instanceof MediaError && e.code === 'stale')) this.error = mediaErrorText(e);
      return false;
    }
  }
  /** The same for dialogs, which show the reason themselves. */
  request<T = void>(channel: number, type: string, fields: object = {}): Promise<T> { return this.ask<T>(type, { ...fields, channel }); }
  queue(channel: number): Promise<{ rev: number; items: MediaItem[] }> { return this.request(channel, 'queue.get'); }
  /** What to add for an address. The titles behind an add-on's link: only the add-on can look them up. */
  async source(channel: number, address: string): Promise<object> {
    const addon = this.addonFor(channel, address);
    return addon ? { addon: { id: addon.id, name: addon.name }, titles: await addons.find(addon, address) } : { url: address };
  }
  /** The add-on that takes this link here. */
  addonFor(channel: number, address: string): Addon | undefined { return this.channels[channel]?.allow.addons ? addons.forLink(address) : undefined; }
  library(channel: number): Promise<MediaLibrary> { return this.request(channel, 'library.get'); }
  settings(channel: number): Promise<MediaSettings> { return this.request(channel, 'settings.get'); }
  saveSettings(channel: number, settings: Partial<MediaSettings>): Promise<MediaSettings> { return this.request(channel, 'settings.set', { settings }); }

  upload(channel: number, file: File, progress: (part: number) => void): { done: Promise<MediaItem>; cancel: () => void } {
    const xhr = new XMLHttpRequest();
    const done = new Promise<MediaItem>((resolve, reject) => {
      if (this.uploadMb && file.size > this.uploadMb * 1024 * 1024) return reject(new MediaError('too-large'));
      xhr.open('PUT', `${this.url}/v1/channels/${channel}/files?name=${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.responseType = 'json';
      xhr.upload.onprogress = e => { if (e.lengthComputable) progress(e.loaded / e.total); };
      xhr.onload = () => (xhr.status === 201 ? resolve(xhr.response) : reject(new MediaError(xhr.response?.error ?? 'failed')));
      xhr.onerror = xhr.onabort = () => reject(new MediaError('failed'));
      xhr.send(file);
    });
    return { done, cancel: () => xhr.abort() };
  }

  // Titles for a player add-on: the media server keeps the time, the add-on here plays them

  /** The title to play here now, while we listen, when we have the add-on for it. */
  get addon(): { channel: number; item: MediaItem; status: MediaState['status'] } | null {
    const l = this.listening;
    const state = l?.state === 'live' ? this.channels[l.channel] : undefined;
    return state?.item?.addon && addons.get(state.item.addon.id) && state.status !== 'stopped' ? { channel: state.id, item: state.item, status: state.status } : null;
  }
  /** An add-on connects to others than the media server. "Mumpeer only" promises that this does not
   *  happen unnoticed, so there no "always" counts. */
  get addonAllowed(): boolean {
    const key = this.addonConsent;
    if (!key || this.agreed.includes(key)) return !!key;
    return store.settings.screenShareRoute !== 'relay-only' && (store.settings.channelAddons === 'always' || store.settings.agreedPlayers.includes(key));
  }
  /** What the person agrees to: an add-on or the radio, and the hosts the question named. Another
   *  station, or a new version of the add-on with other hosts, is another question. */
  private get addonConsent(): string {
    const id = this.addon?.item.addon?.id;
    return id ? `${id} ${this.addonHosts.join(',')}` : '';
  }
  /** Who sees our address when the current title plays here. */
  get addonHosts(): readonly string[] {
    const addon = this.addon?.item.addon;
    if (addon?.id !== RADIO) return addons.get(addon?.id)?.hosts ?? [];
    try { return [new URL(addon.key).hostname]; } catch { return []; }
  }
  agree(always: boolean): void {
    const key = this.addonConsent;
    if (!key) return;
    this.agreed = [...this.agreed, key];
    if (!always || store.settings.agreedPlayers.includes(key)) return;
    store.settings.agreedPlayers = [...store.settings.agreedPlayers, key];
    store.saveSettings();
  }
  /** Whether the media server sends media itself; otherwise listening needs no connection for it. */
  get sendsFiles(): boolean { return this.features.includes('files'); }
  report(item: string, fields: object): void { this.ask('report', { ...fields, item }).catch(() => {}); }
  /** Own and shared volume together, 0 to 1. */
  loudness(channel: number): number {
    const own = Math.min(1, Math.max(0, Number(store.settings.channelMediaVolume) || 0));
    return this.muted ? 0 : own * (this.channels[channel]?.volume ?? 100) / 100;
  }

  // Listening: only after a click, and only in our own channel

  /** After a click, which also means that add-ons ask again. */
  listen(channel: number): Promise<void> {
    this.agreed = [];
    return this.begin(channel);
  }

  private async begin(channel: number): Promise<void> {
    this.end();
    this.error = '';
    this.lost = 0;
    // One channel at a time across all servers, like voice
    for (const other of playing) if (other !== this) other.leave();
    await this.join(channel);
  }

  private async join(channel: number): Promise<void> {
    const attempt = ++this.attempt;
    const current = () => this.attempt === attempt;
    playing.add(this);
    this.listening = { channel, state: 'connecting', route: null };
    if (!this.sendsFiles) {
      try {
        const { id } = await this.ask<{ id: string }>('join', { channel, routes: [], video: this.toldPicture = this.wantsPicture });
        if (!current()) return;
        this.joined = id;
        this.listening = { channel, state: 'live', route: null };
        this.tellView();
      } catch (e) { if (current()) { this.end(); this.error = mediaErrorText(e); } }
      return;
    }
    const routes = this.allowedRoutes();
    let failure: unknown = new MediaError('no-route');
    for (const route of routes) {
      try {
        await this.open(channel, route, current);
        if (!current()) return;
        this.listening = { channel, state: 'live', route };
        // Breaks count together only when they follow each other
        this.steady = setTimeout(() => { this.lost = 0; }, STEADY);
        this.tellView();
        return;
      } catch (e) {
        if (!current()) return;
        failure = e;
        this.hangUp();
        // Another route does not change the server's mind
        if (e instanceof MediaError && !['relay-failed', 'connection-lost', 'no-certificate', 'no-route', 'failed'].includes(e.code)) break;
      }
    }
    if (!current()) return;
    if (this.lost > 0 && this.lost < REJOIN.length) return this.dropped();
    this.end();
    this.error = mediaErrorText(failure);
  }

  private async open(channel: number, route: 'relay' | 'direct', current: () => boolean): Promise<void> {
    this.route = route;
    this.toldPicture = this.wantsPicture;
    const offer = await this.ask<{ id: string; sdp: string; relay?: { host: string; tcp: number; fp: string; token: string } }>('join', { channel, routes: [route], video: this.toldPicture });
    if (!current()) return;
    this.joined = offer.id;
    let config: RTCConfiguration;
    if (route === 'relay') {
      const relay = this.relay;
      if (!relay || !offer.relay) throw new MediaError('relay-failed');
      const rid = this.rid = requestId();
      try {
        // The media server is always the other, high side of the pair
        await relay.relayOpen(rid, { host: offer.relay.host, tcp: offer.relay.tcp, fp: offer.relay.fp }, offer.relay.token, true);
        config = { iceServers: [await relay.relayTurn(rid, 0)], iceTransportPolicy: 'relay' };
      } catch { throw new MediaError('relay-failed'); }
      if (!current()) { relay.relayClose(rid); return; }
    } else {
      config = { iceServers: await iceServers(store.settings.screenShareRoute === 'direct-only') };
      if (!current()) return;
    }
    const pc = this.pc = new RTCPeerConnection(config);
    const up = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new MediaError('connection-lost')), 20000);
      this.failUp = e => { clearTimeout(timer); reject(e); };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') { clearTimeout(timer); resolve(); }
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          clearTimeout(timer);
          reject(new MediaError('connection-lost'));
          if (this.pc === pc && this.listening?.state === 'live') this.dropped();
        }
      };
    });
    up.catch(() => {});
    pc.ontrack = e => { if (this.pc === pc) this.track(e.track); };
    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    await pc.setLocalDescription({ type: 'answer', sdp: stereoOpus((await pc.createAnswer()).sdp ?? '', 320_000) });
    await gathered(pc);
    if (!current()) return;
    await this.ask('answer', { id: offer.id, sdp: pc.localDescription?.sdp });
    await up;
  }

  private track(track: MediaStreamTrack): void {
    const stream = new MediaStream([track]);
    if (track.kind === 'video') { this.picture = stream; return; }
    // Played on its own, never through the voice engine: no noise filter, no gain, no way back
    // into the microphone's path
    const audio = this.audio = new Audio();
    audio.srcObject = stream;
    this.applyVolume();
    this.applyDevice();
    audio.play().catch(() => { this.error = t('cm.error.blockedSound'); });
  }

  applyVolume(): void {
    const channel = this.listening && this.channels[this.listening.channel];
    if (!this.audio) return;
    const own = Math.min(1, Math.max(0, Number(store.settings.channelMediaVolume) || 0));
    this.audio.volume = own * (channel ? channel.volume : 100) / 100;
    this.audio.muted = this.muted;
  }
  applyDevice(): void {
    const device = voice.settings.outputDevice;
    this.radio?.setDevice(device === 'default' ? '' : device);
    const audio = this.audio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    audio?.setSinkId?.(device === 'default' ? '' : device).catch(() => { /* the system's device then */ });
  }
  setVolume(v: number): void { store.settings.channelMediaVolume = v; this.muted = false; this.applyVolume(); }
  toggleMute(): void { this.muted = !this.muted; this.applyVolume(); }

  /** Without the picture the media server does not send it either. */
  showPicture(on: boolean): void { this.hidden = !on; this.tellView(); }
  /** The player above the chat, picture and controls. The sound goes on without it. */
  showPlayer(on: boolean): void {
    store.settings.mediaPlayerHidden = !on;
    store.saveSettings();
    this.tellView();
  }
  private get wantsPicture(): boolean { return !this.hidden && !store.settings.mediaPlayerHidden; }
  /** A change while connecting is told once the connection is there. */
  private tellView(): void {
    if (this.listening?.state !== 'live' || this.toldPicture === this.wantsPicture) return;
    this.toldPicture = this.wantsPicture;
    this.ask('view', { video: this.toldPicture }).catch(() => {});
  }

  private hangUp(): void {
    clearTimeout(this.steady);
    this.failUp = null;
    this.route = null;
    this.joined = '';
    const pc = this.pc;
    this.pc = null;
    pc?.close();
    if (this.rid) this.relay?.relayClose(this.rid);
    this.rid = '';
    if (this.audio) { this.audio.pause(); this.audio.srcObject = null; }
    this.audio = null;
    this.picture = null;
  }

  /** While connecting this only ends the current way, and join() tries the next. */
  private broke(): void {
    if (this.listening?.state === 'live') this.dropped();
    else this.failUp?.(new MediaError('connection-lost'));
  }

  /** The connection broke: a few more tries, further and further apart. */
  private dropped(): void {
    const channel = this.listening?.channel;
    if (channel == null || this.rejoinWaits) return;
    this.attempt++;
    this.hangUp();
    const wait = REJOIN[this.lost++];
    if (wait == null || !this.channels[channel]) { this.end(); this.error = mediaErrorText('connection-lost'); return; }
    this.listening = { channel, state: 'connecting', route: null };
    this.rejoinWaits = true;
    this.rejoin = setTimeout(() => { this.rejoinWaits = false; void this.join(channel); }, wait);
  }
  private rejoinWaits = false;

  private end(): void {
    this.attempt++;
    clearTimeout(this.rejoin);
    this.rejoinWaits = false;
    this.hangUp();
    this.listening = null;
    playing.delete(this);
  }

  leave(): void {
    if (!this.listening) return;
    this.agreed = [];
    this.end();
    this.ask('leave').catch(() => {});
  }
}

/** The sessions that listen; at most one after a click on another. */
const playing = new Set<MediaSession>();
