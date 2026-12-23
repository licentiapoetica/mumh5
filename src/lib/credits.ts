import { t } from './i18n.svelte.ts';
// Things mumh5 ships or builds on, shown in Settings > About.
// Keep in step with THIRD_PARTY_NOTICES.md, which holds the full license texts.
export interface Credit { name: string; what: string; license: string; url: string }

export const credits: Credit[] = [
  { name: 'Mumble', get what() { return t('credits.mumble'); }, license: 'BSD-3-Clause', url: 'https://github.com/mumble-voip/mumble' },
  { name: 'DeepFilterNet', get what() { return t('credits.deepfilter'); }, license: 'MIT or Apache-2.0', url: 'https://github.com/Rikorose/DeepFilterNet' },
  { name: 'Opus and libopus', get what() { return t('credits.opus'); }, license: 'BSD-3-Clause, MIT', url: 'https://opus-codec.org' },
  { name: 'Inter', get what() { return t('credits.inter'); }, license: 'SIL OFL 1.1', url: 'https://rsms.me/inter/' },
  { name: 'Chatterbox Turbo', get what() { return t('credits.chatterbox'); }, get license() { return t('credits.seePack'); }, url: 'https://github.com/resemble-ai/chatterbox' },
  { name: 'PDF.js', get what() { return t('credits.pdfjs'); }, license: 'Apache-2.0', url: 'https://github.com/mozilla/pdf.js' },
  { name: 'PostCSS', get what() { return t('credits.postcss'); }, license: 'MIT', url: 'https://github.com/postcss/postcss' },
  { name: 'highlight.js', get what() { return t('credits.highlight'); }, license: 'BSD-3-Clause', url: 'https://highlightjs.org' },
  { name: 'DOMPurify', get what() { return t('credits.dompurify'); }, license: 'MPL-2.0 or Apache-2.0', url: 'https://github.com/cure53/DOMPurify' },
  { name: 'node-forge', get what() { return t('credits.forge'); }, license: 'BSD-3-Clause', url: 'https://github.com/digitalbazaar/forge' },
  { name: 'protobufjs', get what() { return t('credits.protobuf'); }, license: 'BSD-3-Clause', url: 'https://github.com/protobufjs/protobuf.js' },
  { name: 'fflate', get what() { return t('credits.fflate'); }, license: 'MIT', url: 'https://github.com/101arrowz/fflate' },
  { name: 'gifenc', get what() { return t('credits.gifenc'); }, license: 'MIT', url: 'https://github.com/mattdesl/gifenc' },
  { name: 'unicode-emoji-json', get what() { return t('credits.emoji'); }, license: 'MIT', url: 'https://github.com/muan/unicode-emoji-json' },
  { name: 'Electron', get what() { return t('credits.electron'); }, license: 'MIT', url: 'https://www.electronjs.org' },
  { name: 'electron-updater', get what() { return t('credits.updater'); }, license: 'MIT', url: 'https://github.com/electron-userland/electron-builder' },
  { name: 'node-x11', get what() { return t('credits.x11'); }, license: 'MIT', url: 'https://github.com/sidorares/node-x11' },
  { name: 'Svelte and Vite', get what() { return t('credits.svelte'); }, license: 'MIT', url: 'https://svelte.dev' }
];
