// The server's ban list. Writing one replaces the whole list, so changes go through changeBans,
// which applies them to a list read right before.
import type { MumbleClient } from './client.ts';
import { PERM } from './client.ts';
import { parseLastSeen } from './registered.ts';

/** An entry as the server sent it. Fields nobody edits go back exactly as they came. */
export interface Ban {
  /** 16 bytes; IPv4 as ::ffff:a.b.c.d */
  address: Uint8Array;
  /** Leading bits of those 16 bytes that count, so an IPv4 prefix is this minus 96 */
  mask: number;
  name: string;
  hash: string;
  reason: string;
  /** ISO time in UTC. null for a new ban: the server puts in its own time */
  start: string | null;
  /** Seconds, 0 for good */
  duration: number;
}

export const banFromWire = (b: any): Ban => ({
  address: Uint8Array.from(b.address ?? []), mask: b.mask ?? 0, name: b.name ?? '', hash: b.hash ?? '',
  reason: b.reason ?? '', start: b.start ?? '', duration: Number(b.duration ?? 0)
});

export const banToWire = ({ start, ...rest }: Ban): Record<string, unknown> => (start == null ? rest : { ...rest, start });

// ─── Addresses ───────────────────────────────────────────────────────────────

const mapped = (a: Uint8Array) => a.length === 16 && a[10] === 255 && a[11] === 255 && a.slice(0, 10).every(b => !b);
// Murmur drops an entry without an address (all zero), also one with a certificate hash. Nobody
// connects from 0.0.0.0, so a ban of just a certificate names that.
const NO_ADDRESS = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0]);
/** Murmur drops entries with a shorter mask */
const MIN_MASK = 8;

function parseV4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) < 256)) return null;
  return parts.map(Number);
}

