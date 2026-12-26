// Player add-ons: small programs that play titles in a channel's media player which the media
// server cannot send, in a page of their own with an origin of its own. An add-on is one file
// that starts with a manifest in a comment. This is the manifest and the messages between the
// two pages. See docs/addons.md; crates/web/src/addons.rs reads the same manifest.
export const ADDON_API = 1;
export const ADDON_SUFFIX = '.mumh5-addon.js';
export const ADDON_LIMIT = 512 * 1024;
export const ADDON_SCHEME = 'mumh5-addon';
/** The player for stations that is built in (src/lib/radio.ts); no add-on may call itself that */
export const RADIO = 'radio';

export interface Addon {
  id: string;
  name: string;
  version: string;
  description: string;
  /** What its page may connect to and embed; everything else is blocked */
  hosts: string[];
  /** Sites whose links it takes, with everything below them */
  accepts: string[];
  /** Shown wherever people are asked about it, such as terms of use */
  links: { text: string; url: string }[];
  /** Its picture has to stay in sight while it plays */
  visible: boolean;
  /** Where people find a title, with {key} in place of its key; a link the add-on takes itself */
  address?: string;
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const slug = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(v);
const isHost = (v: unknown): v is string => typeof v === 'string' && v.length <= 253 && /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(v);
const hosts = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 20 && v.every(isHost);
function isLink(v: any): v is { text: string; url: string } {
  if (!v || !text(v.text, 60) || !text(v.url, 300)) return false;
  try { return new URL(v.url).protocol === 'https:'; } catch { return false; }
}

/** The address of a title, for copying; undefined when the add-on names none. */
export const titleAddress = (addon: Pick<Addon, 'address'> | undefined, key: string): string | undefined =>
  addon?.address?.replaceAll('{key}', () => encodeURIComponent(key));

/** The key may not reach into the host, and what is copied has to work when it is pasted. */
const isAddress = (v: unknown, sites: string[]): v is string =>
  text(v, 300) && /^https:\/\/[^/?#{}\s]+\/\S*\{key\}\S*$/.test(v) && accepts({ accepts: sites }, titleAddress({ address: v }, 'x')!);

/** A manifest that was read already; null when it is none of version 1. */
export function readManifest(m: any): Addon | null {
  if (m?.api !== ADDON_API || !slug(m.id) || m.id === RADIO || !text(m.name, 60) || !text(m.version, 20)) return null;
  const { description = '', hosts: may = [], accepts = [], links = [], visible = false, address } = m;
  if (description !== '' && !text(description, 200)) return null;
  if (!hosts(may) || !hosts(accepts) || !Array.isArray(links) || links.length > 5 || !links.every(isLink) || typeof visible !== 'boolean') return null;
  if (address !== undefined && !isAddress(address, accepts)) return null;
  return { id: m.id, name: m.name.trim(), version: m.version.trim(), description: description.trim(), hosts: may, accepts, links: links.map(l => ({ text: l.text.trim(), url: l.url })), visible, ...(address && { address }) };
}

/** What a file says about itself, or null. */
export function parseAddon(source: string): Addon | null {
  if (source.length > ADDON_LIMIT) return null;
  const header = /^\uFEFF?\s*\/\*\s*mumh5-addon\s+([\s\S]*?)\*\//.exec(source);
  if (!header) return null;
  try { return readManifest(JSON.parse(header[1])); } catch { return null; }
}

/** The page an add-on runs in, and what that page may do. */
export const ADDON_PAGE = '<!doctype html><meta charset="utf-8"><title>mumh5 add-on</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}</style><body><script src="addon.js"></script>';
export function addonPolicy(addon: Pick<Addon, 'hosts'>): string {
  const may = addon.hosts.map(h => `https://${h}`).join(' ');
  return `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob: ${may}; media-src blob: ${may}; connect-src ${may || "'none'"}; frame-src ${may || "'none'"}; base-uri 'none'; form-action 'none'`;
}

/** Whether an add-on takes this address. */
export function accepts(addon: Pick<Addon, 'accepts'>, address: string): boolean {
  let u: URL;
  try { u = new URL(address); } catch { return false; }
  return /^https?:$/.test(u.protocol) && addon.accepts.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`));
}

// To the add-on

export type ToAddon =
  | { type: 'hello'; api: number }
  | { type: 'load'; item: string; key: string; position: number; duration: number | null; live: boolean; playing: boolean }
  | { type: 'play' } | { type: 'pause' }
  | { type: 'seek'; position: number }
  | { type: 'volume'; value: number }
  | { type: 'find'; n: number; url: string };

// From the add-on

export interface AddonState {
  type: 'state';
  item: string;
  state: 'loading' | 'playing' | 'paused' | 'ended';
  time: number;
  duration?: number;
  live: boolean;
  /** Leave the player alone for now: no jumps and no pushing */
  busy: boolean;
}
export interface AddonTitle { key: string; title: string; artist?: string; kind?: 'audio' | 'video'; duration?: number; live?: boolean }
export type FromAddon = { type: 'ready' } | AddonState | { type: 'failed'; item: string } | { type: 'found'; n: number; titles: AddonTitle[]; error?: string };

const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 200) : '');
const seconds = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 && v < 172800 ? v : undefined);

function readTitle(v: any): AddonTitle | null {
  const title = clean(v?.title);
  if (typeof v?.key !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(v.key) || !title) return null;
  const duration = seconds(v.duration);
  return { key: v.key, title, artist: clean(v.artist), kind: v.kind === 'audio' ? 'audio' : 'video', live: v.live === true, ...(duration && duration >= 1 && { duration }) };
}

/** A message from an add-on's page, or null when it is something else. */
export function readMessage(m: any): FromAddon | null {
  switch (m?.type) {
    case 'ready': return { type: 'ready' };
    case 'failed': return typeof m.item === 'string' ? { type: 'failed', item: m.item } : null;
    case 'state':
      if (typeof m.item !== 'string' || !['loading', 'playing', 'paused', 'ended'].includes(m.state) || typeof m.time !== 'number' || !Number.isFinite(m.time)) return null;
      return { type: 'state', item: m.item, state: m.state, time: m.time, duration: seconds(m.duration), live: m.live === true, busy: m.busy === true };
    case 'found':
      if (typeof m.n !== 'number') return null;
      return { type: 'found', n: m.n, titles: Array.isArray(m.titles) ? m.titles.slice(0, 200).map(readTitle).filter((x: AddonTitle | null) => x !== null) : [], ...(typeof m.error === 'string' && { error: m.error }) };
    default: return null;
  }
}
