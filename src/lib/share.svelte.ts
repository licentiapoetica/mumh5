// Screen sharing between mumh5 clients in the same channel. Mumble has no video, so the
// picture goes directly from the sharer to each viewer over WebRTC; only the setup messages
// travel through the Mumble server (as plugin data, see core/share-signal.ts). The server has
// checked the sender's certificate, so a stream is known to come from that user.
import {
  SHARE, SHARE_DATA_ID, encodeShare, ShareAssembler, decodeShareFlow, decodeWatchRequest,
  type ShareFlow, type ShareRoute, type ShareType, type ShareWatchRequest
} from '../core/share-signal.ts';
import { stereoOpus } from '../core/stereo-opus.ts';
import { requestId } from '../core/mumpeer-signal.ts';
import type { RelayLease } from './mumpeer.svelte.ts';
import type { User } from '../core/client.ts';
import type { Session } from './session.svelte.ts';
import { desktop, isWeb, mumpeerSupported } from './native.ts';
import { gathered, iceServers } from './ice.ts';
import { store, type ScreenShareRoute } from './settings.svelte.ts';
import { ui } from './ui.svelte.ts';
import { sounds } from './audio/sounds.svelte.ts';
import { cameraBitrate, cameraError, cameraWishes, openCamera } from './camera.ts';
import { historyOf, recordHistory, type Sample } from './share-history.ts';
import { t } from './i18n.svelte.ts';

// Every viewer is a separate upload from the sharer
const MAX_VIEWERS = 8;
// Cameras watched at once; each is a download and a decoder
const MAX_CAMERAS = 12;
export const QUALITY = {
  low: { get label() { return t('share.quality.low'); }, bitrate: 1_000_000, fps: 30 },
  medium: { get label() { return t('share.quality.medium'); }, bitrate: 4_000_000, fps: 30 },
  high: { get label() { return t('share.quality.high'); }, bitrate: 8_000_000, fps: 60 }
} as const;
// The fastest preset; capture asks for this, since a running capture can be slowed down but may not speed up
export const CAPTURE_FPS = QUALITY.high.fps;
export const RESOLUTIONS = { get full() { return t('share.fullResolution'); }, 1440: '1440p', 1080: '1080p', 720: '720p' } as const;

// How much the encoder shrinks a screen of this height to fit the chosen resolution; never enlarges
function screenScale(track: MediaStreamTrack): number {
  const limit = Number(store.settings.shareResolution);
  const height = track.getSettings().height;
  return limit && height ? Math.max(1, height / limit) : 1;
}

const stereo = (sdp: string) => stereoOpus(sdp, 192_000);

// What a stream shows. Sent along with the announcement, so others see the right icon.
export type ShareKind = 'screen' | 'camera';

export interface Watching {
  host: Session;
  session: number;
  kind: ShareKind;
  stream: MediaStream | null;
  // Sound has arrived; a screen share keeps a silent place for it, so the track alone says nothing
  sound?: boolean;
  state: 'connecting' | 'live' | 'failed';
  route?: ShareRoute;
  error?: string;
}

interface OfferAttempt {
  session: Session;
  viewer: number;
  request: ShareWatchRequest | null;
  route: ShareRoute;
  fallback?: 'standard' | 'mumpeer';
  lease?: RelayLease;
}

interface WatchAttempt {
  session: Session;
  sharer: number;
  request: ShareWatchRequest;
  route?: ShareRoute;
  fallback?: 'standard' | 'mumpeer';
  requestedFallback?: boolean;
  relayAttempted?: boolean;
  lease?: RelayLease;
}

const screenRoute = (): ScreenShareRoute => mumpeerSupported() ? store.settings.screenShareRoute : 'standard';
// Cameras have no mumpeer route but keep the privacy part of the choice: under Mumpeer only they
// use nothing but the configured relay, so neither side learns the other's address, and under
// Direct only no relay of ours (a camera cannot ask the other side for the same). Off is about screens.
type CameraRoute = 'standard' | 'direct' | 'relay';
const cameraRoute = (): CameraRoute => {
  const route = screenRoute();
  return route === 'relay-only' ? 'relay' : route === 'direct-only' ? 'direct' : 'standard';
};
const noCameraRelay = () => t('share.noCameraRelay');
const FULL = 'The stream has no room for more viewers.';
const DIRECT_TIMEOUT = 20000;
const RELAY_TIMEOUT = 25000;

class ScreenShare {
  // The server voice runs on; only its cameras come on by themselves
  private voiceHost: Session | null = null;
  // The server we are sharing on, and what we send
  host = $state.raw<Session | null>(null);
  stream = $state.raw<MediaStream | null>(null);
  kind = $state<ShareKind>('screen');
  // A phone's back camera points away from us, so it is not shown as a mirror
  private facingAway = $state(false);
  // How many cameras this device has; with more than one there is something to switch to
  cameras = $state(0);
  switching = $state(false);
  // The camera button was pressed and the camera is still starting
  opening = $state(false);
  viewers = $state(0);
  // Streams we receive: one screen at a time, and any number of cameras next to it
  watches = $state.raw<Watching[]>([]);
  // People whose camera we chose not to see, by certificate (or name); until the app restarts
  hidden = $state<Record<string, boolean>>({});
  error = $state('');
  // The large picture is in a window of its own; the main window keeps only a bar for it
  poppedOut = $state(false);
  // The program whose sound goes with our screen, as chosen in the dialog; empty is none
  soundChoice = '';
  // The server the share dialog is open for, to start a share or to change the running one
  dialog = $state.raw<Session | null>(null);
  // The sound of the running share comes from the virtual microphone
  usesVirtualMic = false;

