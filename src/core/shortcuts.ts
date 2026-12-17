// Keyboard shortcuts: bindings are "Ctrl+Shift+KeyM" (modifiers in a fixed order, then KeyboardEvent.code).

export const SHORTCUT_IDS = ['toggleMute', 'toggleDeafen', 'disconnect', 'focusComposer', 'openSettings', 'showShortcuts', 'prevChatTab', 'nextChatTab'] as const;
export type ShortcutId = typeof SHORTCUT_IDS[number];

// Avoid what browsers keep for themselves (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+R, F5, Ctrl+Tab)
export const DEFAULT_SHORTCUTS: Record<ShortcutId, string> = {
  toggleMute: 'Ctrl+Shift+KeyM',
  toggleDeafen: 'Ctrl+Shift+KeyD',
  disconnect: 'Ctrl+Shift+KeyL',
  focusComposer: 'Ctrl+KeyK',
  openSettings: 'Ctrl+Comma',
  showShortcuts: 'F1',
  prevChatTab: 'Ctrl+Alt+PageUp',
  nextChatTab: 'Ctrl+Alt+PageDown'
};

// The desktop app has no browser around it, so tabs get the keys people expect from one
export const DESKTOP_DEFAULTS: Partial<Record<ShortcutId, string>> = {
  prevChatTab: 'Ctrl+Shift+Tab',
  nextChatTab: 'Ctrl+Tab'
};

export const defaultsFor = (desktop: boolean): Record<ShortcutId, string> =>
  desktop ? { ...DEFAULT_SHORTCUTS, ...DESKTOP_DEFAULTS } : DEFAULT_SHORTCUTS;

type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

/** The binding for a key press, or null for a bare modifier. */
export function bindingFrom(e: KeyLike): string | null {
  if (!e.code || MODIFIER_CODES.test(e.code)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(e.code);
  return parts.join('+');
}

export const matches = (binding: string, e: KeyLike): boolean => !!binding && bindingFrom(e) === binding;

/** A binding is usable when it has a modifier or is a function key; a bare letter would fire while typing. */
export function usable(binding: string): boolean {
  const parts = binding.split('+');
  const code = parts[parts.length - 1];
  return parts.length > 1 || /^F\d{1,2}$/.test(code);
}

const keyLabel = (code: string) => code
  .replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
  .replace('Backquote', '`').replace('Comma', ',').replace('Period', '.').replace('Slash', '/')
  .replace(/([a-z])([A-Z])/g, '$1 $2');

/** Readable form: "Ctrl+Shift+M". */
export function format(binding: string): string {
  if (!binding) return '';
  return binding.split('+').map((p, i, all) => (i === all.length - 1 ? keyLabel(p) : p)).join('+');
}

/** Actions that share a binding, each group listed once. */
export function conflicts(map: Record<string, string>): ShortcutId[][] {
  const by = new Map<string, ShortcutId[]>();
  for (const id of SHORTCUT_IDS) {
    const b = map[id];
    if (b) by.set(b, [...(by.get(b) ?? []), id]);
  }
  return [...by.values()].filter(g => g.length > 1);
}

/** Saved overrides on top of the defaults; an empty string means unbound. */
export function resolve(saved: Partial<Record<ShortcutId, string>> | undefined, desktop = false): Record<ShortcutId, string> {
  return { ...defaultsFor(desktop), ...(saved ?? {}) };
}

export function findAction(map: Record<ShortcutId, string>, e: KeyLike): ShortcutId | null {
  const b = bindingFrom(e);
  if (!b) return null;
  return SHORTCUT_IDS.find(id => map[id] === b) ?? null;
}
