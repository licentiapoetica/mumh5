<script lang="ts">
  import { mount, unmount } from 'svelte';
  import Icon from './Icon.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import ZoomView from './ZoomView.svelte';
  import { clockTime } from '../core/media-signal.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { mediaErrorText } from '../lib/media-server.svelte.ts';
  import { playerPlugins } from '../lib/player-plugins.svelte.ts';
  import { popupContent, raiseWindow } from '../lib/popup-look.ts';
  import { watchPopup } from '../lib/popup-watch.ts';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // The media player of your channel, above the chat: the picture, when there is one, and the
  // controls right under it. Shared controls ask the media server, which decides for everyone;
  // volume, mute, Listen and the picture are only yours. The sound does not come from here, so
  // it goes on when the player or its picture is hidden.
  let { id, minHeight = $bindable(0) }: { id: number; minHeight?: number } = $props();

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
    if (listening && item?.youtube) return media.youtubeError ? t('cm.youtubeFailed') : 'YouTube';
    if (listening) return listening.route === 'relay' ? t('cm.viaRelay') : t('cm.connected');
    return '';
  });
  const own = $derived(Math.min(1, Math.max(0, Number(store.settings.channelMediaVolume) || 0)));

  const press = (type: string, fields: object = {}) => { void media.command(id, type, fields); };
  const REPEAT = { off: 'all', all: 'one', one: 'off' } as const;
  const repeatTitle = $derived(player?.repeat === 'one' ? t('cm.repeatOne') : player?.repeat === 'all' ? t('cm.repeatAll') : t('cm.repeatOff'));

  let frame = $state<HTMLElement>();
  let video = $state<HTMLVideoElement>();
  let height = $state(Number((() => { try { return localStorage.getItem('mumh5.mediaHeight'); } catch { return null; } })()) || 300);

  const maxHeight = () => Math.max(200, window.innerHeight - 380);

  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else (youtube ? ui.youtubeBox : frame)?.requestFullscreen().catch(() => {});
  }
  const pip = () => { video?.requestPictureInPicture().catch(() => {}); };

  let popup: Window | null = null;
  let popped = $state(false);
  let view: ReturnType<typeof mount> | null = null;
  let dispose: (() => void) | null = null;
  let watching: AbortController | null = null;
  const viewProps = $state<{ stream: MediaStream | null; ondblclick?: () => void }>({ stream: null });
  function popOut() {
    if (popup && !popup.closed) return raiseWindow(popup, 'mumh5-media');
    const w = window.open('', 'mumh5-media', 'popup,width=960,height=600');
    // Refused by a pop-up blocker: the floating window needs no permission
    if (!w) return pip();
    popup = w;
    popped = true;
    // An empty or failed window gives the picture back
    const failed = () => {
      if (popup !== w) return;
      popIn();
      media.error = t('cm.error.window');
    };
    try {
      const { content, dispose: done } = popupContent(w, 'mumh5-media');
      dispose = done;
      content.style.cssText += 'position:relative;display:flex;overflow:hidden;background:#000;user-select:none';
      viewProps.stream = media.picture;
      viewProps.ondblclick = () => { if (w.document.fullscreenElement) void w.document.exitFullscreen(); else content.requestFullscreen().catch(() => {}); };
      view = mount(ZoomView, { target: content, props: viewProps });
      const { signal } = watching = new AbortController();
      w.addEventListener('pagehide', () => { if (popup === w) closePopup(); }, { signal });
      watchPopup(w, content, failed, signal);
    } catch (e) {
      console.error('Media window failed', e);
      failed();
    }
  }
  function closePopup() {
    watching?.abort();
    watching = null;
    if (view) void unmount(view);
    view = null;
    dispose?.();
    dispose = null;
    popup = null;
    popped = false;
  }
  function popIn() { const w = popup; closePopup(); w?.close(); }
  $effect(() => () => popIn());

  // The picture: YouTube's own player lies over the place kept free for it, everything else is a stream
  const youtube = $derived(media.youtube?.channel === id ? media.youtube : null);
  const ask = $derived(!!youtube && !media.youtubeAllowed);
  const visible = $derived(!youtube && !!listening && !!media.picture && !media.hidden && item?.kind === 'video' && player?.status !== 'stopped');
  const hasPicture = $derived(!!listening && item?.kind === 'video' && !ask);
  // YouTube's player stays in sight unless a plugin takes that over
  const mayHide = $derived(!youtube || playerPlugins.unseen);
  const showsPicture = $derived((!!youtube && !ask && !(media.hidden && mayHide)) || (visible && !popped));
  // YouTube's player needs 200; other pictures leave more of a short window to the channel list
  const pictureMin = $derived(youtube ? 200 : 120);
  let barHeight = $state(0);
  $effect(() => { minHeight = barHeight + (showsPicture ? pictureMin : 0); });
  $effect(() => () => { minHeight = 0; });

  $effect(() => {
    const stream = media.picture, title = player?.item?.title;
    if (!popped) return;
    if (!visible) return popIn();
    viewProps.stream = stream;
    if (popup) popup.document.title = `${title} - mumh5`;
  });

  function slot(node: HTMLElement) {
    ui.youtubeSlot = node;
    return { destroy: () => { if (ui.youtubeSlot === node) ui.youtubeSlot = null; } };
  }
  function agree(always: boolean) {
    media.youtubeAgreed = true;
    if (always) { store.settings.channelYoutube = 'always'; store.saveSettings(); }
  }
</script>

