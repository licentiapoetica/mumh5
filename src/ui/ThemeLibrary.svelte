<script lang="ts">
  import Icon from './Icon.svelte';
  import { store } from '../lib/settings.svelte.ts';
  import { studio } from '../lib/theme-studio.svelte.ts';
  import { themeWindow } from '../lib/theme-window.svelte.ts';
  import { themeVars, type CustomTheme } from '../lib/custom-themes.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let picker = $state<HTMLInputElement>();

  const openCreator = (e: MouseEvent, start: () => void) => themeWindow.openFrom(e.currentTarget as HTMLElement, start);

  function use(theme: CustomTheme) {
    store.settings.theme = theme.id;
    store.saveSettings();
  }

  function askRemove(theme: CustomTheme) {
    ui.prompt = {
      title: t('common.deleteQuestion', { name: theme.name }), label: '', confirm: t('common.delete'), danger: true, input: 'none',
      text: t('library.removeText'),
      onsubmit: () => studio.remove(theme.id)
    };
  }

  async function imported() {
    const file = picker?.files?.[0];
    if (picker) picker.value = '';
    if (!file || await studio.importFile(file)) return;
    ui.prompt = {
      title: t('library.importFailed'), label: '', confirm: t('common.ok'), input: 'none',
      text: t('library.notATheme'),
      onsubmit: () => {}
    };
  }
</script>

<div class="bar">
  {#if studio.waiting}
    <span class="open">{t('library.unsaved', { name: studio.draft?.name ?? '' })}</span>
    <button class="btn primary" onclick={e => openCreator(e, () => studio.stepAside())}>{t('library.continue')}</button>
    <button class="btn" onclick={() => studio.dropWaiting()}>{t('common.discard')}</button>
  {:else if studio.draft}
    <span class="open">{t('library.open')}</span>
    <button class="btn primary" onclick={e => openCreator(e, () => studio.stepAside())}>{t('library.back')}</button>
  {:else}
    <button class="btn primary" onclick={e => openCreator(e, () => studio.create())}>{t('library.create')}</button>
    <button class="btn" title={t('library.importHint')} onclick={() => picker?.click()}>{t('common.import')}</button>
  {/if}
  <input bind:this={picker} type="file" accept=".json,application/json" aria-label={t('library.importLabel')} hidden onchange={imported} />
</div>

{#if studio.list.length}
  <span class="own-label" id="own-themes">{t('creator.yourThemes')}</span>
  <div class="cards" role="radiogroup" aria-labelledby="own-themes">
    {#each studio.list as theme (theme.id)}
      {@const on = store.settings.theme === theme.id}
      <div class="own" class:active={on}>
        <button class="pick" role="radio" aria-checked={on} aria-label={theme.name} onclick={() => use(theme)}>
          <span class="mini" style={themeVars(theme.colors)} aria-hidden="true">
            <span class="m-rail"><span></span><span></span></span>
            <span class="m-side"><i></i><i class="sel"></i><i></i></span>
            <span class="m-chat"><span class="m-head"></span><i class="a"></i><i></i><i class="short"></i><span class="m-box"></span></span>
          </span>
          <span class="name">{theme.name}</span>
        </button>
        <div class="tools">
          <button class="edit" disabled={!!studio.draft} aria-label={t('common.editNamed', { name: theme.name })} onclick={e => openCreator(e, () => studio.edit(theme.id))}>{t('common.edit')}</button>
          <button class="icon-btn" aria-label={t('library.export', { name: theme.name })} title={t('library.exportHint')} onclick={e => studio.exportFile(theme.id, e.currentTarget.ownerDocument)}><Icon name="download" size={15} /></button>
          <button class="icon-btn" disabled={!!studio.draft} aria-label={t('common.deleteNamed', { name: theme.name })} title={t('common.delete')} onclick={() => askRemove(theme)}><Icon name="trash" size={15} /></button>
        </div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
  .open { font-size: 13px; color: var(--text-dim); }
  .own-label { display: block; margin: 16px 0 0; font-size: 13px; font-weight: 600; color: var(--text-dim); }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin: 8px 0 6px; }
  .own { display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--line); background: var(--bg-0); }
  .own.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .pick { display: flex; flex-direction: column; gap: 2px; padding: 8px 8px 2px; text-align: left; min-width: 0; }
  .name { margin-top: 6px; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .tools { display: flex; align-items: center; gap: 2px; padding: 0 4px 4px 8px; }
  .edit { flex: 1; text-align: left; font-size: 13px; color: var(--link); }
  .edit:disabled { color: var(--text-faint); }
  .tools .icon-btn { width: 28px; height: 28px; }
  .mini { display: flex; height: 84px; overflow: hidden; border: 1px solid var(--line); }
  .m-rail { width: 16%; background: var(--rail); display: flex; flex-direction: column; align-items: center; gap: 4px; padding-top: 5px; }
  .m-rail span { width: 60%; aspect-ratio: 1; background: var(--accent); }
  .m-rail span + span { background: var(--bg-3); }
  .m-side { width: 30%; background: var(--bg-1); display: flex; flex-direction: column; gap: 5px; padding: 8px 5px; }
  .m-side i { height: 5px; background: var(--text-faint); width: 70%; }
  .m-side i.sel { background: var(--accent); width: 85%; }
  .m-chat { flex: 1; background: var(--bg-2); display: flex; flex-direction: column; gap: 5px; padding: 0 6px 6px; }
  .m-head { height: 10px; margin: 0 -6px 2px; background: var(--bg-1); border-bottom: 1px solid var(--line); }
  .m-chat i { height: 4px; background: var(--text-dim); width: 80%; }
  .m-chat i.a { background: var(--accent); width: 35%; }
  .m-chat i.short { width: 55%; }
  .m-box { margin-top: auto; height: 10px; background: var(--bg-3); border: 1px solid var(--line); }
</style>
