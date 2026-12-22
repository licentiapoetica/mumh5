<script lang="ts">
  import Icon from './Icon.svelte';
  import Members from './Members.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import { t } from '../lib/i18n.svelte.ts';

  // The member list beside the chat or as a drawer over it (App.svelte decides)
  let { onnavigate, onclose }: { onnavigate: () => void; onclose: () => void } = $props();

  // User-resizable width, remembered between sessions
  const MIN_W = 240, DEFAULT_W = 300;
  const maxW = () => Math.max(MIN_W, Math.min(900, window.innerWidth - 420));
  let width = $state(Math.max(MIN_W, Number(localStorage.getItem('mumh5.panelWidth')) || DEFAULT_W));
</script>

<aside class="panel" aria-label={t('roles.members')} style:width="{width}px">
  <ResizeHandle bind:width edge="left" min={MIN_W} max={maxW} initial={DEFAULT_W} storageKey="mumh5.panelWidth" label={t('panel.resize')} />
  <header><h2>{t('roles.members')}</h2><button class="icon-btn" onclick={onclose} aria-label={t('common.close')}><Icon name="x" size={18} /></button></header>
  <Members {onnavigate} />
</aside>

<style>
  .panel { position: relative; max-width: 100%; height: 100%; flex: none; display: flex; flex-direction: column; background: var(--bg-1); border-left: 1px solid var(--line); min-height: 0; }
  header { height: var(--header-h); flex: none; display: flex; align-items: center; gap: 8px; padding: 0 10px 0 16px; border-bottom: 1px solid var(--line); color: var(--text-dim); }
  h2 { flex: 1; min-width: 0; margin: 0; font-size: 15px; font-weight: 650; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
