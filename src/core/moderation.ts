// What the server would let you do to another person, for greying out menu entries.
// Unknown permissions (null) count as allowed: the server decides and answers with a denial.
import { PERM } from './client.ts';

type Can = (channelId: number, bit: number) => boolean | null;

export interface ModerationAllowed {
  mute: boolean; deafen: boolean; priority: boolean; liftSuppress: boolean;
  kick: boolean; ban: boolean; register: boolean; resetContent: boolean;
}

export function moderationAllowed(can: Can, u: { channelId: number }, isSelf: boolean): ModerationAllowed {
  const ok = (channel: number, bit: number) => can(channel, bit) !== false;
  // Mute, deafen, priority and suppression are checked on the person's channel; the rest on root
  const md = ok(u.channelId, PERM.MuteDeafen);
  return {
    mute: md, deafen: md, priority: md, liftSuppress: md,
    // Ban also allows kicking
    kick: ok(0, PERM.Kick) || ok(0, PERM.Ban),
    ban: ok(0, PERM.Ban),
    register: ok(0, isSelf ? PERM.SelfRegister : PERM.Register),
    resetContent: ok(0, PERM.ResetUserContent)
  };
}

// The UserState fields that empty someone's content, or null when there is nothing to remove.
// Hashes count as content: the server only announced it.
export function resetContentState(u: {
  comment: string; commentHash: Uint8Array | null; texture: Uint8Array | null; textureHash: Uint8Array | null;
}): { comment?: string; texture?: Uint8Array } | null {
  const out: { comment?: string; texture?: Uint8Array } = {};
  if (u.comment || u.commentHash) out.comment = '';
  if (u.texture?.length || u.textureHash) out.texture = new Uint8Array(0);
  return Object.keys(out).length ? out : null;
}
