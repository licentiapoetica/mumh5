// The connection status tooltip (src/core/link-quality.ts) in the language in use
import { describeLink, type LinkReading } from '../core/link-quality.ts';
import { t } from './i18n.svelte.ts';

export const linkLabel = (r: LinkReading | undefined): string => describeLink(r, {
  stalled: s => t('link.stalled', { n: s }),
  measuring: () => t('link.measuring'),
  summary: (slow, ms, jitter) => (slow
    ? t('link.slow', { ms, jitter })
    : t('link.stable', { ms, jitter }))
});
