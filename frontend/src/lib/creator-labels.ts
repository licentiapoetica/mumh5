// Texts of the theme creator's colors, fonts and shapes (src/lib/custom-themes.ts) in the
// language in use. The Record types make svelte-check fail when one has no text.
import type { COLOR_GROUPS, ColorKey, OrbShape, ThemeFont } from './custom-themes.ts';
import { t } from './i18n.svelte.ts';

const groups: Record<(typeof COLOR_GROUPS)[number]['name'], () => string> = {
  Surfaces: () => t('creator.group.surfaces'),
  Text: () => t('creator.group.text'),
  Accent: () => t('creator.group.accent'),
  Status: () => t('creator.group.status')
};

const colors: Record<ColorKey, [() => string, () => string]> = {
  'bg-2': [() => t('sound.group.chat'), () => t('color.bg2')],
  'bg-1': [() => t('color.panels'), () => t('color.panelsNote')],
  'bg-0': [() => t('corners.fields'), () => t('color.fieldsNote')],
  rail: [() => t('color.rail'), () => t('color.railNote')],
  'bg-3': [() => t('corners.buttons'), () => t('color.buttonsNote')],
  'bg-hover': [() => t('color.hover'), () => t('color.hoverNote')],
  'bg-active': [() => t('color.selected'), () => t('color.selectedNote')],
  line: [() => t('color.lines'), () => t('color.linesNote')],
  text: [() => t('creator.group.text'), () => t('color.textNote')],
  'text-dim': [() => t('color.secondary'), () => t('color.secondaryNote')],
  'text-faint': [() => t('color.faint'), () => t('color.faintNote')],
  link: [() => t('color.links'), () => t('color.linksNote')],
  accent: [() => t('creator.group.accent'), () => t('color.accentNote')],
  'accent-hover': [() => t('color.accentHover'), () => t('color.accentHoverNote')],
  'accent-text': [() => t('color.onAccent'), () => t('color.onAccentNote')],
  'accent-hover-text': [() => t('color.onAccentHover'), () => t('color.onAccentHoverNote')],
  speaking: [() => t('color.speaking'), () => t('color.speakingNote')],
  wave: [() => t('color.wave'), () => t('color.waveNote')],
  'server-header': [() => t('color.waveBg'), () => t('color.waveBgNote')],
  danger: [() => t('color.danger'), () => t('color.dangerNote')],
  warn: [() => t('color.warning'), () => t('color.warningNote')]
};

const fonts: Record<ThemeFont, () => string> = {
  inter: () => 'Inter',
  system: () => t('font.system'),
  serif: () => t('font.serif'),
  mono: () => t('font.mono')
};

const shapes: Record<OrbShape, () => string> = {
  sphere: () => t('shape.sphere'),
  dot: () => t('shape.dot'),
  ring: () => t('shape.ring'),
  square: () => t('corners.square'),
  none: () => t('shape.hidden')
};

export const colorGroupName = (name: keyof typeof groups): string => groups[name]();
export const colorName = (key: ColorKey): string => colors[key][0]();
export const colorNote = (key: ColorKey): string => colors[key][1]();
export const fontName = (id: ThemeFont): string => fonts[id]();
export const shapeName = (id: OrbShape): string => shapes[id]();
