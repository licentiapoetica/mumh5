<script lang="ts">
  import BackgroundEditor from './BackgroundEditor.svelte';
  import SectionHead from './SectionHead.svelte';
  import { store } from '../lib/settings.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  const treeModes: { id: 'none' | 'same' | 'own'; name: string }[] = $derived([
    { id: 'none', name: t('common.none') }, { id: 'same', name: t('appearance.sameAsChat') }, { id: 'own', name: t('background.own') }
  ]);
</script>

<SectionHead title={t('background.title')} part="appearance.background" />
<p class="help">{t('background.help')}</p>
<BackgroundEditor area="main" />

<SectionHead title={t('background.treeTitle')} part="appearance.tree" />
<div class="designs" role="group" aria-label={t('background.treeTitle')}>
  {#each treeModes as mode (mode.id)}
    <button class="btn" class:primary={store.settings.treeBackground === mode.id} aria-pressed={store.settings.treeBackground === mode.id}
      onclick={() => { store.settings.treeBackground = mode.id; store.saveSettings(); }}>{mode.name}</button>
  {/each}
</div>
{#if store.settings.treeBackground === 'own'}
  <BackgroundEditor area="tree" name={t('appearance.channelList')} />
{/if}

<style>
  .help { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .designs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; align-items: center; }
</style>
