import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moderationAllowed, resetContentState } from '../src/core/moderation.ts';
import { PERM } from '../src/core/client.ts';

const other = { channelId: 4, userId: null as number | null };

test('unknown permissions leave everything offered', () => {
  const a = moderationAllowed(() => null, other, false);
  assert.ok(Object.values(a).every(v => v));
});

test('mute, deafen, priority and suppression follow the person\'s channel', () => {
  const can = (ch: number, bit: number) => bit === PERM.MuteDeafen ? ch === 4 : false;
  assert.equal(moderationAllowed(can, other, false).mute, true);
  assert.equal(moderationAllowed(can, other, false).liftSuppress, true);
  assert.equal(moderationAllowed(can, { ...other, channelId: 5 }, false).mute, false);
  assert.equal(moderationAllowed(can, { ...other, channelId: 5 }, false).priority, false);
});

test('kick, ban, register and removing content are checked on root', () => {
  const can = (ch: number, bit: number) => ch === 0 && (bit === PERM.Kick || bit === PERM.ResetUserContent);
  const a = moderationAllowed(can, other, false);
  assert.deepEqual([a.kick, a.ban, a.register, a.resetContent], [true, false, false, true]);
  const banOnly = moderationAllowed((_, bit) => bit === PERM.Ban, other, false);
  assert.deepEqual([banOnly.kick, banOnly.ban], [true, true], 'Ban also allows kicking');
});

test('registering yourself needs Self-register, not Register', () => {
  const can = (_: number, bit: number) => bit === PERM.SelfRegister;
  assert.equal(moderationAllowed(can, other, true).register, true);
  assert.equal(moderationAllowed(can, other, false).register, false);
});

test('removing content sends an empty comment and picture only for what is there', () => {
  const full = { comment: 'hi', commentHash: null, texture: new Uint8Array([1]), textureHash: null };
  assert.deepEqual(resetContentState(full), { comment: '', texture: new Uint8Array(0) });
  assert.deepEqual(resetContentState({ ...full, texture: null, textureHash: new Uint8Array([1]) }), { comment: '', texture: new Uint8Array(0) });
  assert.deepEqual(resetContentState({ comment: '', commentHash: null, texture: null, textureHash: null }), null);
  assert.deepEqual(resetContentState({ ...full, texture: null }), { comment: '' });
});
