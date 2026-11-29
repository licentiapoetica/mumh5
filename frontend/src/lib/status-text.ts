// Why a file transfer, a direct link or mumpeer is in the state it is. These are kept in English
// (some come from the other client, some are compared in code) and translated where shown.
import { shareReason } from './share-reasons.ts';
import { reasonText } from './error-text.ts';
import { t } from './i18n.svelte.ts';

const texts: Record<string, () => string> = {
  // Mumpeer status
  'Not available on this connection': () => t('mumpeer.noConnection'),
  'Discovery is off': () => t('mumpeer.discoveryOff'),
  'Not used for screen sharing': () => t('mumpeer.notScreen'),
  'Not used for files': () => t('mumpeer.notFiles'),
  'Multiple relay bots announced': () => t('mumpeer.multiple'),
  'The relay identity changed': () => t('mumpeer.changed'),
  'Waiting for relay bot to reconnect': () => t('mumpeer.waiting'),
  'Relay announced on a different host': () => t('mumpeer.otherHost'),
  'No relay announced': () => t('mumpeer.none'),
  'Relay trust required': () => t('mumpeer.trustNeeded'),
  'Relay unavailable': () => t('mumpeer.unavailable'),
  'Screen sharing is disabled on the relay': () => t('mumpeer.screenDisabled'),
  'Files are disabled on the relay': () => t('mumpeer.filesDisabled'),
  'Server registration required': () => t('mumpeer.registration'),
  'The other user left': () => t('mumpeer.userLeft'),
  'The same certificate on both sides': () => t('mumpeer.sameCert'),
  'The other user is not registered on this server': () => t('mumpeer.otherUnregistered'),
  'Not available for this user': () => t('mumpeer.notForUser'),
  // Mumpeer failures
  'Both users must register on this Mumble server to use mumpeer.': () => t('mumpeer.bothRegister'),
  'The server restricts mumpeer to certain groups.': () => t('mumpeer.groups'),
  'The relay reached its pair limit. Try again shortly.': () => t('mumpeer.pairLimit'),
  'Mumpeer is full.': () => t('mumpeer.full'),
  'Mumpeer is unavailable.': () => t('mumpeer.down'),
  'The relay operator disabled screen sharing.': () => t('mumpeer.operatorScreen'),
  'The other user left the server.': () => t('mumpeer.leftServer'),
  'The relay bot has not discovered the other user.': () => t('mumpeer.peerUnknown'),
  'The relay bot has not discovered this client.': () => t('mumpeer.selfUnknown'),
  'The relay bot refused the request.': () => t('mumpeer.refused'),
  'Mumpeer is in use between you for something else.': () => t('mumpeer.inUse'),
  'Mumpeer is in use by another session of this user.': () => t('mumpeer.otherSession'),
  'The share ended.': () => t('mumpeer.shareEnded'),
  'The relay bot did not supply a token in time.': () => t('mumpeer.noToken'),
  'The other client did not confirm the relay in time.': () => t('mumpeer.noConfirm'),
  'The mumpeer trust settings changed.': () => t('mumpeer.trustChanged'),
  'Mumpeer was turned off.': () => t('mumpeer.off'),
  'The other user left the share.': () => t('mumpeer.leftShare'),
  'The mumpeer announcement changed.': () => t('mumpeer.announcement'),
  'Disconnected from the Mumble server.': () => t('mumpeer.disconnected'),
  'A mumpeer connection for this share already exists.': () => t('mumpeer.exists'),
  // File transfers
  'Downloading needs a server running Mumble 1.4 or newer': () => t('file.oldServer'),
  'Nobody online has this file right now': () => t('file.nobodyHas'),
  'Disconnected': () => t('file.disconnected'),
  'The transfer stopped': () => t('file.transferStopped'),
  'The file did not arrive intact': () => t('file.corrupt'),
  // Direct links
  'Declined by you, so it goes through the Mumble server': () => t('fileLink.declinedByYou'),
  'Declined': () => t('fileLink.declined'),
  'No usable mumpeer relay on their side': () => t('fileLink.noRelayThere'),
  'You trust different mumpeer relays': () => t('fileLink.otherRelays'),
  'The link closed before the file was complete': () => t('fileLink.closedEarly'),
  'Did not connect in time': () => t('fileLink.noConnect'),
  'The link closed': () => t('fileLink.closed'),
  'The file is not here': () => t('fileLink.notHere'),
  'The file is not on their side any more': () => t('fileLink.notThere'),
  'Links are off here': () => t('fileLink.offHere'),
  'Links are off on their side': () => t('fileLink.offThere'),
  'Links are off on their side, or they run an older version': () => t('fileLink.offOrOld'),
  'Too many links at once': () => t('fileLink.tooManyHere'),
  'They serve too many links at once': () => t('fileLink.tooManyThere'),
  'Only mumpeer is allowed here': () => t('fileLink.onlyHere'),
  'They only take links through mumpeer': () => t('fileLink.onlyThere'),
  'The relay pair was not set up': () => t('fileLink.noPairHere'),
  'The relay pair was not set up on their side': () => t('fileLink.noPairThere'),
  'Could not answer the offer': () => t('fileLink.noAnswerHere'),
  'Their side could not answer the offer': () => t('fileLink.noAnswerThere')
};

export function statusText(status: string): string {
  const known = texts[status];
  if (known) return known();
  const available = 'Available · ';
  if (status.startsWith(available)) return t('mumpeer.available', { host: status.slice(available.length) });
  const there = 'Mumpeer on their side: ', here = 'Mumpeer: ';
  if (status.startsWith(there)) return t('fileLink.mumpeerThere', { reason: statusText(status.slice(there.length)) });
  if (status.startsWith(here)) return `Mumpeer: ${statusText(status.slice(here.length))}`;
  return reasonText(shareReason(status));
}