  private peers = new Map<number, RTCPeerConnection>();
  private watchPcs = new Map<number, RTCPeerConnection>();
  private offers = new Map<number, OfferAttempt>();
  private watchAttempts = new Map<number, WatchAttempt>();
  private watchTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private assemblers = new WeakMap<Session, ShareAssembler>();
  // Viewers whose connection came up, so leaving is only announced for those
  private live = new Set<number>();
  // When we entered the channel: streams already running there are not announced with a sound
  private enteredAt = new WeakMap<Session, number>();
  // The route each camera connection was made on
  private camRoutes = new WeakMap<RTCPeerConnection, CameraRoute>();

  get cameraOn(): boolean { return !!this.stream && this.kind === 'camera'; }
  get screenOn(): boolean { return !!this.stream && this.kind === 'screen'; }
  // Our own camera as a mirror shows us; never what the others get
  get mirror(): boolean { return this.cameraOn && store.settings.cameraMirror && !this.facingAway; }

  // Plugin data needs a 1.4 server; older ones would not pass the signals on
  screenSupported(s: Session): boolean { return this.supported(s) && screenRoute() !== 'off'; }

  supported(s: Session): boolean {
    return !!s.client && s.client.serverVersionNum >= 0x010400 && typeof RTCPeerConnection !== 'undefined';
  }

  private iceServers(direct = false): Promise<RTCIceServer[]> {
    return iceServers(direct);
  }

  // For testing the relay: localStorage mumh5.iceDebug = "relay" uses only relayed routes,
  // "relay-tcp" only the relay reached over TCP (what a browser without direct UDP is left with)
  // relayOnly: a camera under Mumpeer only, which fails rather than use anything but a relay
  private async rtcConfig(route: ShareRoute, relayOnly = false): Promise<RTCConfiguration> {
    const iceServers = await this.iceServers(route === 'direct');
    let debug = '';
    try { debug = localStorage.getItem('mumh5.iceDebug') ?? ''; } catch { /* storage unavailable */ }
    if (route === 'direct' || (!relayOnly && !debug.startsWith('relay'))) return { iceServers };
    const tcpOnly = (urls: string | string[]) => [urls].flat().filter(u => !u.startsWith('turn') || u.includes('transport=tcp'));
    // Only the relay itself: no STUN server learns the address either
    const relays = relayOnly ? iceServers.filter(s => [s.urls].flat().some(u => /^turns?:/.test(u))) : iceServers;
    if (relayOnly && !relays.length) throw new Error(noCameraRelay());
    return { iceTransportPolicy: 'relay', iceServers: debug === 'relay-tcp' ? relays.map(s => ({ ...s, urls: tcpOnly(s.urls) })) : relays };
  }

  // Known without asking the relay: the desktop app has none unless one is set
  private cameraRelayMissing(): boolean {
    return cameraRoute() === 'relay' && !isWeb && !store.settings.relayServer.trim();
  }

  private others(s: Session): number[] {
    const self = s.client?.self;
    if (!self) return [];
    return [...s.client!.users.values()].filter(u => u.session !== self.session && u.channelId === self.channelId).map(u => u.session);
  }

  private inMyChannel(s: Session, session: number): boolean {
    const self = s.client?.self;
    return !!self && s.client!.users.get(session)?.channelId === self.channelId;
  }

  private async send(s: Session, to: number[], type: ShareType, text?: string): Promise<void> {
    const client = s.client;
    if (!client || !to.length) return;
    const packets = await encodeShare(type, text);
    if (s.client !== client) return;
    // Someone is waiting for these to connect
    for (const packet of packets) client.sendPluginData(to, SHARE_DATA_ID, packet, true);
  }

  private flow(s: Session, peer: number, msg: ShareFlow): Promise<void> {
    return this.send(s, [peer], SHARE.flow, JSON.stringify({ v: 1, ...msg }));
  }

  // Sharer and viewer connect directly, so each learns the other's address; say so once
  confirmDirectShare(): Promise<boolean> {
    if (store.settings.shareNoticeSeen) return Promise.resolve(true);
    return new Promise(resolve => {
      let answered = false;
      ui.prompt = {
        title: t('settings.tab.sharing'), label: '', confirm: t('common.continue'), input: 'none',
        text: t('share.directWarning'),
        onsubmit: () => { answered = true; store.settings.shareNoticeSeen = true; store.saveSettings(); resolve(true); },
        oncancel: () => { if (!answered) resolve(false); }
      };
    });
  }

  // Opens the dialog where the source, the sound and the quality are chosen
  async start(s: Session): Promise<void> {
    const policy = screenRoute();
    if (this.stream || this.dialog || this.opening || !this.screenSupported(s) || (policy !== 'relay-only' && !(await this.confirmDirectShare()))) return;
    if (screenRoute() !== policy) return;
    this.error = '';
    this.dialog = s;
  }

  // The connection setting changed: screens end, and cameras connected on another route
  screenPolicyChanged(): void {
    this.dialog = null;
    if (this.screenOn) this.stop();
    const route = cameraRoute();
    const stale = (pc: RTCPeerConnection | undefined) => !!pc && (this.camRoutes.get(pc) ?? route) !== route;
    if (this.cameraOn && [...this.peers.values()].some(stale)) this.stop();
    const again = new Set<Session>();
    for (const watch of this.watches) {
      // A camera that failed (no relay, say) gets another try on the new route
      if (watch.kind === 'camera' && watch.state !== 'failed' && !stale(this.watchPcs.get(watch.session))) continue;
      if (watch.kind === 'camera') again.add(watch.host);
      this.unwatch(watch.session);
    }
    // Cameras come back by themselves on the new route
    for (const s of again) for (const id of Object.keys(s.sharing)) if (Number(id) !== s.client?.session) this.autoWatch(s, Number(id), true);
  }

