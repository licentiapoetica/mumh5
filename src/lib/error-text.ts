// Texts for what core and the transports report in English: denials from the server and the
// reasons a connection ended. Text a server wrote itself passes through unchanged.
import { describeDenial, type Denial } from '../core/client.ts';
import { t } from './i18n.svelte.ts';

const permissions: Record<number, () => string> = {
  0x1: () => t('acl.write'), 0x2: () => t('acl.traverse'), 0x4: () => t('acl.enter'), 0x8: () => t('perm.speak'),
  0x10: () => t('acl.muteDeafen'), 0x20: () => t('acl.move'), 0x40: () => t('acl.make'), 0x80: () => t('acl.link'),
  0x100: () => t('perm.whisper'), 0x200: () => t('acl.text'), 0x400: () => t('acl.makeTemp'), 0x800: () => t('perm.listen'),
  0x10000: () => t('acl.kick'), 0x20000: () => t('acl.ban'), 0x40000: () => t('acl.register'), 0x80000: () => t('perm.selfRegister'),
  0x100000: () => t('acl.reset')
};

export const denialText = (d: Denial, channelName?: string): string => describeDenial(d, channelName, {
  other: () => t('denied.other'),
  permission: (bit, channel) => {
    const what = permissions[bit]?.() ?? t('denied.thisAction');
    return channel
      ? t('denied.permissionIn', { what, channel })
      : t('denied.permission', { what });
  },
  superUser: () => t('denied.superUser'),
  channelName: () => t('denied.channelName'),
  tooLong: () => t('denied.tooLong'),
  temporary: () => t('denied.temporary'),
  certificate: () => t('denied.certificate'),
  userName: name => name
    ? t('denied.userNameNamed', { name })
    : t('denied.userName'),
  full: () => t('denied.full'),
  nesting: () => t('denied.nesting'),
  limit: () => t('denied.limit')
});

const reasons: Record<string, () => string> = {
  'Connection lost': () => t('home.lost'),
  'Connection timed out': () => t('reason.timeout'),
  'Login timed out': () => t('reason.loginTimeout'),
  'Rejected': () => t('reason.rejected'),
  'The connection is closed': () => t('reason.closed'),
  'Could not reach the proxy.': () => t('reason.noProxy')
};

export const reasonText = (reason: string): string => reasons[reason]?.() ?? reason;
