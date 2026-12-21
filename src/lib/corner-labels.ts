// Texts of the rounded-corner groups and presets (src/lib/corners.ts) in the language in use.
import type { CornerPart, CORNER_PRESETS } from './corners.ts';
import { t } from './i18n.svelte.ts';

const parts: Record<CornerPart, [() => string, () => string]> = {
  icons: [() => t('corners.icons'), () => t('corners.iconsNote')],
  buttons: [() => t('corners.buttons'), () => t('corners.buttonsNote')],
  fields: [() => t('corners.fields'), () => t('corners.fieldsNote')],
  rows: [() => t('corners.rows'), () => t('corners.rowsNote')],
  messages: [() => t('corners.messages'), () => t('corners.messagesNote')],
  media: [() => t('corners.media'), () => t('corners.mediaNote')],
  badges: [() => t('corners.badges'), () => t('corners.badgesNote')],
  avatars: [() => t('corners.avatars'), () => t('corners.avatarsNote')],
  servers: [() => t('corners.servers'), () => t('corners.serversNote')],
  tiles: [() => t('corners.tiles'), () => t('corners.tilesNote')],
  tabs: [() => t('corners.tabs'), () => t('corners.tabsNote')],
  popups: [() => t('corners.popups'), () => t('corners.popupsNote')],
  dialogs: [() => t('corners.dialogs'), () => t('corners.dialogsNote')],
  scrollbars: [() => t('corners.scrollbars'), () => t('corners.scrollbarsNote')],
  window: [() => t('corners.window'), () => t('corners.windowNote')]
};

const presets: Record<(typeof CORNER_PRESETS)[number]['name'], () => string> = {
  Square: () => t('corners.square'),
  Slight: () => t('corners.slight'),
  Medium: () => t('corners.medium'),
  Large: () => t('corners.large'),
  Round: () => t('corners.round')
};

export const cornerName = (id: CornerPart): string => parts[id][0]();
export const cornerNote = (id: CornerPart): string => parts[id][1]();
export const cornerPresetName = (name: keyof typeof presets): string => presets[name]();
