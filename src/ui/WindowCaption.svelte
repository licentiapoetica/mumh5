<script lang="ts">
  import Icon from './Icon.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';

  let { maximized, popup }: { maximized: boolean; popup?: string } = $props();
  const maxLabel = $derived(maximized ? t('window.restore') : t('window.maximize'));

  // Dialogs and the docked theme creator of the main window are fixed to the viewport; they start
  // below the caption, so their own close buttons are not under ours. Only a caption along the top
  // counts: one a theme moves to the bottom or a side would leave them no room.
  // Popups place their content below the caption themselves (.popup-content).
  function offset(node: HTMLElement) {
    if (popup) return;
    const root = node.ownerDocument.documentElement, view = node.ownerDocument.defaultView!;
    const set = () => {
      const bottom = Math.round(node.getBoundingClientRect().bottom);
      root.style.setProperty('--caption-h', `${bottom > 0 && bottom < view.innerHeight / 2 ? bottom : 0}px`);
    };
    const resize = new ResizeObserver(set);
    resize.observe(node);
    view.addEventListener('resize', set);
    set();
    return () => {
      resize.disconnect();
      view.removeEventListener('resize', set);
      root.style.removeProperty('--caption-h');
    };
  }
</script>

<div class="window-caption" {@attach offset}>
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
