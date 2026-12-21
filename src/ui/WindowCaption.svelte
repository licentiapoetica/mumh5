<script lang="ts">
  import Icon from './Icon.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';

  let { maximized, popup }: { maximized: boolean; popup?: string } = $props();
  const maxLabel = $derived(maximized ? t('window.restore') : t('window.maximize'));
</script>

<div class="window-caption">
  <button type="button" class="window-minimize" aria-label={t('window.minimize')} title={t('window.minimize')}
    onclick={() => desktop?.windowFrame.control('minimize', popup)}><Icon name="window-minimize" size={16} /></button>
  <button type="button" class="window-maximize" aria-label={maxLabel} title={maxLabel}
    onclick={() => desktop?.windowFrame.control('maximize', popup)}><Icon name={maximized ? 'window-restore' : 'window-maximize'} size={16} /></button>
  <button type="button" class="window-close" aria-label={t('window.close')} title={t('window.close')}
    onclick={() => desktop?.windowFrame.control('close', popup)}><Icon name="x" size={17} /></button>
</div>

<style>
  .window-caption {
    position: relative;
    z-index: 101;
    flex: none;
    display: flex;
    justify-content: flex-end;
    padding-inline: 8px;
    min-height: 34px;
    -webkit-app-region: drag;
    user-select: none;
    background: var(--bg-1);
    color: var(--text);
  }
  button {
    -webkit-app-region: no-drag;
    display: grid;
    place-items: center;
    width: 42px;
  }
  button:hover, button:focus-visible { background: var(--bg-hover); }
  .window-close:hover, .window-close:focus-visible { background: var(--danger); color: #080d15; }
</style>
