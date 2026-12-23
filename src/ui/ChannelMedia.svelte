<script lang="ts">
  import Icon from './Icon.svelte';
  import { clockTime } from '../core/media-signal.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { mediaErrorText } from '../lib/media-server.svelte.ts';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // The media player of a channel, under its row. In your own channel with all controls, in the
  // others one line that says what plays there. Shared controls ask the media server, which
  // decides for everyone; volume, mute, Listen and the picture are only yours.
  let { id, indent, here }: { id: number; indent: number; here: boolean } = $props();

  const media = $derived(session.media);
  const player = $derived(media.channels[id]);
  const item = $derived(player?.item ?? null);
  const active = $derived(player?.status === 'playing' || player?.status === 'buffering');
  const listening = $derived(media.listening?.channel === id ? media.listening : null);
  const title = $derived(player?.nowPlaying || item?.title || t('cm.nothing'));
  const byline = $derived(player?.nowPlaying ? item?.title : item?.artist);
  const may = $derived(player?.rights);

  // While the slider is held it stays where the hand is
  let held = $state<number | null>(null);
  const position = $derived(held ?? media.position(id));
  let shared = $state<number | null>(null);

  const status = $derived.by(() => {
    if (!player) return '';
    if (player.error && !active) return mediaErrorText(player.error);
    if (listening && listening.state !== 'live') return t('cm.connecting');
    if (player.status === 'buffering') return t('cm.buffering');
    if (listening && item?.youtube) return 'YouTube';
    if (listening) return listening.route === 'relay' ? t('cm.viaRelay') : t('cm.connected');
    return '';
  });
  const own = $derived(Math.min(1, Math.max(0, Number(store.settings.channelMediaVolume) || 0)));
  $effect(() => { void voice.settings.outputDevice; if (listening) media.applyDevice(); });

  const press = (type: string, fields: object = {}) => { void media.command(id, type, fields); };
  const REPEAT = { off: 'all', all: 'one', one: 'off' } as const;
  const repeatTitle = $derived(player?.repeat === 'one' ? t('cm.repeatOne') : player?.repeat === 'all' ? t('cm.repeatAll') : t('cm.repeatOff'));
</script>

