import { t } from './i18n.svelte.ts';
// What src/core/audio-pack.ts throws, in the language in use
const patterns: [RegExp, (found: string) => string][] = [
  [/^Sound pack contains too many entries/, () => t('packError.entries')],
  [/^Sound pack contains an unsafe path\.$/, () => t('packError.unsafe')],
  [/^Duplicate sound pack entry: (.*)$/, name => t('packError.duplicate', { name })],
  [/^Sound pack expands beyond (.*)\.$/, size => t('packError.expands', { size })],
  [/^Sound packs must be at most (.*)\.$/, size => t('soundError.packSize', { size })],
  [/^(.*) is not a supported WAV file\.$/, name => t('packError.wav', { name })],
  [/^(.*) is not in this sound pack\.$/, name => t('packError.missing', { name })]
];

export function packError(message: string): string {
  const larger = /^(.*) is larger than (.*)\.$/.exec(message);
  if (larger) return `${t('soundError.larger', { name: larger[1], size: larger[2] })}.`;
  for (const [pattern, say] of patterns) {
    const found = pattern.exec(message);
    if (found) return say(found[1] ?? '');
  }
  return message;
}
