import type { Channel } from './client.ts';

/** An entry of the server's list of registered users. */
export interface RegisteredUser {
  id: number;
  name: string;
  /** Milliseconds; null when the server sent none or nothing readable */
  lastSeen: number | null;
  lastChannel: number | null;
}

const STAMP = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Murmur's last_seen, "2026-12-31T00:42:16Z" (measured on 1.5.915 and 1.5.939, always UTC). A time
 * without a zone could mean anything, so it counts as unreadable.
 */
export function parseLastSeen(text: string | null | undefined): number | null {
  const m = STAMP.exec(text ?? '');
  if (!m) return null;
  // Date.parse may turn February 30 into March 2
  const day = Date.parse(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(day) || new Date(day).toISOString().slice(0, 10) !== m[1]) return null;
  const at = Date.parse(text!);
  return at > 0 ? at : null;
}

/**
 * The channel to name for someone's last_channel, looked up when the list arrives. Not for 0: Murmur
 * also puts people there whose last channel was deleted, so it does not say they were in the root.
 */
export function lastChannelOf(user: RegisteredUser, channels: ReadonlyMap<number, Channel>): Channel | null {
  return user.lastChannel ? channels.get(user.lastChannel) ?? null : null;
}

/** Its name while it still exists. A deleted channel's id goes to the next new one, so the id alone does not tell. */
export function lastChannelName(channel: Channel | null, channels: ReadonlyMap<number, Channel>): string | null {
  return channel && channels.get(channel.id) === channel ? channel.name || null : null;
}
