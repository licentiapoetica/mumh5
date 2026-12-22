<script lang="ts">
  import { themeName, themeNote } from '../lib/theme-labels.ts';
  import BackgroundSettings from './BackgroundSettings.svelte';
  import CornerSettings from './CornerSettings.svelte';
  import SectionHead from './SectionHead.svelte';
  import ThemeLibrary from './ThemeLibrary.svelte';
  import ThemePluginSettings from './ThemePluginSettings.svelte';
  import { studio } from '../lib/theme-studio.svelte.ts';
  import { themeWindow } from '../lib/theme-window.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { themeVars } from '../lib/custom-themes.ts';
  import { store, type ThemeId, type Arrangement } from '../lib/settings.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';

  const TAB_BARS = $derived([
    { id: 'none' as const, name: t('appearance.tabsPlain') }, { id: 'tree' as const, name: t('appearance.sameAsTree') }, { id: 'chat' as const, name: t('appearance.sameAsChat') }
  ]);
  const FRAMES = $derived([
    { id: 'theme' as const, name: t('appearance.frameTheme') }, { id: 'system' as const, name: t('appearance.frameSystem') },
    { id: 'custom' as const, name: t('appearance.frameCustom') }, { id: 'transparent' as const, name: t('appearance.frameTransparent') }
  ]);
  const ARRANGEMENTS: { id: Arrangement; name: string; note: string }[] = $derived([
    { id: 'side', name: t('appearance.modern'), note: t('appearance.modernNote') },
    { id: 'classic', name: t('appearance.classic'), note: t('appearance.classicNote') },
    { id: 'stacked', name: t('appearance.stacked'), note: t('appearance.stackedNote') }
  ]);

  function arrange(id: Arrangement) {
    store.settings.arrangement = id;
    store.saveSettings();
  }

  const classicLeft = $derived(store.settings.classicSide === 'left');
  function placeList(side: 'left' | 'right') {
    store.settings.classicSide = side;
    store.saveSettings();
  }

  // The full list is long, so it stays closed until asked for; closed, it shows only the scheme in use
  const open = $derived(ui.schemesOpen);
  // A plugin just installed says "choose a scheme below", so its schemes must be there
  let known = studio.schemes.length;
  $effect(() => {
    const n = studio.schemes.length;
    if (n > known) ui.schemesOpen = true;
    known = n;
  });
  // With this many schemes the list can be narrowed by name and by dark or light
  let find = $state('');
  let shade = $state<'all' | 'dark' | 'light'>('all');
  const shown = $derived(!open ? studio.schemes.filter(th => th.id === store.settings.theme)
    : studio.schemes.filter(th => (shade === 'all' || (shade === 'light') === th.light)
      && (!find.trim() || `${themeName(th)} ${themeNote(th)}`.toLowerCase().includes(find.trim().toLowerCase()))));

  function pick(id: ThemeId) {
    store.settings.theme = id;
    store.saveSettings();
  }

  function askReset(id: string, name: string) {
    ui.prompt = {
      title: t('reset.question', { what: name }), label: '', confirm: t('common.reset'), danger: true, input: 'none',
      text: t('appearance.resetSchemeText'),
      onsubmit: () => studio.resetScheme(id)
    };
  }
</script>

<SectionHead first title={t('appearance.roleIcons')} part="appearance.roles" />
<div class="role-opts">
  <label for="role-icons">{t('appearance.nextToNames')}</label>
  <select id="role-icons" value={store.settings.roleIcons ?? 'all'}
    onchange={e => { store.settings.roleIcons = e.currentTarget.value as 'all' | 'top' | 'off'; store.saveSettings(); }}>
    <option value="all">{t('appearance.allRoles')}</option>
    <option value="top">{t('appearance.topRole')}</option>
    <option value="off">{t('common.off')}</option>
  </select>
  <label class="role-check"><input type="checkbox" checked={store.settings.roleColors !== false}
    onchange={e => { store.settings.roleColors = e.currentTarget.checked; store.saveSettings(); }} /> {t('appearance.colorNames')}</label>
</div>

<SectionHead title={t('appearance.people')} part="appearance.people" />
<div class="role-opts">
  <label for="avatars">{t('appearance.showPeople')}</label>
  <select id="avatars" value={store.settings.avatars}
    onchange={e => { store.settings.avatars = e.currentTarget.value as 'pictures' | 'spheres'; store.saveSettings(); }}>
    <option value="pictures">{t('appearance.pictures')}</option>
    <option value="spheres">{t('appearance.spheres')}</option>
  </select>
</div>
<p class="help">{t('appearance.peopleHelp')}</p>

