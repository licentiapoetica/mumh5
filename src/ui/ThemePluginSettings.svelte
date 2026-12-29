<script lang="ts">
  import Icon from './Icon.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { THEME_PLUGIN_SUFFIX, type ThemePlugin } from '../lib/theme-plugin.ts';
  import { themePlugins } from '../lib/theme-plugins.svelte.ts';
  import { studio } from '../lib/theme-studio.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  let picker = $state<HTMLInputElement>();
  let importing = $state(false);
  let status = $state('');

  async function importPlugin(file: File | undefined) {
    if (picker) picker.value = '';
    if (!file || importing) return;
    status = '';
    importing = true;
    try {
      const plugin = await themePlugins.importFile(file);
      if (plugin === 'invalid') status = t('themePlugins.invalid');
      else if (plugin === 'storage') status = t('themePlugins.storage');
      else {
        // Its schemes are in Appearance, whose list is folded otherwise
        ui.schemesOpen = true;
        status = t('themePlugins.installed', { name: plugin.name });
      }
    } finally {
      importing = false;
    }
  }

  function askRemove(plugin: ThemePlugin) {
    ui.prompt = {
      title: t('common.deleteQuestion', { name: plugin.name }), label: '', confirm: t('common.delete'), danger: true, input: 'none',
      text: t('themePlugins.removeText'),
      onsubmit: () => {
        status = '';
        if (!themePlugins.remove(plugin.id)) { status = t('themePlugins.storage'); return; }
        if (plugin.variants.some(variant => variant.id === store.settings.theme)) {
          store.settings.theme = 'dark';
          store.saveSettings();
        }
      }
    };
  }
</script>

<div class="plugins" role="group" aria-labelledby="theme-plugins-label">
  <div class="bar">
    <h3 id="theme-plugins-label">{t('themePlugins.title')}</h3>
    <button class="btn" disabled={importing || !!studio.draft} onclick={() => picker?.click()}>{t('themePlugins.import')}</button>
    <input bind:this={picker} type="file" accept="{THEME_PLUGIN_SUFFIX},.css,text/css" aria-label={t('themePlugins.file')}
      hidden onchange={e => importPlugin(e.currentTarget.files?.[0])} />
  </div>
  {#each themePlugins.list as plugin (plugin.id)}
    <div class="plugin">
      <span>{plugin.name}</span>
      <button class="icon-btn" aria-label={t('themePlugins.export', { name: plugin.name })} title={t('library.exportHint')}
        onclick={e => themePlugins.exportFile(plugin, e.currentTarget.ownerDocument)}><Icon name="download" size={15} /></button>
      <button class="icon-btn" disabled={importing || !!studio.draft} aria-label={t('themePlugins.remove', { name: plugin.name })}
        title={t('common.delete')} onclick={() => askRemove(plugin)}><Icon name="trash" size={15} /></button>
    </div>
  {/each}
  <div class="status" role="status">{status}</div>
</div>

<style>
  .plugins { margin-top: 6px; }
  .bar, .plugin { display: flex; align-items: center; gap: 8px; }
  .bar { flex-wrap: wrap; }
  h3 { margin: 0; font-size: 15px; font-weight: 650; }
  .plugin { min-height: var(--control-h); border-bottom: 1px solid var(--line); font-size: 14px; }
  .plugin span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .plugin .icon-btn { width: 28px; height: 28px; }
  .status:not(:empty) { margin-top: 6px; font-size: 13px; color: var(--text-dim); }
</style>
