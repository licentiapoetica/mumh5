import { t } from './i18n.svelte.ts';
// Why a share could not be watched. The reason crosses to the other client as English text
// (src/core/share-signal.ts), so it is translated where it is shown. Others pass through.
const reasons: Record<string, () => string> = {
  'Mumpeer is unavailable for this user.': () => t('share.reason.mumpeerUnavailable'),
  'The sharer disabled screen sharing.': () => t('share.reason.disabled'),
  'Both users need to allow the same mumpeer relay.': () => t('share.reason.sameRelay'),
  'Could not connect to the viewer.': () => t('share.reason.noViewer'),
  'The other client offered a relay in direct-only mode.': () => t('share.reason.otherRelay'),
  'The viewer could not use mumpeer.': () => t('share.reason.viewerNoMumpeer'),
  'The viewer offered a relay in direct-only mode.': () => t('share.reason.viewerRelay'),
  'Could not accept the viewer’s answer.': () => t('share.reason.noAnswer'),
  'The stream has no room for more viewers.': () => t('share.reason.full'),
  'The sharer does not support mumpeer for this share.': () => t('share.reason.sharerNoMumpeer')
};

export const shareReason = (reason: string): string => reasons[reason]?.() ?? reason;
