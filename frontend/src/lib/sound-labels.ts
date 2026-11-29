// Names of the notification events (src/core/sound-events.ts) in the language in use.
// The Record types make svelte-check fail when an event or group has no text.
import type { SOUND_EVENTS, SoundEvent } from '../core/sound-events.ts';
import { t } from './i18n.svelte.ts';

type Group = (typeof SOUND_EVENTS)[number]['group'];

const groups: Record<Group, () => string> = {
  Connection: () => t('sound.group.connection'),
  You: () => t('sound.group.you'),
  'Your channel': () => t('sound.group.channel'),
  'Screen sharing': () => t('settings.tab.sharing'),
  Chat: () => t('sound.group.chat'),
  'Microphone and sound': () => t('sound.group.audio'),
  Channels: () => t('sound.group.channels')
};

const events: Record<SoundEvent, () => string> = {
  connected: () => t('sound.connected'),
  disconnected: () => t('sound.disconnected'),
  connectionLost: () => t('sound.connectionLost'),
  error: () => t('sound.error'),
  switchedChannel: () => t('sound.switchedChannel'),
  moved: () => t('sound.moved'),
  kicked: () => t('sound.kicked'),
  banned: () => t('sound.banned'),
  denied: () => t('sound.denied'),
  userConnected: () => t('sound.userConnected'),
  userDisconnected: () => t('sound.userDisconnected'),
  userJoined: () => t('sound.userJoined'),
  userLeft: () => t('sound.userLeft'),
  userMovedIn: () => t('sound.userMovedIn'),
  userMovedOut: () => t('sound.userMovedOut'),
  userKicked: () => t('sound.userKicked'),
  userBanned: () => t('sound.userBanned'),
  recordingStarted: () => t('sound.recordingStarted'),
  recordingStopped: () => t('sound.recordingStopped'),
  shareStarted: () => t('sound.shareStarted'),
  shareStopped: () => t('sound.shareStopped'),
  viewerJoined: () => t('sound.viewerJoined'),
  viewerLeft: () => t('sound.viewerLeft'),
  message: () => t('sound.message'),
  privateMessage: () => t('sound.privateMessage'),
  poke: () => t('sound.poke'),
  messageSent: () => t('sound.messageSent'),
  uploadDone: () => t('sound.uploadDone'),
  uploadFailed: () => t('sound.uploadFailed'),
  mute: () => t('sound.mute'),
  unmute: () => t('sound.unmute'),
  deafen: () => t('sound.deafen'),
  undeafen: () => t('sound.undeafen'),
  pttDown: () => t('sound.pttDown'),
  pttUp: () => t('sound.pttUp'),
  talkingWhileMuted: () => t('sound.talkingWhileMuted'),
  channelCreated: () => t('sound.channelCreated'),
  channelDeleted: () => t('sound.channelDeleted'),
  channelEdited: () => t('sound.channelEdited'),
  channelMoved: () => t('sound.channelMoved')
};

export const soundGroup = (group: Group): string => groups[group]();
export const soundName = (id: SoundEvent): string => events[id]();
