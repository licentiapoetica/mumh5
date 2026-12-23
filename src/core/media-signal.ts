// The media server (mumble-media-application-gateway) next to a Mumble server: how it is found, and what it
// says. Its docs/protocol.md is the reference. Nothing here needs a bot: the client puts a random
// number into its plugin identity, which Murmur keeps to itself, and the media server, which sees
// it through Ice, answers with a message from the server that carries its address and a ticket.
import { sameRelayHost } from './mumpeer-signal.ts';

export const MEDIA_API = 1;
const IDENTITY = 'mumh5-media:1:';
const TICKET = 'mumh5-media-ticket:';

export const newNonce = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
export const mediaIdentity = (nonce: string): string => IDENTITY + nonce;
export const isMediaTicket = (html: string): boolean => html.startsWith(TICKET);

export interface MediaTicket { url: string; ticket: string }

/** The ticket in a message, when it answers our own number and speaks a version we know. */
export function readTicket(html: string, nonce: string): MediaTicket | null {
  if (!isMediaTicket(html) || html.length > 4096) return null;
  try {
    const raw = atob(html.slice(TICKET.length).trim().replaceAll('-', '+').replaceAll('_', '/'));
    const m = JSON.parse(raw);
    if (m?.n !== nonce || !Array.isArray(m.v) || !m.v.includes(MEDIA_API)) return null;
    if (typeof m.url !== 'string' || typeof m.ticket !== 'string' || !/^[\w-]{43}$/.test(m.ticket)) return null;
    const url = new URL(m.url);
    const local = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return { url: url.href.replace(/\/+$/, ''), ticket: m.ticket };
  } catch { return null; }
}

export type MediaRoute = 'relay' | 'direct';

/** The routes to try, in order, from the setting for screen sharing. */
export function mediaRoutes(setting: string, relayUsable: boolean): MediaRoute[] {
  const relay: MediaRoute[] = relayUsable ? ['relay'] : [];
  switch (setting) {
    case 'relay-only': return relay;
    case 'direct-only': case 'standard': return ['direct'];
    case 'fallback': return ['direct', ...relay];
    default: return [...relay, 'direct'];
  }
}

/** With "Mumpeer only" nobody but the Mumble server's own host may learn our address. */
export const mayContact = (setting: string, server: string, url: string): boolean =>
  setting !== 'relay-only' || sameRelayHost(server, new URL(url).hostname);

export const MEDIA_RIGHTS = ['listen', 'control', 'queue', 'source', 'manage'] as const;
export type MediaRight = (typeof MEDIA_RIGHTS)[number];

export interface MediaItem {
  id: string;
  title: string;
  artist: string;
  kind: 'audio' | 'video';
  live: boolean;
  duration: number | null;
  art: string | null;
  by?: string;
  url?: string;
  favorite?: boolean;
  file?: boolean;
  size?: number;
  /** Video id: played here in YouTube's own player */
  youtube?: string;
}

export interface MediaState {
  id: number;
  rights: Record<MediaRight, boolean>;
  allow: { audio: boolean; video: boolean; external: boolean; youtube?: boolean };
  rev: number;
  playRev: number;
  queueRev: number;
  libraryRev: number;
  status: 'stopped' | 'playing' | 'paused' | 'buffering';
  error: string | null;
  item: MediaItem | null;
  nowPlaying: string | null;
  position: number;
  seekable: boolean;
  volume: number;
  maxVolume: number;
  repeat: 'off' | 'one' | 'all';
  shuffle: boolean;
  queueLength: number;
  listeners: number;
  viewers: number;
}

export interface MediaPlaylist { id: string; name: string; items: MediaItem[] }
export interface MediaLibrary { rev: number; items: MediaItem[]; playlists: MediaPlaylist[] }
export interface MediaSettings {
  channel: number;
  mayDelegate: boolean;
  enabled: boolean;
  audio: boolean;
  video: boolean;
  external: boolean;
  youtube?: boolean;
  defaultVolume: number;
  maxVolume: number;
  rules: Record<MediaRight, string[]>;
}

/** Where playback is now: the server names a position with each change, the time since is ours. */
export function positionAt(state: Pick<MediaState, 'status' | 'position' | 'item'>, received: number, now: number): number {
  const at = state.status === 'playing' ? state.position + Math.max(0, now - received) / 1000 : state.position;
  const end = state.item?.duration;
  return end != null ? Math.min(at, end) : at;
}

export function clockTime(seconds: number): string {
  const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, s = String(n % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// Opus is negotiated as mono speech unless the receiver asks for more
export function stereoAnswer(sdp: string): string {
  const map = /^a=rtpmap:(\d+) opus\/48000\/2/im.exec(sdp);
  if (!map) return sdp;
  const wanted = 'stereo=1;sprop-stereo=1;maxaveragebitrate=320000';
  const fmtp = new RegExp(`^a=fmtp:${map[1]} ([^\\r\\n]*)`, 'm');
  if (!fmtp.test(sdp)) return sdp.replace(map[0], `${map[0]}\r\na=fmtp:${map[1]} ${wanted}`);
  return sdp.replace(fmtp, (_line, given: string) =>
    `a=fmtp:${map[1]} ${[...given.split(';').filter(p => p && !/^\s*(stereo|sprop-stereo|maxaveragebitrate)=/.test(p)), wanted].join(';')}`);
}