  // The camera button: on with the choices from Settings, Video, without a dialog
  async toggleCamera(s: Session): Promise<void> {
    if (this.cameraOn) return this.stop();
    const route = cameraRoute();
    if (this.stream || this.dialog || this.opening || !this.supported(s) || (route !== 'relay' && !(await this.confirmDirectShare()))) return;
    // Something else may have started while the note was open
    if (this.stream || this.dialog || this.opening || cameraRoute() !== route) return;
    this.opening = true;
    this.error = '';
    try {
      // Without a relay nobody could watch; say so before the camera turns on
      if (route === 'relay') await this.rtcConfig('standard', true);
    } catch (e) {
      this.error = (e as Error).message;
      this.opening = false;
      return;
    }
    try {
      this.go(s, await openCamera(), false, 'camera');
    } catch (e) {
      this.error = cameraError(e);
    } finally {
      this.opening = false;
    }
  }

  // The same dialog for a running screen share
  changeScreen(): void {
    if (this.screenOn && !this.dialog) { this.error = ''; this.dialog = this.host; }
  }

  // A screen track as the chosen quality and purpose want it
  private async prepare(track: MediaStreamTrack): Promise<void> {
    // Text on a screen must stay sharp; a game may blur a little but should move smoothly
    track.contentHint = store.settings.shareContent;
    // The quality may have been chosen after the capture started. Constraints replace each other,
    // so what the capture was asked for stays, or its size could change here.
    await track.applyConstraints({ ...track.getConstraints(), frameRate: { max: QUALITY[store.settings.shareQuality].fps } }).catch(() => {});
  }

  // How a video track is sent to one viewer
  private async tune(sender: RTCRtpSender): Promise<void> {
    const track = sender.track;
    if (track?.kind !== 'video') return;
    const params = sender.getParameters();
    const camera = this.kind === 'camera';
    params.degradationPreference = camera || store.settings.shareContent === 'motion' ? 'maintain-framerate' : 'maintain-resolution';
    const quality = QUALITY[store.settings.shareQuality];
    for (const enc of params.encodings ?? []) {
      enc.maxBitrate = camera ? cameraBitrate() : quality.bitrate;
      if (camera) continue;
      enc.maxFramerate = quality.fps;
      enc.scaleResolutionDownBy = screenScale(track);
    }
    await sender.setParameters(params).catch(() => {});
  }

  // The system's "stop sharing" control, or the shared window closing. A track we replaced says nothing
  private stopWhenEnded(track: MediaStreamTrack): void {
    track.addEventListener('ended', () => { if (this.stream?.getVideoTracks()[0] === track) this.stop(); });
  }

  // Another source, sound or quality for the running screen share; viewers keep their connection.
  // video null keeps the picture; sound undefined keeps the sound, null ends it
  async change(s: Session, video: MediaStream | null, sound: MediaStreamTrack | null | undefined, usesVirtualMic: boolean, soundChoice: string): Promise<void> {
    const old = this.stream;
    if (this.dialog !== s || this.host !== s || !old || !this.screenOn) {
      video?.getTracks().forEach(t => t.stop());
      sound?.stop();
      // Only a virtual microphone made for this change; a running share keeps its own
      if (usesVirtualMic && !this.usesVirtualMic) desktop?.shareAudioStop();
      return;
    }
    this.dialog = null;
    const picture = video?.getVideoTracks()[0] ?? old.getVideoTracks()[0];
    const audio = sound === undefined ? old.getAudioTracks()[0] : sound;
    const next = new MediaStream(audio ? [picture, audio] : [picture]);
    if (video) this.stopWhenEnded(picture);
    // Viewers who join from here on get the new tracks
    this.stream = next;
    const hadVirtualMic = this.usesVirtualMic;
    this.usesVirtualMic = usesVirtualMic;
    this.soundChoice = soundChoice;
    // What the change replaced, also if the share is stopped while it is still being applied
    const letGo = () => {
      for (const track of old.getTracks()) if (!next.getTracks().includes(track)) track.stop();
      if (hadVirtualMic && !this.usesVirtualMic) desktop?.shareAudioStop();
    };
    await this.prepare(picture);
    if (this.stream !== next) return letGo();
    await Promise.all([...this.peers.values()].flatMap(pc => pc.getTransceivers().map(async line => {
      const track = line.receiver.track.kind === 'video' ? picture : audio ?? null;
      if (line.sender.track !== track) {
        await line.sender.replaceTrack(track).catch(e => { this.error = t('share.viewerNoChange', { error: (e as Error).message }); });
      }
      await this.tune(line.sender);
    })));
    letGo();
  }

  // The dialog hands over what it captured
  go(s: Session, stream: MediaStream, usesVirtualMic: boolean, kind: ShareKind = 'screen', soundChoice = ''): void {
    const dialog = this.dialog;
    this.dialog = null;
    if (!s.client || this.stream || (kind === 'screen' && (dialog !== s || screenRoute() === 'off'))) {
      stream.getTracks().forEach(t => t.stop());
      if (usesVirtualMic) desktop?.shareAudioStop();
      return;
    }
    for (const t of stream.getVideoTracks()) {
      // A face may blur a little but should move smoothly
      if (kind === 'camera') t.contentHint = 'motion';
      else void this.prepare(t);
      this.stopWhenEnded(t);
    }
    this.usesVirtualMic = usesVirtualMic;
    this.soundChoice = soundChoice;
    this.kind = kind;
    this.facingAway = stream.getVideoTracks()[0]?.getSettings().facingMode === 'environment';
    this.cameras = 0;
    if (kind === 'camera') navigator.mediaDevices.enumerateDevices().then(d => { this.cameras = d.filter(x => x.kind === 'videoinput').length; }).catch(() => {});
    this.host = s;
    this.stream = stream;
    this.send(s, this.others(s), SHARE.on, kind);
    s.setSharing(s.client.session!, kind);
    sounds.play('shareStarted');
  }

  // The next camera of this device (front and back on a phone), without interrupting the stream
  async switchCamera(): Promise<void> {
    if (!this.cameraOn || this.switching) return;
    const ids = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput').map(d => d.deviceId);
    this.cameras = ids.length;
    const current = this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
    const next = ids[(ids.indexOf(current) + 1) % ids.length];
    if (ids.length >= 2 && next && next !== current) await this.useCamera(next);
  }

