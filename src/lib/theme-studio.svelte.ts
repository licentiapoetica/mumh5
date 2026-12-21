import { loadList, save } from './storage.ts';
import { store, THEMES } from './settings.svelte.ts';
import { isPluginTheme, type DesktopFrame } from './theme-plugin.ts';
import { themePlugins } from './theme-plugins.svelte.ts';
import { ui, type PromptRequest } from './ui.svelte.ts';
import {
  CHAT_SIZE, COLOR_KEYS, WAVE_STRENGTH, THEME_FILE_MAX, defaultIndicator, deriveColors, fixColors, hoverLabel, isCustomTheme, normalizeHex, parseThemeFile,
  sanitizeTheme, themeFile, themeFileName, uniqueThemeName, type ColorKey, type CustomTheme, type CustomThemeId, type OrbLook,
  type OrbState, type ThemeColors, type ThemeIndicator
} from './custom-themes.ts';
import { t } from './i18n.svelte.ts';
import { androidCanSave, androidSave } from './android-shell.ts';
import { connLog } from './conn-log.svelte.ts';

const KEY = 'mumh5.customThemes';
// Changes to the built-in schemes, one per scheme; the scheme keeps its name and place
const EDITS_KEY = 'mumh5.schemeEdits';
export type MainColor = 'bg-2' | 'text' | 'accent';

