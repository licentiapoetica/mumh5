<script lang="ts">
  import Icon from './Icon.svelte';
  import { mediaAdder } from '../lib/actions.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';

  // One line under a channel's row that says what its media player plays. In your own channel it
  // also shows and hides the player above the chat (ChannelPlayer.svelte).
  let { id, indent, here }: { id: number; indent: number; here: boolean } = $props();

  const player = $derived(session.media.channels[id]);
  const item = $derived(player?.item ?? null);
  const active = $derived(player?.status === 'playing' || player?.status === 'buffering');
  const title = $derived(item?.title || t('cm.nothing'));
  const adder = $derived(item?.by ? mediaAdder(item.by).text : '');
  const hidden = $derived(store.settings.mediaPlayerHidden);
</script>

{#snippet line()}
  <Icon name={item?.kind === 'video' ? 'screen' : 'note'} size={13} />
  <span class="what">{active || player.status === 'paused' ? title : t('cm.title')}</span>
  {#if item?.live && active}<span class="live">{t('cm.live')}</span>{/if}
  {#if player.listeners}<span class="people" title={tn('cm.listeners', player.listeners)}><Icon name="headphones" size={12} />{player.listeners}</span>{/if}
{/snippet}

{#if player && here}
  <button class="line" style:padding-left="{indent}px" title={[hidden ? t('cm.showPlayer') : t('cm.hidePlayer'), adder].filter(Boolean).join(' · ')} aria-expanded={!hidden} onclick={() => session.media.showPlayer(hidden)}>{@render line()}</button>
{:else if player}
  <div class="line" style:padding-left="{indent}px" title={[title, adder].filter(Boolean).join(' · ')}>{@render line()}</div>
{/if}

<style>
  .line { display: flex; align-items: center; gap: 5px; width: 100%; min-height: 22px; padding-right: 8px; font-size: 12px; text-align: left; color: var(--text-faint); }
  /* The same tint and timing as the channels and people around it (ChannelNode.svelte) */
  button.line { color: var(--text-dim); transition: background 260ms var(--ease), color 260ms var(--ease); }
  button.line:hover { color: var(--text); background: color-mix(in srgb, var(--accent) 9%, transparent); transition-duration: 70ms; }
  /* A long title would squeeze the icon */
  .line > :global(svg) { flex: none; }
  .what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .people { flex: none; display: inline-flex; align-items: center; gap: 3px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
  .live { flex: none; padding: 0 4px; font-size: 10px; font-weight: 700; line-height: 14px; color: #fff; background: var(--danger); }
</style>