{#if player}
  <section class="channel-player" aria-label={t('cm.title')} data-media-status={player.status} style:min-height="{minHeight}px">
    {#if showsPicture}
      <div class="media-stage" role="group" aria-label={t('cm.picture')} bind:this={frame} style:height="{Math.max(height, pictureMin)}px" style:min-height="{pictureMin}px">
        {#if youtube}<div class="pic" use:slot></div>
        {:else}<div class="pic"><ZoomView stream={media.picture} bind:video ondblclick={fullscreen} /></div>{/if}
        <ResizeHandle bind:width={height} edge="bottom" min={pictureMin} max={maxHeight} initial={300} storageKey="mumh5.mediaHeight" label={t('cm.resize')} />
      </div>
    {/if}
    <div class="bar" bind:offsetHeight={barHeight}>
      {#if ask}
        <div class="ask">
          <p>{t('cm.youtubeAsk')}</p>
          <button class="btn small primary" onclick={() => agree(false)}>{t('cm.youtubePlay')}</button>
          {#if store.settings.screenShareRoute !== 'relay-only'}<button class="btn small" onclick={() => agree(true)}>{t('cm.youtubeAlways')}</button>{/if}
        </div>
      {/if}
      <div class="top">
        {#if media.art(item)}<img src={media.art(item)} alt="" />{:else}<span class="noart"><Icon name={item?.kind === 'video' ? 'screen' : 'note'} size={20} /></span>{/if}
        <div class="names">
          <strong title={title}>{title}</strong>
          {#if byline}<span title={byline}>{byline}</span>{/if}
          <span class="facts">
            {#if item?.live}<span class="live">{t('cm.live')}</span>{/if}
            <span class="people" title={tn('cm.listeners', player.listeners)}><Icon name="headphones" size={12} />{player.listeners}</span>
            {#if item?.kind === 'video'}<span class="people" title={tn('cm.viewers', player.viewers)}><Icon name="eye" size={12} />{player.viewers}</span>{/if}
            {#if status}<span class="status" role="status" class:bad={(!!player.error && !active) || (!!youtube && media.youtubeError)}>{status}</span>{/if}
          </span>
        </div>
        <div class="view">
          {#if hasPicture}
            {#if popped}
              <button class="btn small" onclick={popIn}>{t('stage.bringBack')}</button>
            {:else}
              {#if visible}
                {#if document.pictureInPictureEnabled}<button class="icon-btn" title={t('media.pip')} aria-label={t('media.pip')} onclick={pip}><Icon name="copy" size={16} /></button>{/if}
                <button class="icon-btn" title={t('stage.popOut')} aria-label={t('stage.popOut')} onclick={popOut}><Icon name="popout" size={16} /></button>
              {/if}
              {#if showsPicture}<button class="icon-btn" title={t('common.fullScreen')} aria-label={t('common.fullScreen')} onclick={fullscreen}><Icon name="expand" size={16} /></button>{/if}
            {/if}
            {#if mayHide}<button class="icon-btn" title={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} aria-label={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} onclick={() => media.showPicture(media.hidden)}><Icon name={media.hidden ? 'eye-off' : 'eye'} size={16} /></button>{/if}
          {/if}
          <button class="icon-btn" title={t('cm.hidePlayer')} aria-label={t('cm.hidePlayer')} onclick={() => media.showPlayer(false)}><Icon name="x" size={16} /></button>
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
      <div class="row">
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
      </div>
      {#if media.error}<p class="error" role="alert">{media.error} <button class="link" onclick={() => (media.error = '')}>{t('common.dismiss')}</button></p>{/if}
    </div>
  </section>
{/if}

<style>
  /* The picture gives way when the window gets short, the controls do not */
  .channel-player { position: relative; flex: 0 1 auto; display: flex; flex-direction: column; border-bottom: 1px solid var(--line); background: var(--bg-1); color: var(--text); font-size: 13px; }
  .media-stage { position: relative; flex: 0 1 auto; display: flex; flex-direction: column; background: #000; }
  .media-stage:fullscreen { height: 100% !important; }
  .pic { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; }
  .bar { flex: none; padding: 8px 12px; }
  .ask { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--text-dim); }
  .ask p { flex: 1 1 260px; margin: 0; }
  .view { flex: none; display: flex; align-items: center; gap: 2px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin-top: 4px; }
  .top { display: flex; gap: 8px; }
  .top img, .noart { flex: none; width: 40px; height: 40px; object-fit: cover; background: var(--bg-0); }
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
  .buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }
  .buttons .icon-btn, .view .icon-btn, .mine .icon-btn, .skip { width: 28px; height: 28px; }
  .skip { font-size: 11px; font-weight: 600; color: var(--text-dim); font-variant-numeric: tabular-nums; }
  .skip:hover { color: var(--text); background: var(--bg-hover); }
  .icon-btn { position: relative; }
  .icon-btn:disabled { opacity: 0.4; }
  .icon-btn.on { color: var(--accent-hover); }
  sup { position: absolute; right: 2px; top: 2px; font-size: 9px; font-weight: 700; line-height: 1; }
  .mine { flex: 0 1 230px; display: flex; align-items: center; gap: 6px; }
  .mine input { flex: 1; min-width: 60px; }
  .all { margin: 0; font-size: 12px; font-weight: 400; color: var(--text-dim); }
  .n { width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
  input[type='range'] { height: 16px; min-width: 0; padding: 0; accent-color: var(--accent); }
  .error { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
  .link { color: var(--link); font-size: 12px; }
</style>
