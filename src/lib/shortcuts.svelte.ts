import { DESKTOP_ALIASES, findAction, format, resolve, type ShortcutId } from '../core/shortcuts.ts';
import { session, sessions } from './session.svelte.ts';
import { store } from './settings.svelte.ts';
import { menu } from './menu.svelte.ts';
import { ui } from './ui.svelte.ts';
import { t } from './i18n.svelte.ts';
import { desktop } from './native.ts';

// What the shortcuts are now: saved overrides on the defaults
export const shortcutMap = () => resolve(store.settings.shortcuts);

// The extra keys of the desktop app for an action, as shown; none in the browser or when unbound
export const aliasesFor = (id: ShortcutId): string =>
  desktop && shortcutMap()[id] ? (DESKTOP_ALIASES[id] ?? []).map(format).join(', ') : '';

// Literal keys, so the catalog test sees them used
export const shortcutLabel = (id: ShortcutId): string => ({
  toggleMute: t('shortcuts.toggleMute'),
  toggleDeafen: t('shortcuts.toggleDeafen'),
  disconnect: t('shortcuts.disconnect'),
  focusComposer: t('shortcuts.focusComposer'),
  openSettings: t('shortcuts.openSettings'),
  showShortcuts: t('shortcuts.showShortcuts'),
  prevChatTab: t('shortcuts.prevChatTab'),
  nextChatTab: t('shortcuts.nextChatTab')
})[id];


class Shortcuts {
  // Set by the Settings tab while it waits for a key, so nothing fires meanwhile
  capturing = false;
}
export const shortcuts = new Shortcuts();

const actions: Record<ShortcutId, () => void> = {
  toggleMute: () => session.setSelfMute(!(session.self ? session.self.selfMute : sessions.mute)),
  toggleDeafen: () => session.setSelfDeaf(!(session.self ? session.self.selfDeaf : sessions.deaf)),
  disconnect: () => { if (session.status === 'connected') session.disconnect(); },
  focusComposer: () => document.querySelector<HTMLElement>('.composer .input[contenteditable="true"]')?.focus(),
  openSettings: () => { ui.settingsOpen = true; },
  showShortcuts: () => { ui.shortcutHelp = !ui.shortcutHelp; },
  prevChatTab: () => moveTab(-1),
  nextChatTab: () => moveTab(1)
};

// Follows the bar as drawn, so the order and what is open always match; no bar, no tabs to move through
function moveTab(step: number) {
  const tabs = [...document.querySelectorAll<HTMLElement>('.chat-tabs [role="tab"]')];
  if (tabs.length < 2) return;
  const i = tabs.findIndex(el => el.getAttribute('aria-selected') === 'true');
  tabs[(i + step + tabs.length) % tabs.length].click();
};

/** Starts the main window's key handler; returns a function that stops it. */
export function startShortcuts(): () => void {
  const onkeydown = (e: KeyboardEvent) => {
    if (e.repeat || e.defaultPrevented || shortcuts.capturing || menu.open || ui.prompt) return;
    const id = findAction(shortcutMap(), e, !!desktop);
    if (!id) return;
    e.preventDefault();
    actions[id]();
  };
  window.addEventListener('keydown', onkeydown);
  return () => window.removeEventListener('keydown', onkeydown);
}
