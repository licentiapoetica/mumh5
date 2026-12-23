// Channel links as Murmur applies them. Links go both ways and chain: speech in a channel reaches
// every channel connected to it through links (Channel::allLinks), but only those where the speaker
// may Speak. Adding a link needs Link on both channels, removing one only on the channel edited
// (Server::msgChannelState).
import { PERM } from './client.ts';

export interface Linkable { links: Set<number> }

/** Every channel connected to `id` through links, directly or through others, without `id` itself. */
export function linkedGroup(channels: ReadonlyMap<number, Linkable>, id: number): Set<number> {
  const seen = new Set<number>([id]);
  const todo = [id];
  while (todo.length) {
    for (const next of channels.get(todo.pop()!)?.links ?? []) {
      if (seen.has(next) || !channels.has(next)) continue;
      seen.add(next);
      todo.push(next);
    }
  }
  seen.delete(id);
  return seen;
}

// true / false when known, null while the server has not said
export type Can = (channelId: number, bit: number) => boolean | null;

const both = (a: boolean | null, b: boolean | null): boolean | null =>
  a === false || b === false ? false : a === true && b === true ? true : null;

/** Whether linking `from` with `to` is allowed. */
export function mayLink(can: Can, from: number, to: number): boolean | null {
  return both(can(from, PERM.LinkChannel), can(to, PERM.LinkChannel));
}

/** Whether removing links from `from` is allowed (the other side is not checked). */
export function mayUnlink(can: Can, from: number): boolean | null {
  return can(from, PERM.LinkChannel);
}

/** How a channel relates to the channel you are in, for the tree. */
export type LinkState =
  | { kind: 'none' }
  // Linked to your channel: your voice reaches it, unless you may not speak there
  | { kind: 'yours'; heard: boolean | null }
  // Your own channel, linked to others
  | { kind: 'here' }
  // Linked to other channels, not to yours
  | { kind: 'other' };

export function linkState(channels: ReadonlyMap<number, Linkable>, can: Can, id: number, mine: number | null): LinkState {
  if (mine != null && id === mine) return channels.get(id)?.links.size ? { kind: 'here' } : { kind: 'none' };
  if (mine != null && linkedGroup(channels, mine).has(id)) return { kind: 'yours', heard: can(id, PERM.Speak) };
  return channels.get(id)?.links.size ? { kind: 'other' } : { kind: 'none' };
}