function parseV6(text: string): number[] | null {
  // An IPv4 address may take the place of the last two groups
  const tail = /^(.*:)([^:]*\.[^:]*)$/.exec(text);
  if (tail) {
    const v4 = parseV4(tail[2]);
    if (!v4) return null;
    text = `${tail[1]}${(v4[0] << 8 | v4[1]).toString(16)}:${(v4[2] << 8 | v4[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const [head, rest] = halves.map(h => (h ? h.split(':') : []));
  const given = head.length + (rest?.length ?? 0);
  if (rest ? given > 7 : given !== 8) return null;
  const groups = [...head, ...Array<string>(8 - given).fill('0'), ...(rest ?? [])];
  if (!groups.every(g => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}

/** An address as people write it, into the 16 bytes Murmur uses. */
export function parseAddress(text: string): { bytes: Uint8Array; v4: boolean } | null {
  const v4 = parseV4(text);
  if (v4) return { bytes: Uint8Array.from([...NO_ADDRESS.slice(0, 12), ...v4]), v4: true };
  const v6 = parseV6(text);
  return v6 && { bytes: Uint8Array.from(v6), v4: false };
}

/** Address and prefix length as people write them; null when the ban is for a certificate only. */
export function formatAddress(a: Uint8Array, mask: number): { address: string; prefix: number; v4: boolean } | null {
  if (a.every((b, i) => b === NO_ADDRESS[i]) && mask === 128 || a.every(b => !b)) return null;
  const dotted = [...a.slice(-4)].join('.');
  if (mapped(a)) {
    // A mask that reaches beyond the IPv4 part has no IPv4 prefix
    return mask > 96 ? { address: dotted, prefix: mask - 96, v4: true } : { address: `::ffff:${dotted}`, prefix: mask, v4: false };
  }
  const groups = Array.from({ length: 8 }, (_, i) => (a[2 * i] << 8 | a[2 * i + 1]).toString(16));
  // The longest run of two or more zero groups becomes ::, the first one of equals
  const run = [...`${groups.join(':')}:`.matchAll(/(?<![^:])(?:0:){2,}/g)].sort((x, y) => y[0].length - x[0].length)[0];
  let address = groups.join(':');
  if (run) {
    const n = run[0].length / 2, at = `${address}:`.slice(0, run.index).split(':').length - 1;
    address = `${groups.slice(0, at).join(':')}::${groups.slice(at + n).join(':')}`;
  }
  return { address, prefix: mask, v4: false };
}

// ─── Duration ────────────────────────────────────────────────────────────────

export const BAN_UNITS = { day: 86400, hour: 3600, minute: 60, second: 1 } as const;
export type BanUnit = keyof typeof BAN_UNITS;
const MAX_DURATION = 0xffffffff;

/** In the largest unit that comes out even. */
export function splitDuration(seconds: number): { amount: number; unit: BanUnit } {
  const unit = (Object.keys(BAN_UNITS) as BanUnit[]).find(u => seconds % BAN_UNITS[u] === 0)!;
  return { amount: seconds / BAN_UNITS[unit], unit };
}

/** Milliseconds, or null when the server sent nothing readable. */
export const banStart = (b: Ban): number | null => parseLastSeen(b.start);

/** When it ends, or null for one without an end or a readable start. */
export function banEnd(b: Ban): number | null {
  const start = banStart(b);
  return b.duration && start != null ? start + b.duration * 1000 : null;
}

// ─── The form ────────────────────────────────────────────────────────────────

/** A ban as typed in. An empty mask is the whole address. */
export interface BanDraft {
  address: string;
  mask: string;
  hash: string;
  name: string;
  reason: string;
  unit: BanUnit | 'permanent';
  amount: string;
}

export interface BanProblems { address?: boolean; mask?: boolean; hash?: boolean; amount?: boolean; empty?: boolean }

export function draftOf(b: Ban | null): BanDraft {
  if (!b) return { address: '', mask: '', hash: '', name: '', reason: '', unit: 'permanent', amount: '1' };
  const at = formatAddress(b.address, b.mask);
  const time = b.duration ? splitDuration(b.duration) : null;
  return {
    address: at?.address ?? '', mask: !at || b.mask === 128 ? '' : String(at.prefix), hash: b.hash,
    name: b.name, reason: b.reason, unit: time?.unit ?? 'permanent', amount: String(time?.amount ?? 1)
  };
}

const digits = (text: string) => (/^\d{1,10}$/.test(text) ? Number(text) : NaN);

/** The ban to send, or what is wrong with the draft. What was not touched stays as the server had it. */
export function banFromDraft(d: BanDraft, old: Ban | null): { ban: Ban } | { problems: BanProblems } {
  const was = draftOf(old);
  const problems: BanProblems = {};
  const text = d.address.trim(), prefix = d.mask.trim();
  const hashText = d.hash.trim();

  let { address, mask } = old ?? { address: NO_ADDRESS, mask: 128 };
  if (!old || text !== was.address || (text && prefix !== was.mask)) {
    if (!text) { address = NO_ADDRESS; mask = 128; }
    else {
      const at = parseAddress(text);
      // Nobody has an address of only zeros, and the server would drop it
      if (!at || at.bytes.slice(at.v4 ? 12 : 0).every(b => !b)) problems.address = true;
      const bits = at?.v4 ? 32 : 128;
      const n = prefix ? digits(prefix) : bits;
      // Never 0 for IPv4: that is everyone
      if (!(n >= (at?.v4 ? 1 : MIN_MASK) && n <= bits)) problems.mask = true;
      if (at) { address = at.bytes; mask = n + 128 - bits; }
    }
  }

  let hash = old?.hash ?? '';
  if (hashText !== was.hash.trim()) {
    // Murmur compares with its own lower case SHA-1
    hash = hashText.replace(/[\s:]/g, '').toLowerCase();
    if (hash && !/^[0-9a-f]{40}$/.test(hash)) problems.hash = true;
  }
  if (!text && !hashText) problems.empty = true;

  let duration = 0;
  if (d.unit !== 'permanent') {
    duration = digits(d.amount.trim()) * BAN_UNITS[d.unit];
    if (!(duration >= 1 && duration <= MAX_DURATION)) problems.amount = true;
  }
  if (Object.keys(problems).length) return { problems };
  const typed = (now: string, before: string) => (old && now === before ? before : now.trim());
  return { ban: { address, mask, hash, name: typed(d.name, was.name), reason: typed(d.reason, was.reason), start: old ? old.start : null, duration } };
}

// ─── Reading and writing ─────────────────────────────────────────────────────

const key = (b: Ban, start = true) => JSON.stringify([[...b.address], b.mask, b.name, b.hash, b.reason, b.duration, start ? b.start : null]);
/** Every field the same. A new ban has no start yet, so it matches whatever the server gave it. */
export const sameBan = (a: Ban, b: Ban): boolean => {
  const start = a.start != null && b.start != null;
  return key(a, start) === key(b, start);
};

type Client = Pick<MumbleClient, 'on' | 'flushed' | 'queryBans' | 'saveBans'>;
const READ_TIMEOUT_MS = 8000;

/** Asks for the list. null when it did not come: refused, no answer or the connection closed. */
export function readBans(client: Client, ms = READ_TIMEOUT_MS): Promise<Ban[] | null> {
  return new Promise(resolve => {
    let asked = false;
    const done = (list: Ban[] | null) => { for (const off of offs) off(); clearTimeout(timer); resolve(list); };
    const offs = [
      client.on('banList', list => { if (asked) done(list); }),
      client.on('permissionDenied', d => { if (asked && d.permission === PERM.Ban) done(null); }),
      client.on('close', () => done(null))
    ];
    let over = false;
    const timer = setTimeout(() => { over = true; done(null); }, ms);
    // An answer to an earlier question would be an older list
    void client.flushed().then(() => { if (!over) { asked = true; client.queryBans(); } });
  });
}

/** Removes an entry, adds one, or both for an edit. */
export interface BanChange { remove?: Ban; add?: Ban }

/**
 * unread: the list could not be read, so nothing was written. gone: someone else changed or removed
 * the entry, nothing written either. refused: the server's list does not have the change.
 * unconfirmed: written, but the list did not come back.
 */
export type BanResult = 'done' | 'unread' | 'gone' | 'refused' | 'unconfirmed';

const running = new WeakMap<Client, Promise<unknown>>();

/** Applies a change to the list as it is now, and returns the server's list afterwards. */
export function changeBans(client: Client, change: BanChange, ms = READ_TIMEOUT_MS): Promise<{ result: BanResult; bans: Ban[] | null }> {
  // One at a time: two that read the same list would undo each other
  const next = (running.get(client) ?? Promise.resolve()).then(() => apply(client, change, ms));
  running.set(client, next.catch(() => {}));
  return next;
}

async function apply(client: Client, { remove, add }: BanChange, ms: number): Promise<{ result: BanResult; bans: Ban[] | null }> {
  const before = await readBans(client, ms);
  // Writing without it would lift every ban
  if (!before) return { result: 'unread', bans: null };
  const next = [...before];
  if (remove) {
    const at = before.findIndex(b => sameBan(b, remove));
    if (at < 0) return { result: 'gone', bans: before };
    next.splice(at, 1, ...(add ? [add] : []));
  } else if (add) next.push(add);

  let denied = false;
  const off = client.on('permissionDenied', d => { if (d.permission === PERM.Ban) denied = true; });
  client.saveBans(next);
  const bans = await readBans(client, ms);
  off();
  if (denied) return { result: 'refused', bans };
  if (!bans) return { result: 'unconfirmed', bans };
  const count = (list: Ban[], b: Ban) => list.filter(x => sameBan(x, b)).length;
  // The server drops what it finds invalid without a word. It also drops bans that have ended.
  const ended = add && (banEnd(add) ?? Infinity) <= Date.now();
  const kept = (b: Ban) => count(bans, b) >= count(next, b);
  const left = (b: Ban) => count(bans, b) <= count(next, b);
  return { result: (!add || ended || kept(add)) && (!remove || left(remove)) ? 'done' : 'refused', bans };
}