  // The Video settings changed while the camera is on
  async applyCamera(deviceChanged: boolean): Promise<void> {
    if (!this.cameraOn) return;
    if (deviceChanged) await this.useCamera(store.settings.cameraDevice);
    else await this.stream?.getVideoTracks()[0]?.applyConstraints(cameraWishes()).catch(e => { this.error = t('share.cameraSettingsFailed', { error: (e as Error).message }); });
    for (const pc of this.peers.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue;
        const params = sender.getParameters();
        for (const enc of params.encodings ?? []) enc.maxBitrate = cameraBitrate();
        await sender.setParameters(params).catch(() => {});
      }
    }
  }

  private async useCamera(deviceId: string): Promise<void> {
    const stream = this.stream;
    const old = stream?.getVideoTracks()[0];
    if (!stream || !old || this.kind !== 'camera' || this.switching) return;
    this.switching = true;
    this.error = '';
    const current = old.getSettings().deviceId ?? '';
    try {
      let fresh: MediaStream;
      try {
        // Computers can have both open for a moment, which keeps the picture going
        fresh = await openCamera(deviceId);
      } catch {
        // A phone opens one camera at a time, so the old one has to go first
        old.stop();
        try {
          fresh = await openCamera(deviceId);
        } catch (e) {
          // Could not get the other one: back to the camera we had
          fresh = await openCamera(current).catch(() => { throw e; });
          this.error = t('share.cameraSwitchFailed', { error: cameraError(e) });
        }
      }
      // Stopped sharing in the meantime
      if (this.stream !== stream) return fresh.getTracks().forEach(t => t.stop());
      const track = fresh.getVideoTracks()[0];
      track.contentHint = 'motion';
      track.addEventListener('ended', () => { if (this.stream?.getVideoTracks()[0] === track) this.stop(); });
      // Viewers keep their connection; only the picture changes
      for (const pc of this.peers.values()) {
        for (const sender of pc.getSenders()) {
          if (sender.track !== old) continue;
          await sender.replaceTrack(track).catch(e => { this.error = t('share.viewerNoCamera', { error: (e as Error).message }); });
        }
      }
      old.stop();
      this.stream = new MediaStream([track, ...stream.getAudioTracks()]);
      this.facingAway = track.getSettings().facingMode === 'environment';
    } catch (e) {
      // Stopped meanwhile; what is shared now is something else
      if (this.stream !== stream) return;
      this.error = t('share.cameraStopped', { error: (e as Error).message });
      this.stop();
    } finally {
      this.switching = false;
    }
  }

  private release(): void {
    // A dialog changing this share has nothing left to change
    if (this.dialog && this.dialog === this.host) this.dialog = null;
    this.dropPeers();
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.host = null;
    if (this.usesVirtualMic) desktop?.shareAudioStop();
    this.usesVirtualMic = false;
  }

  stop(): void {
    const s = this.host;
    if (this.stream) sounds.play('shareStopped');
    if (s?.client) {
      this.send(s, this.others(s), SHARE.off);
      if (s.client.session != null) s.setSharing(s.client.session, false);
    }
    this.release();
  }

  private dropPeers(): void {
    for (const offer of this.offers.values()) offer.lease?.close();
    this.offers.clear();
    for (const pc of this.peers.values()) pc.close();
    this.peers.clear();
    this.live.clear();
    this.viewers = 0;
  }

  private dropPeer(session: number): void {
    const attempt = this.offers.get(session);
    this.offers.delete(session);
    attempt?.lease?.close();
    this.closePeerConnection(session);
  }

  private closePeerConnection(session: number): void {
    const pc = this.peers.get(session);
    this.peers.delete(session);
    pc?.close();
    if (this.live.delete(session)) sounds.play('viewerLeft');
    this.viewers = this.peers.size;
  }

  // The screen being watched, if any (there is at most one)
  get watching(): Watching | null {
    return this.watches.find(w => w.kind === 'screen') ?? null;
  }
  // Two servers can give the same session number to different people, so name the server
  // where it is not already known to be the one watched
  watchOf(session: number, host?: Session): Watching | undefined {
    return this.watches.find(w => w.session === session && (!host || w.host === host));
  }

  // Cameras come on by themselves, like in a video call, once the note about IP addresses was
  // confirmed; each person's can be hidden, and the whole thing switched off
  get cams(): boolean {
    return store.settings.autoCameras;
  }
  private who(s: Session, session: number): string {
    const u = s.client?.users.get(session);
    return u ? u.hash || `name:${u.name}` : '';
  }
  isHidden(s: Session, session: number): boolean {
    return !!this.hidden[this.who(s, session)];
  }
  hideCamera(s: Session, session: number, hide: boolean): void {
    const key = this.who(s, session);
    if (!key) return;
    if (hide) { this.hidden[key] = true; if (this.watchOf(session, s)) this.unwatch(session); }
    else { delete this.hidden[key]; this.watch(s, session); }
  }
  // asked: the user turned cameras on here, rather than one starting by itself
  private autoWatch(s: Session, session: number, asked = false): void {
    if (!asked && (s !== this.voiceHost || this.watches.some(w => w.host !== s && w.state !== 'failed'))) return;
    // Under Mumpeer only there is no note about addresses, but there has to be a relay
    const ready = cameraRoute() === 'relay' ? !this.cameraRelayMissing() : store.settings.shareNoticeSeen;
    if (this.cams && ready && s.sharing[session] === 'camera' && !this.isHidden(s, session)) this.watch(s, session);
  }

  // Watched already; one that failed may be tried again
  private held(s: Session, session: number): boolean {
    const watch = this.watchOf(session, s);
    return !!watch && watch.state !== 'failed';
  }

  async watch(s: Session, session: number): Promise<void> {
    const kind = s.sharing[session];
    const policy = screenRoute();
    if ((kind === 'screen' && policy === 'off') || !this.supported(s) || !kind || this.held(s, session) || (policy !== 'relay-only' && !(await this.confirmDirectShare()))) return;
    if (screenRoute() !== policy || !s.sharing[session] || this.held(s, session)) return;
    // Streams from another server, another screen and a failed try make way
    for (const w of this.watches) if (w.host !== s || w.session === session || (kind === 'screen' && w.kind === 'screen')) this.unwatch(w.session);
    if (kind === 'camera' && this.watches.filter(w => w.kind === 'camera').length >= MAX_CAMERAS) return;
    delete this.hidden[this.who(s, session)];
    this.watches = [...this.watches, { host: s, session, kind, stream: null, state: 'connecting' }];
    if (kind === 'screen') {
      const request: ShareWatchRequest = {
        id: requestId(), relay: s.mumpeer.capability(session),
        only: policy === 'relay-only', direct: policy === 'direct-only'
      };
      if (policy === 'automatic' && request.relay) request.preferRelay = true;
      if (request.only && !request.relay) {
        this.setWatchState(session, 'failed', undefined, { error: 'Mumpeer is unavailable for this user.' });
        return;
      }
      this.watchAttempts.set(session, { session: s, sharer: session, request });
      this.send(s, [session], SHARE.watch, JSON.stringify({ v: 1, ...request }));
    } else {
      if (cameraRoute() === 'relay') {
        try {
          await this.rtcConfig('standard', true);
        } catch (e) {
          this.setWatchState(session, 'failed', undefined, { error: (e as Error).message });
          return;
        }
        // Closed or replaced while the relay was asked
        if (this.watchOf(session)?.host !== s || this.watchOf(session)?.state !== 'connecting') return;
      }
      this.send(s, [session], SHARE.watch);
    }
    this.timeWatch(session);
  }

  private timeWatch(session: number, timeout = DIRECT_TIMEOUT): void {
    clearTimeout(this.watchTimers.get(session));
    this.watchTimers.set(session, setTimeout(() => this.watchFailed(session), timeout));
  }

  // One stream, or all of them
  unwatch(session?: number): void {
    for (const w of this.watches) {
      if (session != null && w.session !== session) continue;
      if (w.host.client) this.send(w.host, [w.session], SHARE.leave);
      this.endWatch(w.session);
    }
  }

  private endWatch(session: number): void {
    clearTimeout(this.watchTimers.get(session));
    this.watchTimers.delete(session);
    const attempt = this.watchAttempts.get(session);
    this.watchAttempts.delete(session);
    attempt?.lease?.close();
    this.closeWatchConnection(session);
    this.watches = this.watches.filter(w => w.session !== session);
  }

  private closeWatchConnection(session: number): void {
    const pc = this.watchPcs.get(session);
    this.watchPcs.delete(session);
    pc?.close();
    // The next connection says again whether there is sound
    if (this.watchOf(session)?.sound) this.watches = this.watches.map(w => w.session === session ? { ...w, sound: false } : w);
  }

  private setWatchState(session: number, state: Watching['state'], stream?: MediaStream, detail?: Pick<Watching, 'route' | 'error'>): void {
    if (!this.watchOf(session)) return;
    if (state !== 'connecting') { clearTimeout(this.watchTimers.get(session)); this.watchTimers.delete(session); }
    this.watches = this.watches.map(w => w.session === session ? { ...w, state, stream: state === 'failed' ? null : stream ?? w.stream, ...detail } : w);
  }

  private requestFallback(attempt: WatchAttempt): void {
    if (attempt.requestedFallback) return;
    attempt.requestedFallback = true;
    this.closeWatchConnection(attempt.sharer);
    this.setWatchState(attempt.sharer, 'connecting');
    this.timeWatch(attempt.sharer, attempt.fallback === 'mumpeer' ? RELAY_TIMEOUT : DIRECT_TIMEOUT);
    void this.flow(attempt.session, attempt.sharer, { t: 'fallback', id: attempt.request.id });
  }

  private watchRelayFailed(attempt: WatchAttempt, reason: string): void {
    if (this.watchAttempts.get(attempt.sharer) !== attempt || attempt.route !== 'mumpeer') return;
    if (attempt.fallback === 'standard') this.requestFallback(attempt);
    else this.watchFailed(attempt.sharer, reason);
  }

  private watchFailed(session: number, reason?: string): void {
    const attempt = this.watchAttempts.get(session);
    if (!reason && attempt?.fallback && !attempt.requestedFallback) {
      this.requestFallback(attempt);
      return;
    }
    const watching = this.watchOf(session);
    if (attempt) {
      this.watchAttempts.delete(session);
      attempt.lease?.close();
    }
    this.closeWatchConnection(session);
    // Also after a timeout, or the sharer keeps a place for us
    if (watching?.host.client) void this.send(watching.host, [session], SHARE.leave);
    this.setWatchState(session, 'failed', undefined, { error: reason });
  }

  // All cameras on or off, remembered
  async setCams(s: Session, on: boolean): Promise<void> {
    // Also a setting while not connected, where there is nobody to connect to yet
    if (on && !store.settings.autoCameras && this.supported(s) && screenRoute() !== 'relay-only' && !(await this.confirmDirectShare())) return;
    store.settings.autoCameras = on;
    store.saveSettings();
    if (!on) {
      for (const w of this.watches) if (w.kind === 'camera') this.unwatch(w.session);
      return;
    }
    for (const session of Object.keys(s.sharing)) if (Number(session) !== s.client?.session) this.autoWatch(s, Number(session), true);
  }

  private gathered(pc: RTCPeerConnection): Promise<void> {
    return gathered(pc);
  }

  private offerCurrent(a: OfferAttempt): boolean {
    return this.offers.get(a.viewer) === a && this.host === a.session && !!this.stream && this.inMyChannel(a.session, a.viewer);
  }

  private failOffer(a: OfferAttempt, reason: string): void {
    if (!this.offerCurrent(a)) return;
    if (a.route === 'mumpeer' && a.fallback === 'standard') {
      a.route = 'standard';
      a.fallback = undefined;
      this.closePeerConnection(a.viewer);
      a.lease?.close();
      a.lease = undefined;
      void this.offerTo(a);
      return;
    }
    this.dropPeer(a.viewer);
    if (a.request) void this.flow(a.session, a.viewer, { t: 'error', id: a.request.id, reason: reason.slice(0, 180) });
  }

  private async watchRequested(s: Session, viewer: number, text?: string): Promise<void> {
    if (!this.stream || this.host !== s) return;
    const request = this.kind === 'screen' ? decodeWatchRequest(text) : null;
    const policy = this.kind === 'screen' ? screenRoute() : 'standard';
    if (request && this.offers.get(viewer)?.request?.id === request.id) return;
    this.dropPeer(viewer);
    if (this.offers.size >= MAX_VIEWERS) {
      if (request) void this.flow(s, viewer, { t: 'error', id: request.id, reason: FULL });
      else void this.send(s, [viewer], SHARE.full);
      return;
    }
    const matchingRelay = !!request?.relay && request.relay === s.mumpeer.capability(viewer);
    const only = policy === 'relay-only' || request?.only;
    const direct = policy === 'direct-only' || request?.direct || (this.kind === 'camera' && cameraRoute() === 'direct');
    const prefer = policy === 'automatic' && request?.preferRelay && matchingRelay && !direct && !only;
    const attempt: OfferAttempt = { session: s, viewer, request, route: direct ? 'direct' : 'standard' };
    this.offers.set(viewer, attempt);
    if (policy === 'off') return this.failOffer(attempt, 'The sharer disabled screen sharing.');
    if (only && (!matchingRelay || direct)) return this.failOffer(attempt, 'Both users need to allow the same mumpeer relay.');

    if (matchingRelay && !direct && !only) attempt.fallback = prefer ? 'standard' : 'mumpeer';
    if (only || prefer) await this.relayOffer(attempt);
    else await this.offerTo(attempt);
  }

  private async relayOffer(a: OfferAttempt): Promise<void> {
    if (!this.offerCurrent(a) || !a.request || a.route === 'mumpeer') return;
    a.route = 'mumpeer';
    if (a.fallback === 'mumpeer') a.fallback = undefined;
    this.closePeerConnection(a.viewer);
    try {
      if (!a.request.relay || a.request.relay !== a.session.mumpeer.capability(a.viewer)) throw new Error('Mumpeer is unavailable for this user.');
      // Tell the viewer which attempt may acquire a pair before sending any SDP.
      await this.flow(a.session, a.viewer, { t: 'relay', id: a.request.id, retryStandard: a.fallback === 'standard' || undefined });
      if (!this.offerCurrent(a) || a.route !== 'mumpeer') return;
      a.lease = a.session.mumpeer.acquire(a.viewer, a.request.id, a.session.client!.session!, reason => this.failOffer(a, reason));
      await this.offerTo(a);
    } catch (error) {
      if (a.route === 'mumpeer') this.failOffer(a, (error as Error).message);
    }
  }

  private async offerTo(a: OfferAttempt): Promise<void> {
    const { session: s, viewer, request, route } = a;
    if (!this.offerCurrent(a)) return;
    try {
      const camRoute = cameraRoute();
      const config = await (a.lease?.config ?? this.rtcConfig(route, this.kind === 'camera' && camRoute === 'relay'));
      // Read after waiting: the source may have changed meanwhile
      const stream = this.stream;
      if (!stream || !this.offerCurrent(a) || a.route !== route) return;
      // So may the route, and these servers belong to the old one
      if (this.kind === 'camera' && cameraRoute() !== camRoute) {
        a.route = cameraRoute() === 'direct' ? 'direct' : 'standard';
        return this.offerTo(a);
      }
      const pc = new RTCPeerConnection(config);
      this.peers.set(viewer, pc);
      if (this.kind === 'camera') this.camRoutes.set(pc, camRoute);
      recordHistory(pc, true);
      this.viewers = this.peers.size;
      const current = () => this.offerCurrent(a) && this.peers.get(viewer) === pc;
      pc.addEventListener('connectionstatechange', () => {
        if (!current()) return;
        if (pc.connectionState === 'connected' && !this.live.has(viewer)) {
          this.live.add(viewer);
          sounds.play('viewerJoined');
        } else if (pc.connectionState === 'failed') {
          if (a.fallback === 'mumpeer') void this.relayOffer(a);
          else this.failOffer(a, 'Could not connect to the viewer.');
        } else if (pc.connectionState === 'closed') this.dropPeer(viewer);
      });
      // All in one go, so a change of source finds every sender
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      // A screen share without sound keeps a place for it, so it can be added without reconnecting
      if (this.kind === 'screen' && !stream.getAudioTracks().length) pc.addTransceiver('audio', { direction: 'sendonly', streams: [stream] });
      await Promise.all(pc.getSenders().map(sender => this.tune(sender)));
      if (!current()) return;
      await pc.setLocalDescription({ type: 'offer', sdp: stereo((await pc.createOffer()).sdp ?? '') });
      await this.gathered(pc);
      if (!current() || !pc.localDescription) return;
      const sdp = pc.localDescription.sdp;
      if (request) await this.flow(s, viewer, { t: 'offer', id: request.id, route, sdp, fallback: a.fallback === 'mumpeer' });
      else await this.send(s, [viewer], SHARE.offer, sdp);
    } catch (error) {
      if (a.route === route) this.failOffer(a, (error as Error).message);
    }
  }

  private async answerTo(s: Session, sharer: number, sdp: string, route: ShareRoute, attempt?: WatchAttempt): Promise<void> {
    const mine = () => {
      const w = this.watchOf(sharer);
      return w?.host === s && (!attempt || (this.watchAttempts.get(sharer) === attempt && attempt.route === route));
    };
    if (!mine()) return;
    try {
      const camRoute = cameraRoute();
      const config = await (attempt?.lease?.config ?? this.rtcConfig(route, this.watchOf(sharer)?.kind === 'camera' && camRoute === 'relay'));
      if (!mine()) return;
      if (this.watchOf(sharer)?.kind === 'camera' && cameraRoute() !== camRoute) {
        return this.answerTo(s, sharer, sdp, cameraRoute() === 'direct' ? 'direct' : 'standard');
      }
      // A camera cannot ask the other side for direct only, so only our own side keeps to it
      if (route === 'direct' && this.watchOf(sharer)?.kind !== 'camera' && / typ relay(?: |\r|$)/m.test(sdp)) throw new Error('The other client offered a relay in direct-only mode.');
      this.closeWatchConnection(sharer);
      const pc = new RTCPeerConnection(config);
      this.watchPcs.set(sharer, pc);
      if (this.watchOf(sharer)?.kind === 'camera') this.camRoutes.set(pc, camRoute);
      recordHistory(pc, false);
      const current = () => mine() && this.watchPcs.get(sharer) === pc;
      pc.addEventListener('track', e => {
        if (!current()) return;
        this.setWatchState(sharer, pc.connectionState === 'connected' ? 'live' : 'connecting', e.streams[0], { route });
        if (e.track.kind !== 'audio') return;
        const heard = () => { if (current()) this.watches = this.watches.map(w => w.session === sharer ? { ...w, sound: true } : w); };
        // A received track stays muted until its first packet
        if (e.track.muted) e.track.addEventListener('unmute', heard, { once: true });
        else heard();
      });
      pc.addEventListener('connectionstatechange', () => {
        if (!current()) return;
        if (pc.connectionState === 'connected') this.setWatchState(sharer, 'live', undefined, { route });
        else if (pc.connectionState === 'failed') this.watchFailed(sharer);
      });
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription({ type: 'answer', sdp: stereo((await pc.createAnswer()).sdp ?? '') });
      await this.gathered(pc);
      if (!current() || !pc.localDescription) return;
      if (attempt) await this.flow(s, sharer, { t: 'answer', id: attempt.request.id, route, sdp: pc.localDescription.sdp });
      else await this.send(s, [sharer], SHARE.answer, pc.localDescription.sdp);
    } catch (error) {
      if (!mine()) return;
      if (route === 'mumpeer' && attempt) this.watchRelayFailed(attempt, (error as Error).message);
      else this.watchFailed(sharer, (error as Error).message);
    }
  }

  private receiveFlow(s: Session, sender: number, flow: ShareFlow): void {
    const offer = this.offers.get(sender);
    if (offer?.session === s && offer.request?.id === flow.id && this.offerCurrent(offer)) {
      if (flow.t === 'fallback') {
        if (offer.fallback === 'mumpeer') void this.relayOffer(offer);
        if (offer.fallback === 'standard' && offer.route === 'mumpeer') this.failOffer(offer, 'The viewer could not use mumpeer.');
      }
      if (flow.t === 'answer' && offer.route === flow.route) {
        if (offer.route === 'direct' && / typ relay(?: |\r|$)/m.test(flow.sdp)) return this.failOffer(offer, 'The viewer offered a relay in direct-only mode.');
        const pc = this.peers.get(sender);
        if (pc?.signalingState === 'have-local-offer') void pc.setRemoteDescription({ type: 'answer', sdp: flow.sdp }).catch(() => {
          if (this.peers.get(sender) === pc) this.failOffer(offer, 'Could not accept the viewer’s answer.');
        });
      }
    }

    const attempt = this.watchAttempts.get(sender);
    if (!attempt || attempt.session !== s || attempt.request.id !== flow.id) return;
    if (flow.t === 'error') this.watchFailed(sender, flow.reason);
    if (flow.t === 'relay' && !attempt.relayAttempted) {
      if (attempt.request.direct || !attempt.request.relay) {
        this.watchFailed(sender, 'Mumpeer is unavailable for this user.');
        return;
      }
      attempt.relayAttempted = true;
      attempt.route = 'mumpeer';
      attempt.fallback = flow.retryStandard && attempt.request.preferRelay && !attempt.request.only ? 'standard' : undefined;
      attempt.requestedFallback = false;
      this.closeWatchConnection(sender);
      this.setWatchState(sender, 'connecting', undefined, { route: 'mumpeer' });
      this.timeWatch(sender, RELAY_TIMEOUT);
      try {
        if (attempt.request.relay !== s.mumpeer.capability(sender)) throw new Error('Mumpeer is unavailable for this user.');
        attempt.lease = s.mumpeer.acquire(sender, flow.id, sender, reason => this.watchRelayFailed(attempt, reason));
        void attempt.lease.config.catch((error: Error) => this.watchRelayFailed(attempt, error.message));
      } catch (error) { this.watchRelayFailed(attempt, (error as Error).message); }
    }
    if (flow.t === 'offer') {
      if (flow.route === 'mumpeer') {
        if (attempt.route !== 'mumpeer' || !attempt.lease || attempt.requestedFallback) return;
      } else if (attempt.request.only || (attempt.request.direct && flow.route !== 'direct')) return;
      if (attempt.route === flow.route && (this.watchPcs.has(sender) || attempt.requestedFallback)) return;

      if (attempt.route === 'mumpeer' && flow.route !== 'mumpeer') {
        if (attempt.fallback !== 'standard' || flow.route !== 'standard') return;
        attempt.route = 'standard';
        this.closeWatchConnection(sender);
        attempt.lease?.close();
        attempt.lease = undefined;
        attempt.requestedFallback = false;
        this.timeWatch(sender);
      }
      attempt.route = flow.route;
      if (flow.route !== 'mumpeer') {
        attempt.fallback = flow.fallback && flow.route === 'standard' && attempt.request.relay && !attempt.relayAttempted ? 'mumpeer' : undefined;
      }
      void this.answerTo(s, sender, flow.sdp, flow.route, attempt);
    }
  }

  private legacyOffer(s: Session, sender: number, sdp: string): void {
    const attempt = this.watchAttempts.get(sender);
    if (this.watchOf(sender)?.host !== s) return;
    if (attempt?.request.only) {
      this.watchFailed(sender, 'The sharer does not support mumpeer for this share.');
      return;
    }
    if (attempt?.route) return;
    if (attempt) this.watchAttempts.delete(sender);
    const direct = attempt?.request.direct || (this.watchOf(sender)?.kind === 'camera' && cameraRoute() === 'direct');
    void this.answerTo(s, sender, sdp, direct ? 'direct' : 'standard');
  }

  // Raw WebRTC statistics for the overlay: of a stream we watch, or one per viewer of ours
  async reports(own: boolean, session?: number): Promise<{ viewer: number | null; report: RTCStatsReport; history: Sample[] }[]> {
    const read = async (viewer: number | null, pc: RTCPeerConnection) => ({ viewer, report: await pc.getStats(), history: historyOf(pc) });
    if (!own) {
      const pc = session != null ? this.watchPcs.get(session) : undefined;
      return pc ? [await read(null, pc)] : [];
    }
    return Promise.all([...this.peers].map(([viewer, pc]) => read(viewer, pc)));
  }

  // ─── Called by the session ────────────────────────────────────────────────

  async receive(s: Session, sender: number, dataId: string, data: Uint8Array): Promise<void> {
    if (dataId !== SHARE_DATA_ID) return;
    let assembler = this.assemblers.get(s);
    if (!assembler) this.assemblers.set(s, assembler = new ShareAssembler());
    const msg = await assembler.push(sender, data);
    // Only people in our channel take part
    if (!msg || !s.client || !this.inMyChannel(s, sender)) return;
    switch (msg.type) {
      case SHARE.on:
        if (!s.sharing[sender] && Date.now() - (this.enteredAt.get(s) ?? 0) > 3000) sounds.play('shareStarted');
        s.setSharing(sender, msg.text === 'camera' ? 'camera' : 'screen');
        this.autoWatch(s, sender);
        break;
      case SHARE.off:
        if (s.sharing[sender]) sounds.play('shareStopped');
        s.setSharing(sender, false);
        if (this.watchOf(sender)?.host === s) this.endWatch(sender);
        break;
      case SHARE.who: if (this.host === s) this.send(s, [sender], SHARE.on, this.kind); break;
      case SHARE.watch: void this.watchRequested(s, sender, msg.text); break;
      case SHARE.leave: if (this.host === s) this.dropPeer(sender); break;
      case SHARE.full: if (this.watchOf(sender, s)?.state === 'connecting') this.watchFailed(sender, FULL); break;
      case SHARE.offer: if (msg.text) this.legacyOffer(s, sender, msg.text); break;
      case SHARE.answer: {
        const offer = this.offers.get(sender);
        const pc = this.peers.get(sender);
        if (offer?.session === s && !offer.request && msg.text && pc?.signalingState === 'have-local-offer') {
          if (offer.route === 'direct' && this.kind !== 'camera' && / typ relay(?: |\r|$)/m.test(msg.text)) return this.failOffer(offer, 'The viewer offered a relay in direct-only mode.');
          void pc.setRemoteDescription({ type: 'answer', sdp: msg.text }).catch(() => {
            if (this.peers.get(sender) === pc) this.dropPeer(sender);
          });
        }
        break;
      }
      case SHARE.flow: {
        const flow = decodeShareFlow(msg.text);
        if (flow) this.receiveFlow(s, sender, flow);
        break;
      }
    }
  }

  // Voice went to another server (or nowhere): the cameras of the one it left end, those here come on
  voiceMoved(s: Session | null): void {
    if (this.voiceHost === s) return;
    const before = this.voiceHost;
    this.voiceHost = s;
    if (!s) return;
    for (const w of this.watches) if (w.host === before && w.kind === 'camera') this.unwatch(w.session);
    for (const id of Object.keys(s.sharing)) if (Number(id) !== s.client?.session) this.autoWatch(s, Number(id));
  }

  // We connected or moved: ask who is sharing here, and tell the new channel about our stream
  entered(s: Session): void {
    if (!this.supported(s)) return;
    const self = s.client!.session!;
    this.enteredAt.set(s, Date.now());
    s.clearSharing();
    for (const w of this.watches) if (w.host === s) this.unwatch(w.session);
    if (this.host === s) {
      this.dropPeers();
      s.setSharing(self, this.kind);
      this.send(s, this.others(s), SHARE.on, this.kind);
    }
    this.send(s, this.others(s), SHARE.who);
  }

  // Someone else connected, moved or left
  userMoved(s: Session, user: User, gone = false): void {
    if (!s.client?.self || user.session === s.client.session) return;
    // Someone who came in asks who is sharing (entered), and the answer tells them about ours
    if (!gone && this.inMyChannel(s, user.session)) return;
    // A sharer who left or disconnected: their stream is over for us
    if (s.sharing[user.session]) sounds.play('shareStopped');
    s.setSharing(user.session, false);
    if (this.host === s) this.dropPeer(user.session);
    if (this.watchOf(user.session)?.host === s) this.endWatch(user.session);
  }

  closed(s: Session): void {
    if (this.host === s) this.release();
    if (this.dialog === s) this.dialog = null;
    for (const w of this.watches) if (w.host === s) this.endWatch(w.session);
  }
}

export const share = new ScreenShare();