// getRandomValues also works on a web build served over plain http, randomUUID does not
function newId(): CustomThemeId {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `custom:${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

function stored(): CustomTheme[] {
  return loadList<{ id?: unknown }>(KEY).flatMap(raw => {
    const theme = isCustomTheme(raw?.id) ? sanitizeTheme(raw, raw.id) : null;
    return theme ? [theme] : [];
  });
}

const scheme = (id: string) => isPluginTheme(id) ? themePlugins.variant(id) : THEMES.find(theme => theme.id === id);
const editId = (id: string): CustomThemeId => `custom:scheme-${id}`;

function storedEdits(): Record<string, CustomTheme> {
  return Object.fromEntries(loadList<{ scheme?: unknown }>(EDITS_KEY).flatMap(raw => {
    const id = raw?.scheme;
    if (typeof id !== 'string') return [];
    const builtin = THEMES.find(theme => theme.id === id);
    if (!builtin && !isPluginTheme(id)) return [];
    const theme = sanitizeTheme(raw, editId(id));
    return theme ? [[id, { ...theme, name: builtin?.name ?? id }]] : [];
  }));
}

// A built-in scheme's colors, read from the stylesheet so there is one source for them
function builtInColors(id: string): ThemeColors {
  // The wrapper stops the colors on the root (a theme or an edit) from reaching the probe
  const wrap = document.createElement('div');
  wrap.hidden = true;
  for (const k of COLOR_KEYS) wrap.style.setProperty(`--${k}`, 'initial');
  const probe = document.createElement('div');
  probe.dataset.themePreview = id || 'dark';
  wrap.append(probe);
  document.body.append(wrap);
  const css = getComputedStyle(probe);
  const read = (k: ColorKey) => normalizeHex(css.getPropertyValue(`--${k}`));
  const filled = deriveColors(read('bg-2') ?? '#1a1b1f', read('text') ?? '#e6e7ea', read('accent') ?? '#7c6cff');
  const colors = Object.fromEntries(COLOR_KEYS.map(k => [k, read(k) ?? filled[k]])) as ThemeColors;
  colors['accent-hover-text'] = hoverLabel(colors['accent-text'], colors['accent-hover']);
  // The built-in schemes draw the wave in their status color
  colors.wave = read('wave') ?? colors.speaking;
  colors['server-header'] = read('server-header') ?? colors['bg-0'];
  wrap.remove();
  return colors;
}

// A scheme as it comes, in the shape of a theme. The talking name keeps the status color it had.
function original(id: string): CustomTheme {
  const colors = builtInColors(id);
  return {
    id: editId(id), name: scheme(id)?.name ?? id, colors, font: 'inter', chatSize: CHAT_SIZE.normal, waveStrength: WAVE_STRENGTH.normal,
    indicator: { ...defaultIndicator(colors.accent), name: colors.speaking }
  };
}

class ThemeStudio {
  schemes = $derived([...THEMES, ...themePlugins.list.flatMap(plugin => plugin.variants)]);
  list = $state<CustomTheme[]>(stored());
  edits = $state<Record<string, CustomTheme>>(storedEdits());
  // The built-in scheme the draft changes; null when it is one of your themes
  editing = $state<string | null>(null);
  // The theme in the creator; it shows on the whole app while the creator is open
  draft = $state<CustomTheme | null>(null);
  // window: its own. inline: over the app (phones, or a blocked pop-up). closed with a draft:
  // its window was closed with unsaved changes, which wait in Appearance
  place = $state<'closed' | 'window' | 'inline'>('closed');
  // Asked inside the creator, whichever window Settings is in
  question = $state<PromptRequest | null>(null);
  onfinish: (() => void) | null = null;
  private history = $state<{ colors: ThemeColors; indicator: ThemeIndicator }[]>([]);
  private lastEdit: string | null = null;
  private opened = '';
  private pristine = '';

  get active(): CustomTheme | null {
    const id = store.settings.theme;
    return isCustomTheme(id) ? this.list.find(t => t.id === id) ?? null : scheme(id) ? this.edits[id] ?? null : null;
  }
  get shown(): CustomTheme | null { return this.place !== 'closed' && this.draft ? this.draft : this.active; }
  /** The root's data-theme: an edited scheme keeps its own, so what it has beyond colors stays. */
  get scheme(): string {
    if (this.place !== 'closed' && this.draft) return this.editing ?? 'custom';
    return this.savedScheme;
  }
  private get savedScheme(): string {
    const id = store.settings.theme;
    if (isCustomTheme(id)) return this.active ? 'custom' : 'dark';
    return scheme(id)?.id ?? 'dark';
  }
  /** The Window frame setting, else the saved theme's. Not the draft: the frame is a new native window, so previews must not switch it. */
  get desktopFrame(): DesktopFrame {
    const chosen = store.settings.windowFrame;
    if (chosen === 'system' || chosen === 'custom' || chosen === 'transparent') return chosen;
    return themePlugins.variant(this.savedScheme)?.desktopFrame ?? 'system';
  }
  get waiting(): boolean { return !!this.draft && this.place === 'closed'; }
  // Built-in schemes color a talking name; in a custom theme that is its own choice
  get colorsTalkingName(): boolean { return !this.shown || this.shown.indicator.name !== null; }
  get canUndo(): boolean { return this.history.length > 0; }
  get dirty(): boolean { return !!this.draft && JSON.stringify($state.snapshot(this.draft)) !== this.opened; }

  private colorsOf(id: string): ThemeColors {
    const own = this.list.find(t => t.id === id) ?? this.edits[id];
    return own ? { ...$state.snapshot(own.colors) } : builtInColors(id);
  }

  private names(except?: string) { return this.list.filter(t => t.id !== except).map(t => t.name); }

  private persist() { save(KEY, $state.snapshot(this.list)); }

  private persistEdits() {
    save(EDITS_KEY, Object.entries($state.snapshot(this.edits)).map(([id, { id: _local, name: _name, ...t }]) => ({ scheme: id, ...t })));
  }

  private open(theme: CustomTheme, editing: string | null = null) {
    this.editing = editing;
    this.draft = theme;
    this.opened = JSON.stringify(theme);
    this.history = [];
    this.lastEdit = null;
    this.stepAside();
  }

  private backToSettings() {
    ui.settingsTab = 'appearance';
    ui.settingsOpen = true;
  }

  private close() {
    this.draft = null;
    this.editing = null;
    this.history = [];
    this.question = null;
    this.place = 'closed';
    this.onfinish?.();
    this.backToSettings();
  }

  /** Its window was closed by the window manager: nothing is lost, and nothing is applied. */
  windowClosed() {
    this.question = null;
    if (!this.dirty) { this.draft = null; this.editing = null; }
    this.place = 'closed';
    this.backToSettings();
  }

  /** Drops the unsaved changes left by a closed window. */
  dropWaiting() {
    this.draft = null;
    this.editing = null;
    this.history = [];
  }

  /** A new theme, starting from what is on screen. */
  create() {
    const active = this.active && $state.snapshot(this.active);
    const colors = this.colorsOf(isCustomTheme(store.settings.theme) && active ? active.id : this.scheme);
    this.open({
      id: newId(),
      name: uniqueThemeName(t('creator.myTheme'), this.names()),
      colors,
      font: active?.font ?? 'inter',
      chatSize: active?.chatSize ?? CHAT_SIZE.normal,
      waveStrength: active?.waveStrength ?? WAVE_STRENGTH.normal,
      indicator: active?.indicator ?? defaultIndicator(colors.accent)
    });
  }

  edit(id: string) {
    const theme = this.list.find(t => t.id === id);
    if (theme) this.open(structuredClone($state.snapshot(theme)));
  }

  /** A built-in scheme, changed in place: it keeps its name, and Reset brings the original back. */
  editScheme(id: string) {
    const source = scheme(id);
    if (!source) return;
    const base = original(id);
    this.pristine = JSON.stringify(sanitizeTheme(base, editId(id)));
    const saved = this.edits[id];
    this.open(saved ? { ...$state.snapshot(saved), name: source.name } : base, id);
  }

  /** The draft back to the scheme as it comes; one step to undo. */
  restore() {
    if (!this.draft || !this.editing) return;
    const o = original(this.editing);
    this.remember(null);
    this.draft.colors = o.colors;
    this.draft.indicator = o.indicator;
    this.draft.font = o.font;
    this.draft.chatSize = o.chatSize;
    this.draft.waveStrength = o.waveStrength;
  }

  /** Drops the saved changes to a built-in scheme. */
  resetScheme(id: string) {
    if (!this.edits[id]) return;
    const { [id]: _gone, ...rest } = this.edits;
    this.edits = rest;
    this.persistEdits();
  }

  // The real app is the preview, so a Settings dialog over it makes way
  stepAside() {
    ui.settingsOpen = false;
    ui.settingsTab = 'voice';
  }

  // Dragging in a color picker is one step to undo, not hundreds
  private remember(edit: string | null) {
    if (!this.draft || (edit && edit === this.lastEdit)) return;
    this.lastEdit = edit;
    this.history = [...this.history.slice(-49), { colors: $state.snapshot(this.draft.colors), indicator: $state.snapshot(this.draft.indicator) }];
  }

  /** One setting of the speaking indicator, for one state. */
  setOrb<K extends keyof OrbLook>(state: OrbState, key: K, value: OrbLook[K]) {
    if (!this.draft || this.draft.indicator[state][key] === value) return;
    this.remember(`orb:${state}:${key}`);
    this.draft.indicator[state][key] = value;
  }

  /** The color of a talking person's name; null leaves the name as it is. */
  setTalkingName(color: string | null) {
    if (!this.draft || this.draft.indicator.name === color) return;
    this.remember('orb:name');
    this.draft.indicator.name = color;
  }

  setColor(key: ColorKey, value: string) {
    if (!this.draft || this.draft.colors[key] === value) return;
    const previous = this.draft.colors[key];
    this.remember(key);
    this.draft.colors[key] = value;
    // The label on a hovered button follows when the new color would hide it
    if (key === 'accent-hover') this.draft.colors['accent-hover-text'] = hoverLabel(this.draft.colors['accent-hover-text'], value);
    // The wave and the server header keep following the color they started from until given their own
    if (key === 'speaking' && this.draft.colors.wave === previous) this.draft.colors.wave = value;
    if (key === 'speaking' && this.draft.indicator.name === previous) this.draft.indicator.name = value;
    if (key === 'bg-0' && this.draft.colors['server-header'] === previous) this.draft.colors['server-header'] = value;
  }

  /** One of the three main colors; the shades follow it. */
  setMain(key: MainColor, value: string) {
    if (!this.draft) return;
    this.remember(`main:${key}`);
    const main: ThemeColors = { ...$state.snapshot(this.draft.colors), [key]: value };
    this.draft.colors = deriveColors(main['bg-2'], main.text, main.accent);
  }

  copyColors(id: string) {
    if (!this.draft) return;
    this.remember(null);
    this.draft.colors = this.colorsOf(id);
  }

  fix() {
    if (!this.draft) return;
    this.remember(null);
    this.draft.colors = fixColors($state.snapshot(this.draft.colors));
  }

  undo() {
    const last = this.history.at(-1);
    if (!this.draft || !last) return;
    const { colors, indicator } = $state.snapshot(last);
    this.draft.colors = colors;
    this.draft.indicator = indicator;
    this.history = this.history.slice(0, -1);
    this.lastEdit = null;
  }

  save() {
    if (!this.draft || !this.draft.name.trim()) return;
    if (this.editing) { this.saveScheme(this.editing); return; }
    const theme = sanitizeTheme($state.snapshot(this.draft), this.draft.id);
    if (!theme) return;
    theme.name = uniqueThemeName(theme.name, this.names(theme.id));
    const i = this.list.findIndex(t => t.id === theme.id);
    if (i === -1) this.list = [...this.list, theme];
    else this.list[i] = theme;
    this.persist();
    store.settings.theme = theme.id;
    store.saveSettings();
    this.close();
  }

  private saveScheme(id: string) {
    const source = scheme(id);
    if (!source) return;
    const theme = sanitizeTheme($state.snapshot(this.draft), editId(id));
    if (!theme) return;
    // Saved as it came: nothing to keep
    if (JSON.stringify(theme) === this.pristine) {
      const { [id]: _gone, ...rest } = this.edits;
      this.edits = rest;
    } else {
      this.edits = { ...this.edits, [id]: { ...theme, name: source.name } };
    }
    this.persistEdits();
    store.settings.theme = source.id;
    store.saveSettings();
    this.close();
  }

  discard() {
    if (!this.dirty) { this.close(); return; }
    this.question = {
      title: t('creator.discardTitle'), label: '', confirm: t('common.discard'), danger: true, input: 'none',
      text: t('creator.discardText'),
      onsubmit: () => this.close()
    };
  }

  remove(id: string) {
    this.list = this.list.filter(t => t.id !== id);
    this.persist();
    if (store.settings.theme === id) {
      store.settings.theme = 'dark';
      store.saveSettings();
    }
  }

  /** Adds a shared theme and shows it; false when the file is not a theme. */
  async importFile(file: File): Promise<boolean> {
    if (file.size > THEME_FILE_MAX) return false;
    const theme = parseThemeFile(await file.text(), newId(), t('creator.importedName'));
    if (!theme) return false;
    theme.name = uniqueThemeName(theme.name, this.names());
    this.list = [...this.list, theme];
    this.persist();
    store.settings.theme = theme.id;
    store.saveSettings();
    return true;
  }

  /** doc: the document of the button, which may be in the Settings window. */
  exportFile(id: string, doc: Document) {
    const theme = this.list.find(t => t.id === id);
    if (!theme) return;
    const blob = new Blob([themeFile($state.snapshot(theme))], { type: 'application/json' });
    if (androidCanSave()) {
      androidSave(blob, themeFileName(theme.name), t('android.saved')).catch((e: unknown) => connLog.add(`theme export failed: ${(e as Error)?.message ?? e}`));
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = themeFileName(theme.name);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export const studio = new ThemeStudio();
