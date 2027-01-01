import { PERM, type Channel, type MumbleClient } from './client.ts';

/** An entry of the server's list of registered users. */
export interface RegisteredUser {
  id: number;
  name: string;
  /**
   * Milliseconds; null when the server sent none or nothing readable. The server counts connecting and
   * changing channel, not leaving; the client adds the leaving it saw itself.
   */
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

/** Last seen before `before`. Someone online is seen now, and an unknown time says nothing. */
export function isInactive(user: RegisteredUser, online: { has(id: number): boolean }, before: number): boolean {
  return user.lastSeen != null && user.lastSeen < before && !online.has(user.id);
}

type Client = Pick<MumbleClient, 'on' | 'flushed' | 'queryUserList' | 'removeRegistrations' | 'users' | 'self'>;

/** Asks for the list. null when it did not come: refused, no answer or the connection closed. */
function readUsers(client: Client, ms: number): Promise<RegisteredUser[] | null> {
  return new Promise(resolve => {
    let asked = false, over = false;
    const done = (list: RegisteredUser[] | null) => { over = true; for (const off of offs) off(); clearTimeout(timer); resolve(list); };
    const offs = [
      client.on('userList', list => { if (asked) done(list); }),
      client.on('permissionDenied', d => { if (asked && d.permission === PERM.Register) done(null); }),
      client.on('close', () => done(null))
    ];
    const timer = setTimeout(done, ms, null);
    // An answer to an earlier question would be an older list
    void client.flushed().then(() => { if (!over) { asked = true; client.queryUserList(); } });
  });
}

export type Registration = Pick<RegisteredUser, 'id' | 'name'>;

/**
 * unread: the list could not be read, so nothing was sent. unconfirmed: sent, but the list did not
 * come back. kept: not sent, since they were seen again, go by another name now or may not be removed.
 * refused: still listed afterwards.
 */
export interface RemovalResult {
  result: 'done' | 'unread' | 'unconfirmed';
  removed: Registration[];
  kept: Registration[];
  refused: Registration[];
}

/**
 * Removes several registrations. The list is read again first: an id may belong to someone else by
 * now, and with `before` whoever was seen since then stays.
 */
export async function removeSeveral(client: Client, people: readonly Registration[], before: number | null, ms = 8000): Promise<RemovalResult> {
  const now = await readUsers(client, ms);
  if (!now) return { result: 'unread', removed: [], kept: [], refused: [] };
  const online = new Set([...client.users.values()].map(u => u.userId).filter(id => id != null));
  const kept: Registration[] = [], gone: Registration[] = [], sent: Registration[] = [];
  for (const p of people) {
    const entry = now.find(u => u.id === p.id);
    if (!entry) gone.push(p);
    else if (p.id === 0 || p.id === client.self?.userId || entry.name !== p.name || (before != null && !isInactive(entry, online, before))) kept.push(p);
    else sent.push(p);
  }
  if (!sent.length) return { result: 'done', removed: gone, kept, refused: [] };
  client.removeRegistrations(sent.map(p => p.id));
  const after = await readUsers(client, ms);
  if (!after) return { result: 'unconfirmed', removed: gone, kept, refused: [] };
  // The id alone may already be the next person's
  const listed = (p: Registration) => after.some(u => u.id === p.id && u.name === p.name);
  return { result: 'done', removed: [...gone, ...sent.filter(p => !listed(p))], kept, refused: sent.filter(listed) };
}