{#if player}
  {#if !here}
    <div class="line" style:padding-left="{indent}px" title={title}>
      <Icon name={item?.kind === 'video' ? 'screen' : 'note'} size={13} />
      <span class="what">{active || player.status === 'paused' ? title : t('cm.title')}</span>
      {#if item?.live && active}<span class="live">{t('cm.live')}</span>{/if}
      {#if player.listeners}<span class="people" title={tn('cm.listeners', player.listeners)}><Icon name="headphones" size={12} />{player.listeners}</span>{/if}
    </div>
  {:else}
    <section class="player" style:margin-left="{indent}px" aria-label={t('cm.title')} data-media-status={player.status}>
      <div class="top">
        {#if media.art(item)}<img src={media.art(item)} alt="" />{:else}<span class="noart"><Icon name={item?.kind === 'video' ? 'screen' : 'note'} size={20} /></span>{/if}
        <div class="names">
          <strong title={title}>{title}</strong>
          {#if byline}<span title={byline}>{byline}</span>{/if}
          <span class="facts">
            {#if item?.live}<span class="live">{t('cm.live')}</span>{/if}
            <span class="people" title={tn('cm.listeners', player.listeners)}><Icon name="headphones" size={12} />{player.listeners}</span>
            {#if item?.kind === 'video'}<span class="people" title={tn('cm.viewers', player.viewers)}><Icon name="eye" size={12} />{player.viewers}</span>{/if}
            {#if status}<span class="status" role="status" class:bad={!!player.error && !active}>{status}</span>{/if}
          </span>
        </div>
      </div>

      {#if player.seekable && item?.duration}
        <div class="time">
          <span>{clockTime(position)}</span>
          <input type="range" min="0" max={item.duration} step="1" value={position} disabled={!may?.control} aria-label={t('cm.position')}
            aria-valuetext={t('stats.of', { n: clockTime(position), total: clockTime(item.duration) })}
            oninput={e => (held = Number(e.currentTarget.value))}
            onchange={e => { const at = Number(e.currentTarget.value); void media.command(id, 'seek', { position: at }).finally(() => (held = null)); }} />
          <span>{clockTime(item.duration)}</span>
        </div>
      {/if}

      <div class="buttons">
        {#if may?.control}
          <button class="icon-btn" title={t('cm.previous')} aria-label={t('cm.previous')} disabled={!player.queueLength} onclick={() => press('previous')}><Icon name="previous" size={16} /></button>
          {#if player.seekable}<button class="skip" title={t('cm.back10')} aria-label={t('cm.back10')} onclick={() => press('seek', { position: Math.max(0, position - 10) })}>-10</button>{/if}
          {#if active}
            <button class="icon-btn" title={t('media.pause')} aria-label={t('media.pause')} onclick={() => press('pause')}><Icon name="pause" size={16} /></button>
          {:else}
            <button class="icon-btn" title={t('common.play')} aria-label={t('common.play')} disabled={!player.queueLength} onclick={() => press('play')}><Icon name="play" size={16} /></button>
          {/if}
          <button class="icon-btn" title={t('cm.stop')} aria-label={t('cm.stop')} disabled={player.status === 'stopped'} onclick={() => press('stop')}><Icon name="stop" size={16} /></button>
          {#if player.seekable}<button class="skip" title={t('cm.forward10')} aria-label={t('cm.forward10')} onclick={() => press('seek', { position: position + 10 })}>+10</button>{/if}
          <button class="icon-btn" title={t('cm.next')} aria-label={t('cm.next')} disabled={!player.queueLength} onclick={() => press('next')}><Icon name="next" size={16} /></button>
          <button class="icon-btn" class:on={player.shuffle} title={t('cm.shuffle')} aria-label={t('cm.shuffle')} aria-pressed={player.shuffle} onclick={() => press('shuffle', { on: !player.shuffle })}><Icon name="shuffle" size={15} /></button>
          <button class="icon-btn" class:on={player.repeat !== 'off'} title={repeatTitle} aria-label={repeatTitle} onclick={() => press('repeat', { mode: REPEAT[player.repeat] })}><Icon name="repeat" size={15} />{#if player.repeat === 'one'}<sup>1</sup>{/if}</button>
        {/if}
        <button class="icon-btn" title={t('cm.queueCount', { n: player.queueLength })} aria-label={t('cm.queue')} onclick={() => (ui.mediaDialog = id)}><Icon name="list" size={16} /></button>
      </div>

      <div class="mine">
        {#if listening}
          <button class="btn small" onclick={() => media.leave()}>{t('cm.leave')}</button>
          {#if item?.kind === 'video' && !item.youtube}
            <button class="icon-btn" title={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} aria-label={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} onclick={() => media.showPicture(media.hidden)}><Icon name={media.hidden ? 'eye-off' : 'eye'} size={16} /></button>
          {/if}
          <button class="icon-btn" title={media.muted ? t('userBar.unmute') : t('userBar.mute')} aria-label={media.muted ? t('cm.unmute') : t('cm.mute')} aria-pressed={media.muted} onclick={() => media.toggleMute()}><Icon name={media.muted || !own ? 'volume-off' : 'volume'} size={16} /></button>
          <input type="range" min="0" max="1" step="0.01" value={own} aria-label={t('cm.ownVolume')} title={t('cm.ownVolume')}
            oninput={e => media.setVolume(Number(e.currentTarget.value))} onchange={() => store.saveSettings()} />
        {:else}
          <button class="btn small primary" title={t('cm.listenHint')} onclick={() => media.listen(id)}>{item?.kind === 'video' ? t('cm.watch') : t('cm.listen')}</button>
        {/if}
      </div>
      {#if may?.control}
        <label class="mine all" title={t('cm.sharedVolumeHint')}>
          <span>{t('cm.sharedVolume')}</span>
          <input type="range" min="0" max={player.maxVolume} step="1" value={shared ?? player.volume}
            oninput={e => (shared = Number(e.currentTarget.value))}
            onchange={e => { void media.command(id, 'volume', { value: Number(e.currentTarget.value) }).finally(() => (shared = null)); }} />
          <span class="n">{shared ?? player.volume}%</span>
        </label>
      {/if}
      {#if media.error}<p class="error" role="alert">{media.error} <button class="link" onclick={() => (media.error = '')}>{t('common.dismiss')}</button></p>{/if}
    </section>
  {/if}
{/if}

<style>
  .line { display: flex; align-items: center; gap: 5px; min-height: 22px; padding-right: 8px; font-size: 12px; color: var(--text-faint); }
  .what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .player { margin: 2px 8px 6px 0; padding: 8px; max-width: 460px; border: 1px solid var(--line); background: var(--bg-1); color: var(--text); font-size: 13px; }
  .top { display: flex; gap: 8px; }
  .top img, .noart { flex: none; width: 48px; height: 48px; object-fit: cover; background: var(--bg-0); }
  .noart { display: grid; place-items: center; color: var(--text-faint); }
  .names { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
  .names > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .names > span { color: var(--text-dim); font-size: 12px; }
  .names .facts { display: flex; align-items: center; gap: 8px; }
  .people { flex: none; display: inline-flex; align-items: center; gap: 3px; font-size: 12px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
  .status { overflow: hidden; text-overflow: ellipsis; }
  .status.bad { color: var(--danger); }
  .live { flex: none; padding: 0 4px; font-size: 10px; font-weight: 700; line-height: 14px; color: #fff; background: var(--danger); }
  .time { display: flex; align-items: center; gap: 6px; margin-top: 6px; font-size: 11px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
  .time input { flex: 1; }
  .buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin-top: 4px; }
  .buttons .icon-btn, .skip { width: 28px; height: 28px; }
  .skip { font-size: 11px; font-weight: 600; color: var(--text-dim); font-variant-numeric: tabular-nums; }
  .skip:hover { color: var(--text); background: var(--bg-hover); }
  .icon-btn { position: relative; }
  .icon-btn:disabled { opacity: 0.4; }
  .icon-btn.on { color: var(--accent-hover); }
  sup { position: absolute; right: 2px; top: 2px; font-size: 9px; font-weight: 700; line-height: 1; }
  .mine { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
  .mine input { flex: 1; min-width: 40px; }
  .all { margin-bottom: 0; font-size: 12px; font-weight: 400; color: var(--text-dim); }
  .n { width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
  input[type='range'] { height: 16px; min-width: 0; padding: 0; accent-color: var(--accent); }
  .error { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
  .link { color: var(--link); font-size: 12px; }
</style>
