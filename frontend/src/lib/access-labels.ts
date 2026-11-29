// Texts of the permission groups, permissions and presets in src/core/access.ts, and the
// password problems of src/core/channel-password.ts, in the language in use. Core stays English.
import { PERM } from '../core/client.ts';
import { t } from './i18n.svelte.ts';

const groups: Record<string, () => string> = {
  'Voice and chat': () => t('access.group.voice'),
  Moderation: () => t('access.group.moderation'),
  Channels: () => t('sound.group.channels'),
  Server: () => t('access.group.server')
};

const permissions: Record<number, [() => string, () => string]> = {
  [PERM.Traverse]: [() => t('perm.traverse'), () => t('perm.traverseHelp')],
  [PERM.Enter]: [() => t('perm.enter'), () => t('perm.enterHelp')],
  [PERM.Speak]: [() => t('perm.speak'), () => t('perm.speakHelp')],
  [PERM.Whisper]: [() => t('perm.whisper'), () => t('perm.whisperHelp')],
  [PERM.TextMessage]: [() => t('perm.message'), () => t('perm.messageHelp')],
  [PERM.Listen]: [() => t('perm.listen'), () => t('perm.listenHelp')],
  [PERM.MuteDeafen]: [() => t('perm.muteOthers'), () => t('perm.muteOthersHelp')],
  [PERM.Move]: [() => t('perm.move'), () => t('perm.moveHelp')],
  [PERM.Kick]: [() => t('perm.kick'), () => t('perm.kickHelp')],
  [PERM.Ban]: [() => t('perm.ban'), () => t('perm.banHelp')],
  [PERM.ResetUserContent]: [() => t('perm.reset'), () => t('perm.resetHelp')],
  [PERM.MakeChannel]: [() => t('perm.create'), () => t('perm.createHelp')],
  [PERM.MakeTempChannel]: [() => t('perm.createTemp'), () => t('perm.createTempHelp')],
  [PERM.LinkChannel]: [() => t('perm.link'), () => t('perm.linkHelp')],
  [PERM.Register]: [() => t('perm.register'), () => t('perm.registerHelp')],
  [PERM.SelfRegister]: [() => t('perm.selfRegister'), () => t('perm.selfRegisterHelp')],
  [PERM.Write]: [() => t('perm.admin'), () => t('perm.adminHelp')]
};

const presets: Record<string, [() => string, () => string]> = {
  open: [() => t('preset.open'), () => t('preset.openHelp')],
  registered: [() => t('preset.registered'), () => t('preset.registeredHelp')],
  stage: [() => t('preset.stage'), () => t('preset.stageHelp')],
  quiet: [() => t('preset.quiet'), () => t('preset.quietHelp')],
  admins: [() => t('preset.admins'), () => t('preset.adminsHelp')]
};

const passwords: Record<string, () => string> = {
  'A channel password cannot start with !, ~, # or $.': () => t('password.operator')
};

export const permissionGroupName = (name: string): string => groups[name]?.() ?? name;
export const permissionName = (bit: number): string => permissions[bit]?.[0]() ?? '';
export const permissionHelp = (bit: number): string => permissions[bit]?.[1]() ?? '';
export const presetName = (id: string): string => presets[id]?.[0]() ?? id;
export const presetHelp = (id: string): string => presets[id]?.[1]() ?? '';
export const passwordProblemText = (problem: string): string => passwords[problem]?.() ?? problem;
