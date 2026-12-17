import { findAction, resolve, type ShortcutId } from '../core/shortcuts.ts';
import { session, sessions } from './session.svelte.ts';
import { store } from './settings.svelte.ts';
import { menu } from './menu.svelte.ts';
import { ui } from './ui.svelte.ts';
import { t } from './i18n.svelte.ts';

// What the shortcuts are now: saved overrides on the defaults
export const shortcutMap = () => resolve(store.settings.shortcuts);

// Literal keys, so the catalog test sees them used
export const shortcutLabel = (id: ShortcutId): string => ({
  toggleMute: t('shortcuts.toggleMute'),
  toggleDeafen: t('shortcuts.toggleDeafen'),
  disconnect: t('shortcuts.disconnect'),
  focusComposer: t('shortcuts.focusComposer'),
  openSettings: t('shortcuts.openSettings'),
  showShortcuts: t('shortcuts.showShortcuts')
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
  showShortcuts: () => { ui.shortcutHelp = !ui.shortcutHelp; }
};

/** Starts the main window's key handler; returns a function that stops it. */
export function startShortcuts(): () => void {
  const onkeydown = (e: KeyboardEvent) => {
    if (e.repeat || e.defaultPrevented || shortcuts.capturing || menu.open || ui.prompt) return;
    const id = findAction(shortcutMap(), e);
    if (!id) return;
    e.preventDefault();
    actions[id]();
  };
  window.addEventListener('keydown', onkeydown);
  return () => window.removeEventListener('keydown', onkeydown);
}