<SectionHead title={t('appearance.layout')} part="appearance.layout" />
<div class="themes" role="radiogroup" aria-label={t('appearance.layout')}>
  {#each ARRANGEMENTS as a (a.id)}
    {@const on = (store.settings.arrangement ?? 'side') === a.id}
    <button role="radio" aria-checked={on} class:active={on} onclick={() => arrange(a.id)} aria-label={a.name}>
      <span class="mini lay {a.id}" class:flip={a.id === 'classic' && classicLeft} aria-hidden="true">
        <span class="m-rail"><span></span><span></span></span>
        {#if a.id === 'side' || (a.id === 'classic' && classicLeft)}<span class="m-side"><i></i><i class="sel"></i><i></i></span>{/if}
        {#if a.id === 'stacked'}
          <span class="m-col">
            <span class="m-side"><i></i><i class="sel"></i></span>
            <span class="m-chat"><span class="m-head"></span><i class="a"></i><i></i><span class="m-box"></span></span>
          </span>
        {:else}
          <span class="m-chat"><span class="m-head"></span><i class="a"></i><i></i><i class="short"></i><span class="m-box"></span></span>
        {/if}
        {#if a.id === 'classic' && !classicLeft}<span class="m-side"><i></i><i class="sel"></i><i></i></span>{/if}
        {#if a.id === 'side'}<span class="m-members"><i></i><i></i></span>{/if}
      </span>
      <span class="name">{a.name}</span>
      <span class="note">{a.id === 'classic' && classicLeft ? t('appearance.classicLeftNote') : a.note}</span>
    </button>
  {/each}
</div>
{#if store.settings.arrangement === 'classic'}
  <span class="pick-label" id="classic-side">{t('appearance.channelList')}</span>
  <div class="shades pick" role="group" aria-labelledby="classic-side">
    {#each ['left', 'right'] as const as k (k)}
      <button class:on={store.settings.classicSide === k} aria-pressed={store.settings.classicSide === k} onclick={() => placeList(k)}>{k === 'left' ? t('common.left') : t('common.right')}</button>
    {/each}
  </div>
{/if}
<label class="role-check"><input type="checkbox" checked={store.settings.treeLines}
  onchange={e => { store.settings.treeLines = e.currentTarget.checked; store.saveSettings(); }} /> {t('appearance.treeLines')}</label>
{#if store.settings.arrangement === 'stacked'}
  <span class="pick-label" id="tab-bar-bg">{t('appearance.tabBar')}</span>
  <p class="help">{t('appearance.tabBarHelp')}</p>
  <div class="shades pick" role="group" aria-labelledby="tab-bar-bg">
    {#each TAB_BARS as bar (bar.id)}
      <button class:on={store.settings.tabBarBackground === bar.id} aria-pressed={store.settings.tabBarBackground === bar.id}
        onclick={() => { store.settings.tabBarBackground = bar.id; store.saveSettings(); }}>{bar.name}</button>
    {/each}
  </div>
{/if}
<p class="help">{t('appearance.narrowHelp')}</p>
{#if desktop}
  <span class="pick-label" id="window-frame">{t('appearance.windowFrame')}</span>
  <div class="shades pick" role="group" aria-labelledby="window-frame">
    {#each FRAMES as f (f.id)}
      <button class:on={store.settings.windowFrame === f.id} aria-pressed={store.settings.windowFrame === f.id}
        onclick={() => { store.settings.windowFrame = f.id; store.saveSettings(); }}>{f.name}</button>
    {/each}
  </div>
  <p class="help">{t('appearance.windowFrameHelp')}</p>
{/if}

<BackgroundSettings />

<CornerSettings />

<SectionHead title={t('appearance.scheme')} part="appearance.scheme" />
<ThemeLibrary />
<ThemePluginSettings />
<div class="narrow">
  <button class="btn" aria-expanded={open} aria-controls="scheme-list" onclick={() => (ui.schemesOpen = !open)}>
    {open ? t('appearance.hideSchemes') : t('appearance.showSchemes', { n: studio.schemes.length })}
  </button>
  {#if open}
    <input type="search" placeholder={t('appearance.findScheme')} aria-label={t('appearance.findScheme')} bind:value={find} />
    <div class="shades" role="group" aria-label={t('common.show')}>
      {#each ['all', 'dark', 'light'] as const as k (k)}
        <button class:on={shade === k} aria-pressed={shade === k} onclick={() => (shade = k)}>{k === 'all' ? t('appearance.all', { n: studio.schemes.length }) : k === 'dark' ? t('theme.dark') : t('theme.light')}</button>
      {/each}
    </div>
  {/if}
</div>
<div class="themes" id="scheme-list" role="radiogroup" aria-label={t('appearance.scheme')}>
  {#each shown as th (th.id)}
    {@const edit = studio.edits[th.id]}
    {@const on = store.settings.theme === th.id}
    <div class="scheme" class:active={on}>
      <button class="pick" role="radio" aria-checked={on} onclick={() => pick(th.id)} aria-label={themeName(th)}>
        <!-- A miniature of the app in that theme -->
        <span class="mini" data-theme-preview={th.id} style={edit ? themeVars(edit.colors) : undefined} aria-hidden="true">
          <span class="m-rail"><span></span><span></span></span>
          <span class="m-side"><i></i><i class="sel"></i><i></i></span>
          <span class="m-chat">
            <span class="m-head"></span>
            <i class="a"></i><i></i><i class="short"></i>
            <span class="m-box"></span>
          </span>
        </span>
        <span class="name">{themeName(th)}</span>
        <span class="note">{themeNote(th)}{#if edit}, {t('appearance.edited')}{/if}</span>
      </button>
      <div class="tools">
        <button class="tool" disabled={!!studio.draft} aria-label={t('common.editNamed', { name: themeName(th) })} title={t('appearance.editSchemeHint')}
          onclick={e => themeWindow.openFrom(e.currentTarget, () => studio.editScheme(th.id))}>{t('common.edit')}</button>
        {#if edit}
          <button class="tool" disabled={!!studio.draft} aria-label={t('reset.button', { what: themeName(th) })} title={t('appearance.resetSchemeHint')}
            onclick={() => askReset(th.id, themeName(th))}>{t('common.reset')}</button>
        {/if}
      </div>
    </div>
  {/each}
</div>
{#if open && !shown.length}<p class="nothing">{t('appearance.noMatch')}</p>{/if}

<style>
  .role-opts { max-width: 280px; }
  .role-opts label:first-child { margin-top: 0; }
  .role-check { display: flex; align-items: center; gap: 8px; margin: 12px 0 0; font-size: 14px; font-weight: 400; color: var(--text); }
  .narrow { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .narrow input { flex: 1 1 180px; width: auto; }
  .shades { display: flex; border: 1px solid var(--line); }
  .shades button { padding: 0 14px; font-size: 14px; color: var(--text-dim); }
  .shades button.on { background: var(--accent); color: var(--accent-text); }
  .nothing { margin: 10px 0 0; font-size: 14px; color: var(--text-dim); }
  .help { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .m-col { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .m-col .m-chat { flex: 1; }
  .m-col .m-side { width: auto; height: 34%; flex: none; padding: 5px; gap: 4px; border-bottom: 1px solid var(--line); }
  .m-members { width: 18%; background: var(--bg-1); display: flex; flex-direction: column; gap: 5px; padding: 8px 4px; border-left: 1px solid var(--line); }
  .m-members i { height: 4px; background: var(--text-faint); width: 80%; }
  .lay.classic:not(.flip) .m-side { border-left: 1px solid var(--line); }
  .pick-label { display: block; margin: 16px 0 6px; font-size: 13px; font-weight: 600; color: var(--text-dim); }
  .shades.pick { display: inline-flex; }
  .shades.pick button { min-width: 72px; min-height: var(--control-h); }
  .themes { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin-top: 10px; }
  .themes > button { display: flex; flex-direction: column; gap: 2px; padding: 8px; text-align: left; border: 1px solid var(--line); background: var(--bg-0); }
  .themes > button.active, .scheme.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .scheme { display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--line); background: var(--bg-0); }
  .scheme .pick { display: flex; flex-direction: column; gap: 2px; padding: 8px 8px 2px; text-align: left; min-width: 0; }
  .tools { display: flex; align-items: center; gap: 12px; padding: 2px 8px 6px; }
  .tool { font-size: 13px; color: var(--link); }
  .tool:disabled { color: var(--text-faint); }
  .name { font-weight: 600; margin-top: 6px; }
  .note { font-size: 12px; color: var(--text-dim); }
  .mini { display: flex; height: 84px; overflow: hidden; border: 1px solid var(--line); font-family: var(--font); }
  .m-rail { width: 16%; background: var(--rail, var(--bg-0)); display: flex; flex-direction: column; align-items: center; gap: 4px; padding-top: 5px; }
  .m-rail span { width: 60%; aspect-ratio: 1; background: var(--accent); }
  .m-rail span + span { background: var(--bg-3); }
  .m-side { width: 30%; background: var(--bg-1); display: flex; flex-direction: column; gap: 5px; padding: 8px 5px; }
  .m-side i { height: 5px; background: var(--text-faint); width: 70%; }
  .m-side i.sel { background: var(--accent); width: 85%; }
  .m-chat { flex: 1; background: var(--bg-2); display: flex; flex-direction: column; gap: 5px; padding: 0 6px 6px; }
  .m-head { height: 10px; margin: 0 -6px 2px; background: var(--bg-1); border-bottom: 1px solid var(--line); }
  [data-theme-preview="win95"] .m-head { background: linear-gradient(90deg, #000080, #1084d0); }
  .m-chat i { height: 4px; background: var(--text-dim); width: 80%; }
  .m-chat i.a { background: var(--accent); width: 35%; }
  .m-chat i.short { width: 55%; }
  .m-box { margin-top: auto; height: 10px; background: var(--bg-3); border: 1px solid var(--line); }
</style>
