<script lang="ts">
  import Icon from './Icon.svelte';
  import type { MediaItem } from '../core/media-signal.ts';
  import { addons } from '../lib/addons.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // Copies the address of a title in a channel's media player; not there for a title without one.
  // tool: its place among the player's buttons
  let { item, size = 15, tool, onerror }: { item: MediaItem; size?: number; tool?: number; onerror: (text: string) => void } = $props();

  const address = $derived(addons.addressOf(item));
  const name = $derived(t('cm.copySourceNamed', { name: item.title }));
  // Which address was copied, for a moment: the player goes on to another title
  let copied = $state('');
  const done = $derived(!!address && copied === address);
  $effect(() => {
    if (!copied) return;
    const timer = setTimeout(() => (copied = ''), 2000);
    return () => clearTimeout(timer);
  });

  async function copy(e: MouseEvent, text: string) {
    onerror('');
    // The clipboard of the window the button is in, which may be the player's own
    const clipboard = (e.currentTarget as HTMLElement).ownerDocument.defaultView!.navigator.clipboard;
    try { await clipboard.writeText(text); copied = text; }
    catch { onerror(t('common.couldNotCopy')); }
  }
</script>

{#if address}
  <button class="icon-btn" class:done data-tool={tool} title={done ? t('common.copied') : t('cm.copySource')} aria-label={done ? t('common.copied') : name} onclick={e => copy(e, address)}><Icon name={done ? 'check' : 'copy'} {size} /></button>
{/if}

<style>
  .icon-btn { flex: none; }
  .done { color: var(--accent-hover); }
</style>
