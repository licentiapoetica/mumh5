// The order of a toolbar's buttons and spacers, and which buttons are hidden: the toolbar with
// mute and deafen, and the buttons of the channel's media player.
// Hidden buttons keep their place, so showing one again puts it back where it was.

export type ToolId = 'info' | 'mic' | 'deafen' | 'camera' | 'screen' | 'profile' | 'settings' | 'tree' | 'you';
export type PlayerToolId = 'previous' | 'back' | 'play' | 'stop' | 'forward' | 'next' | 'shuffle' | 'repeat' | 'queue' | 'add' | 'copy';
export type ToolbarItem<T extends string = ToolId> = T | 'sep';
export interface ToolbarLayout<T extends string = ToolId> { items: ToolbarItem<T>[]; hidden: T[] }

export const TOOLS: { id: ToolId; label: string; icon: string }[] = [
  { id: 'info', label: 'Server information', icon: 'info' },
  { id: 'mic', label: 'Mute', icon: 'mic' },
  { id: 'deafen', label: 'Deafen', icon: 'headphones' },
  { id: 'camera', label: 'Camera', icon: 'camera' },
  { id: 'screen', label: 'Share screen', icon: 'screen' },
  { id: 'profile', label: 'Edit profile', icon: 'message' },
  { id: 'settings', label: 'Configure', icon: 'settings' },
  { id: 'tree', label: 'Expand or collapse all', icon: 'filter' },
  { id: 'you', label: 'Name and picture', icon: 'user' }
];

// The first spacer sets the server button apart
export const DEFAULT_TOOLBAR: ToolbarLayout = {
  items: ['sep', 'info', 'mic', 'deafen', 'camera', 'screen', 'sep', 'profile', 'sep', 'settings', 'sep', 'tree', 'you'],
  hidden: []
};

export const DEFAULT_PLAYER_TOOLBAR: ToolbarLayout<PlayerToolId> = {
  items: ['previous', 'back', 'play', 'stop', 'forward', 'next', 'shuffle', 'repeat', 'queue', 'add', 'copy'],
  hidden: []
};

/**
 * A usable layout from whatever was saved. Buttons added in a later version appear at the end.
 * defaults: the bar's default layout, which holds each of its buttons once.
 */
export function normalizeToolbar(raw: unknown): ToolbarLayout;
export function normalizeToolbar<T extends string>(raw: unknown, defaults: ToolbarLayout<T>): ToolbarLayout<T>;
export function normalizeToolbar(raw: unknown, defaults: ToolbarLayout<string> = DEFAULT_TOOLBAR): ToolbarLayout<string> {
  const saved = (raw ?? {}) as Partial<ToolbarLayout<string>>;
  const tools = defaults.items.filter(i => i !== 'sep');
  const items: string[] = [];
  for (const v of Array.isArray(saved.items) ? saved.items : defaults.items) {
    if (v === 'sep' || (tools.includes(v) && !items.includes(v))) items.push(v);
  }
  for (const id of tools) if (!items.includes(id)) items.push(id);
  const hidden = tools.filter(id => Array.isArray(saved.hidden) && saved.hidden.includes(id));
  return { items, hidden };
}

export function moveToolbarItem<T extends string>(layout: ToolbarLayout<T>, from: number, to: number): ToolbarLayout<T> {
  const items = [...layout.items];
  if (from < 0 || from >= items.length) return { items, hidden: [...layout.hidden] };
  const [item] = items.splice(from, 1);
  items.splice(Math.max(0, Math.min(items.length, to)), 0, item);
  return { items, hidden: [...layout.hidden] };
}

export function setToolHidden<T extends string>(layout: ToolbarLayout<T>, id: T, hidden: boolean): ToolbarLayout<T> {
  const rest = layout.hidden.filter(h => h !== id);
  return { items: [...layout.items], hidden: hidden ? [...rest, id] : rest };
}

/** A spacer after the item at `after`, or at the end without one. */
export function addToolbarSpacer<T extends string>(layout: ToolbarLayout<T>, after: number | null): ToolbarLayout<T> {
  const items = [...layout.items];
  items.splice(after === null ? items.length : after + 1, 0, 'sep');
  return { items, hidden: [...layout.hidden] };
}

export function removeToolbarSpacer<T extends string>(layout: ToolbarLayout<T>, index: number): ToolbarLayout<T> {
  if (layout.items[index] !== 'sep') return { items: [...layout.items], hidden: [...layout.hidden] };
  return { items: layout.items.filter((_, i) => i !== index), hidden: [...layout.hidden] };
}

/**
 * What to draw, with each item's place in the layout. A spacer at the start needs something before it.
 * usable: whether this bar can show a button now, so a spacer never leans on one that is not drawn.
 */
export function visibleToolbarItems<T extends string>(layout: ToolbarLayout<T>, hasLead: boolean, usable: (id: T) => boolean = () => true): { item: ToolbarItem<T>; index: number }[] {
  const shown = layout.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item === 'sep' || (!layout.hidden.includes(item as T) && usable(item as T)));
  if (hasLead) return shown;
  const first = shown.findIndex(s => s.item !== 'sep');
  return first < 0 ? [] : shown.slice(first);
}
