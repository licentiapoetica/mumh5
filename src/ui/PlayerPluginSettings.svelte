<script lang="ts">
  import Icon from './Icon.svelte';
  import { PLAYER_PLUGIN_LIMIT, PLAYER_PLUGIN_SUFFIX, type PlayerPlugin } from '../core/player-plugin.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // Desktop only: main keeps the files and puts them into YouTube's frame (electron/player-plugins.ts)
  let picker = $state<HTMLInputElement>();
  let list = $state<PlayerPlugin[]>([]);
  let busy = $state(false);
  let status = $state('');

  const refresh = async () => { list = await desktop!.playerPlugins.list(); };
  refresh().catch(() => {});

  async function change(work: () => Promise<string>) {
    if (busy) return;
    busy = true;
    status = '';
    try { status = await work(); await refresh(); }
    catch { status = t('playerPlugins.storage'); }
    finally { busy = false; }
  }
  function importPlugin(file: File | undefined) {
    if (picker) picker.value = '';
    if (file) void change(async () => {
      const added = file.size > PLAYER_PLUGIN_LIMIT ? null : await desktop!.playerPlugins.add(await file.text());
      return added ? t('playerPlugins.installed', { name: added.name, version: added.version }) : t('playerPlugins.invalid');
    });
  }
  function askRemove(plugin: PlayerPlugin) {
    ui.prompt = {
      title: t('common.deleteQuestion', { name: plugin.name }), label: '', confirm: t('common.delete'), danger: true, input: 'none',
      text: t('playerPlugins.removeText'),
      onsubmit: () => { void change(async () => { await desktop!.playerPlugins.remove(plugin.id); return ''; }); }
    };
  }
</script>

<div class="plugins" role="group" aria-labelledby="player-plugins-label">
  <div class="bar">
    <span id="player-plugins-label">{t('playerPlugins.title')}</span>
    <button class="btn" disabled={busy} onclick={() => picker?.click()}>{t('playerPlugins.import')}</button>
    <input bind:this={picker} type="file" accept="{PLAYER_PLUGIN_SUFFIX},.js,text/javascript" aria-label={t('playerPlugins.file')}
      hidden onchange={e => importPlugin(e.currentTarget.files?.[0])} />
  </div>
  <p class="help">{t('playerPlugins.help')}</p>
  {#if list.length}
    <label class="check"><input type="checkbox" bind:checked={store.settings.playerPlugins} onchange={() => store.saveSettings()} /> {t('playerPlugins.use')}</label>
  {/if}
  {#each list as plugin (plugin.id)}
    <div class="plugin">
      <span title={plugin.description}>{plugin.name} <small>{plugin.version}</small></span>
      <button class="icon-btn" disabled={busy} aria-label={t('playerPlugins.remove', { name: plugin.name })}
        title={t('common.delete')} onclick={() => askRemove(plugin)}><Icon name="trash" size={15} /></button>
    </div>
  {/each}
  <div class="status" role="status">{status}</div>
</div>

<style>
  .plugins { margin-top: 16px; }
  .bar, .plugin { display: flex; align-items: center; gap: 8px; }
  .bar { flex-wrap: wrap; font-size: 13px; font-weight: 600; }
  .plugin { min-height: var(--control-h); border-bottom: 1px solid var(--line); font-size: 14px; }
  .plugin span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .plugin small { color: var(--text-dim); }
  .plugin .icon-btn { width: 28px; height: 28px; }
  .status:not(:empty) { margin-top: 6px; font-size: 13px; color: var(--text-dim); }
</style>
