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
  'Could not reach the proxy.': () => t('reason.noProxy'),
  // The TLS connection (electron/tls-transport.ts)
  'Connection closed': () => t('reason.connectionClosed'),
  // The web gateway (crates/web, crates/core/src/transport.rs)
  'Mumble server closed the TLS connection': () => t('reason.connectionClosed'),
  'Expected connection handshake': () => t('reason.expected'),
  'Invalid host': () => t('reason.invalidRequest'),
  'Invalid port': () => t('reason.invalidRequest'),
  'Invalid server address': () => t('reason.invalidRequest'),
  'Handshake too large': () => t('reason.tooLarge'),
  'Frame too large': () => t('reason.tooLarge'),
  'Request too large': () => t('reason.tooLarge'),
  'Server is not permitted by this gateway': () => t('reason.notPermitted'),
  'Server has no addresses': () => t('reason.noAddress'),
  'Private server address is not permitted': () => t('reason.private'),
  'This proxy does not connect to private addresses': () => t('reason.private'),
  'Identity service busy; try again': () => t('web.busy'),
  'Cannot open PKCS#12 backup: check the password': () => t('reason.badP12'),
  'Backup contains no certificate': () => t('reason.noKey'),
  'Backup contains no private key': () => t('reason.noKey'),
  'Certificate and key do not match': () => t('reason.keyMismatch'),
  // Identities
  'The identity takes too long to process': () => t('reason.keySlow'),
  'Invalid key size': () => t('reason.keySize'),
  'Could not open the file. Wrong password, or not a PKCS#12 certificate.': () => t('reason.badP12'),
  'The file does not contain both a certificate and its private key.': () => t('reason.noKey'),
  'No certificate from the desktop Mumble client was found.': () => t('reason.noMumbleCert'),
  'Identity not found.': () => t('web.notFound'),
  // Mumpeer links (electron/mumpeer.ts and the proxy)
  'Mumpeer failed': () => t('peer.failed'),
  'Mumpeer setup timed out': () => t('peer.timeout'),
  'Mumpeer certificate or protocol did not match': () => t('peer.mismatch'),
  'Could not connect to mumpeer over TLS': () => t('peer.tls'),
  'Could not connect to mumpeer': () => t('peer.connect'),
  'The mumpeer link closed': () => t('peer.closed'),
  'Invalid mumpeer frame': () => t('peer.frame'),
  'Invalid mumpeer control message': () => t('peer.control'),
  'The mumpeer allocation closed': () => t('peer.allocationClosed'),
  'The mumpeer allocation is unavailable': () => t('peer.allocation'),
  'The mumpeer link is unavailable': () => t('peer.link'),
  'Mumpeer is unavailable on this proxy': () => t('peer.proxy'),
  'Too many mumpeer requests at once': () => t('peer.busy'),
  'Invalid mumpeer connection': () => t('peer.invalid'),
  'That mumpeer connection is already open': () => t('peer.open'),
  'Too many mumpeer connections': () => t('peer.many'),
  'Too many mumpeer connections, try again in a minute': () => t('peer.manyWait'),
  'This proxy only allows a relay on the Mumble server host': () => t('peer.sameHost'),
  'This proxy does not allow that relay port': () => t('peer.port'),
  'Unknown mumpeer request': () => t('peer.unknown'),
  // Update check (src/core/update-check.ts)
  'No build commit to compare': () => t('updateError.noCommit'),
  'GitHub does not know this build': () => t('updateError.unknown'),
  'No build id to compare': () => t('updateError.noId'),
  'The site sent no build id': () => t('updateError.siteNoId')
};

// Reasons with a value in them
const patterns: [RegExp, (a: string, b: string) => string][] = [
  [/^(?:Reading|Writing) Mumble TLS stream: (.*)$/, error => t('reason.serverLost', { error })],
  [/^Connection closed \(code (\d+), unclean\)$/, code => t('reason.closedUnclean', { code })],
  [/^Connection closed \(code (\d+)\)$/, code => t('reason.closedCode', { code })],
  [/^Could not reach the proxy \(code (\d+)\)$/, code => t('reason.noProxyCode', { code })],
  [/^This certificate is already stored as "(.*)"\.$/, name => t('web.alreadyStored', { name })],
  [/^Could not reach the list server \((.*)\)$/, error => t('reason.listUnreachable', { error })],
  [/^The list server answered with HTTP (\d+)$/, status => t('reason.listStatus', { status })],
  [/^Mumpeer refused the link \((.*)\)$/, code => t('peer.refused', { code })],
  [/^Relay port (\d+) is not allowed$/, port => t('peer.portRefused', { port })],
  [/^GitHub answered (\d+)$/, status => t('updateError.github', { status })],
  [/^The site answered (\d+)$/, status => t('updateError.site', { status })]
];

export function reasonText(reason: string): string {
  const known = reasons[reason];
  if (known) return known();
  for (const [pattern, say] of patterns) {
    const found = pattern.exec(reason);
    if (found) return say(found[1], found[2] ?? '');
  }
  return reason;
}

// The save dialog for an identity backup belongs to the desktop's main process
export const exportWords = () => ({
  title: t('identity.saveDialog'),
  filter: t('identity.fileType')
});
