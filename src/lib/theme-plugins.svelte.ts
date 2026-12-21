import { parseThemePlugin, THEME_PLUGIN_MAX, THEME_PLUGIN_SUFFIX, type ThemePlugin } from './theme-plugin.ts';

const KEY = 'mumh5.themePlugin.';

class ThemePlugins {
  private styles = new Map<string, HTMLStyleElement>();
  private installed = $state.raw<ThemePlugin[]>([]);

  get list(): readonly ThemePlugin[] { return this.installed; }

  variant(id: string) {
    return this.installed.flatMap(plugin => plugin.variants).find(variant => variant.id === id);
  }

  start() {
    const ids = new Set<string>();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(KEY)) ids.add(key.slice(KEY.length));
      }
    } catch { /* no storage, no plugins */ }
    for (const id of ids) this.read(id);
    window.addEventListener('storage', e => {
      if (e.key?.startsWith(KEY)) this.read(e.key.slice(KEY.length));
      if (e.key === null) for (const id of [...this.styles.keys()]) this.read(id);
    });
  }

  private read(id: string) {
    let source: string | null = null;
    try { source = localStorage.getItem(KEY + id); } catch { /* storage unavailable */ }
    const saved = source ? parseThemePlugin(source) : null;
    this.apply(id, saved?.id === id ? saved : undefined);
  }

  private apply(id: string, plugin?: ThemePlugin) {
    const style = this.styles.get(id);
    if (plugin) {
      if (style) style.textContent = plugin.css;
      else {
        const sheet = document.createElement('style');
        sheet.dataset.themePlugin = id;
        sheet.textContent = plugin.css;
        document.head.append(sheet);
        this.styles.set(id, sheet);
      }
      this.installed = this.installed.some(item => item.id === id)
        ? this.installed.map(item => item.id === id ? plugin : item)
        : [...this.installed, plugin];
    } else {
      style?.remove();
      this.styles.delete(id);
      this.installed = this.installed.filter(item => item.id !== id);
    }
  }

  async importFile(file: File): Promise<ThemePlugin | 'invalid' | 'storage'> {
    if (file.size > THEME_PLUGIN_MAX) return 'invalid';
    const source = await file.text().catch(() => '');
    const plugin = parseThemePlugin(source);
    if (!plugin) return 'invalid';
    try { localStorage.setItem(KEY + plugin.id, source); } catch { return 'storage'; }
    this.apply(plugin.id, plugin);
    return plugin;
  }

  remove(id: string): boolean {
    try { localStorage.removeItem(KEY + id); } catch { return false; }
    this.apply(id);
    return true;
  }

  exportFile(plugin: ThemePlugin, doc: Document) {
    const url = URL.createObjectURL(new Blob([plugin.source], { type: 'text/css' }));
    const link = doc.createElement('a');
    link.href = url;
    link.download = plugin.id + THEME_PLUGIN_SUFFIX;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export const themePlugins = new ThemePlugins();
