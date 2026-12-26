<script lang="ts">
  import Icon from './Icon.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import ZoomView from './ZoomView.svelte';
  import { RADIO } from '../core/addon.ts';
  import { clockTime } from '../core/clock-time.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { mediaErrorText } from '../lib/media-server.svelte.ts';
  import { addons } from '../lib/addons.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { playerWindow } from '../lib/player-window.svelte.ts';
  import { session, sessions, type Session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { spare } from '../lib/spare.ts';

  // The media player of your channel, above the chat: the picture, when there is one, and the
  // controls right under it. Shared controls ask the media server, which decides for everyone;
  // volume, mute, Listen and the picture are only yours. The sound does not come from here, so
  // it goes on when the player or its picture is hidden.
  // windowed: it fills the separate player window, where source is the server it belongs to
  let { id, minHeight = $bindable(0), source = session, windowed = false, onlists = () => (ui.mediaDialog = id) }:
    { id: number; minHeight?: number; source?: Session; windowed?: boolean; onlists?: () => void } = $props();

  const media = $derived(source.media);
  // Only a line stays above the chat meanwhile
  const popped = $derived(!windowed && !!playerWindow.source && playerWindow.source === sessions.active);
  const player = $derived(media.channels[id]);
  const item = $derived(player?.item ?? null);
  const active = $derived(player?.status === 'playing' || player?.status === 'buffering');
  const listening = $derived(media.listening?.channel === id ? media.listening : null);
  const title = $derived(item?.title || t('cm.nothing'));
  const byline = $derived(item?.artist);
  const may = $derived(player?.rights);

  // While the slider is held it stays where the hand is
  let held = $state<number | null>(null);
  const position = $derived(held ?? media.position(id));
  let shared = $state<number | null>(null);
  const part = (n: number, of: number) => of > 0 ? Math.min(1, Math.max(0, n / of)) : 0;

  const status = $derived.by(() => {
    if (!player) return '';
    if (player.error && !active) return mediaErrorText(player.error);
    if (listening && listening.state !== 'live') return t('cm.connecting');
    if (player.status === 'buffering') return t('cm.buffering');
    if (missing) return '';
    if (listening && item?.addon) {
      const name = addon?.name ?? item.addon.name;
      if (!media.addonFailed || ask) return name;
      // The browser refuses these on a page with HTTPS
      return radio && location.protocol === 'https:' && item.addon.key.startsWith('http:') ? t('radio.insecure') : radio ? t('radio.failed') : t('cm.addonFailed', { name });
    }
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

  // As tall as the picture can get until the chat is at its minimum. Under a stream with a
  // chat of a chosen height, the stream's picture gives the room instead.
  const room = () => {
    const chat = section?.parentElement;
    if (!chat || !frame) return Infinity;
    const giving = chat.querySelector<HTMLElement>(chat.classList.contains('log-fixed') ? ':scope > .stage' : ':scope > .logbox');
    return Math.max(pictureMin, frame.offsetHeight + (giving ? spare(giving) : 0));
  };

  let section = $state<HTMLElement>();
  // The handle sits on the edge to the chat: under the controls, and under the tabs when only
  // they are between. Measured, since an empty stream area takes no room.
  let tabsUnder = $state(0);
  $effect(() => {
    const own = section, chat = own?.parentElement;
    if (windowed || !own || !chat) return;
    const place = () => {
      const tabs = chat.querySelector<HTMLElement>(':scope > .tabs-wrap'), log = chat.querySelector<HTMLElement>(':scope > .logbox');
      const touches = !!tabs && !!log && Math.abs(tabs.getBoundingClientRect().top - own.getBoundingClientRect().bottom) < 1;
      tabsUnder = touches ? tabs.offsetHeight : 0;
    };
    const sized = new ResizeObserver(place);
    const watch = () => { sized.disconnect(); for (const el of chat.children) sized.observe(el); place(); };
    const children = new MutationObserver(watch);
    children.observe(chat, { childList: true });
    watch();
    return () => { sized.disconnect(); children.disconnect(); };
  });

  function fullscreen() {
    const doc = section?.ownerDocument ?? document;
    if (doc.fullscreenElement) void doc.exitFullscreen();
    else (addon ? ui.addonBox : frame)?.requestFullscreen().catch(() => {});
  }
  const pip = () => { video?.requestPictureInPicture().catch(() => {}); };

  // Phones have no windows
  const canPop = $derived(!windowed && (!!desktop || ui.appWidth >= 760));
  function popOut() {
    // The window closes when the player is hidden, which it can be while it asks about an add-on
    if (store.settings.mediaPlayerHidden) media.showPlayer(true);
    if (playerWindow.open(sessions.active)) return;
    // Refused by a pop-up blocker: the floating window needs no permission
    if (visible && document.pictureInPictureEnabled) pip();
    else media.error = t('cm.error.window');
  }

  // The picture: an add-on's player lies over the place kept free for it, everything else is a stream
  const addon = $derived(media.addon?.channel === id ? addons.get(media.addon.item.addon!.id) : undefined);
  const radio = $derived(item?.addon?.id === RADIO);
  const missing = $derived(!!item?.addon && !addons.get(item.addon.id));
  const ask = $derived(!!addon && !media.addonAllowed);
  const visible = $derived(!item?.addon && !!listening && !!media.picture && !media.hidden && item?.kind === 'video' && player?.status !== 'stopped');
  const hasPicture = $derived(!!listening && item?.kind === 'video' && !ask && !missing);
  // An add-on can ask to stay in sight
  const mayHide = $derived(!addon?.visible);
  const showsPicture = $derived(!popped && ((!!addon && !radio && !ask && !(media.hidden && mayHide)) || visible));
  // Players of add-ons get 200; other pictures leave more of a short window to the channel list
  const pictureMin = $derived(addon ? 200 : 120);
  let barHeight = $state(0);
  $effect(() => { minHeight = barHeight + 1 + (showsPicture ? pictureMin : 0); });
  $effect(() => () => { minHeight = 0; });

  function slot(node: HTMLElement) {
    ui.addonSlot = node;
    return { destroy: () => { if (ui.addonSlot === node) ui.addonSlot = null; } };
  }
</script>

{#if player && popped}
  <section class="channel-player" aria-label={t('cm.title')} data-media-status={player.status}>
    <div class="bar away" bind:offsetHeight={barHeight}>
      <span>{t('cm.inWindow')}</span>
      <button class="btn small" onclick={() => playerWindow.close()}>{t('stage.bringBack')}</button>
    </div>
  </section>
{:else if player}
  <section class="channel-player" class:windowed aria-label={t('cm.title')} data-media-status={player.status} style:min-height={windowed ? undefined : `${minHeight}px`} bind:this={section}>
    {#if showsPicture}
      <div class="media-stage" class:over-tabs={tabsUnder > 0} role="group" aria-label={t('cm.picture')} bind:this={frame} style:height={windowed ? undefined : `${Math.max(height, pictureMin)}px`} style:min-height={windowed ? undefined : `${pictureMin}px`} style:--to-chat="{barHeight + 1 + tabsUnder}px">
        {#if addon}<div class="pic" use:slot>{#if windowed && !playerWindow.awake}<button class="btn primary wake">{t('cm.playHere')}</button>{/if}</div>
        {:else}<div class="pic"><ZoomView stream={media.picture} bind:video ondblclick={fullscreen} /></div>{/if}
        {#if !windowed}<ResizeHandle bind:width={height} edge="bottom" min={pictureMin} max={() => window.innerHeight} {room} initial={300} storageKey="mumh5.mediaHeight" label={t('cm.resize')} />{/if}
      </div>
    {:else if windowed}
      <div class="cover">{#if media.art(item)}<img src={media.art(item)} alt="" />{:else}<Icon name={item?.kind === 'video' ? 'screen' : 'note'} size={64} />{/if}</div>
    {/if}
    <div class="bar" bind:offsetHeight={barHeight}>
      {#if missing}
        <div class="ask"><p>{t('cm.addonMissing', { name: item!.addon!.name })}</p></div>
      {:else if ask && addon}
        <div class="ask">
          <p>
            {radio ? t('radio.ask', { host: media.addonHosts[0] }) : addon.hosts.length ? t('cm.addonAsk', { name: addon.name, hosts: addon.hosts.join(', ') }) : t('cm.addonAskLocal', { name: addon.name })}
            {#each addon.links as link (link.url)}<a href={link.url} target="_blank" rel="noopener noreferrer">{link.text}</a>{' '}{/each}
          </p>
          <button class="btn small primary" onclick={() => media.agree(false)}>{radio ? t('radio.play') : t('cm.addonPlay')}</button>
          {#if store.settings.screenShareRoute !== 'relay-only'}<button class="btn small" onclick={() => media.agree(true)}>{t('cm.addonAlways')}</button>{/if}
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
            {#if status}<span class="status" role="status" class:bad={(!!player.error && !active) || (!!addon && media.addonFailed)}>{status}</span>{/if}
          </span>
        </div>
        <div class="view">
          {#if hasPicture}
            {#if visible && document.pictureInPictureEnabled}<button class="icon-btn" title={t('media.pip')} aria-label={t('media.pip')} onclick={pip}><Icon name="copy" size={16} /></button>{/if}
            {#if showsPicture}<button class="icon-btn" title={t('common.fullScreen')} aria-label={t('common.fullScreen')} onclick={fullscreen}><Icon name="expand" size={16} /></button>{/if}
            {#if mayHide}<button class="icon-btn" title={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} aria-label={media.hidden ? t('cm.showPicture') : t('cm.hidePicture')} onclick={() => media.showPicture(media.hidden)}><Icon name={media.hidden ? 'eye-off' : 'eye'} size={16} /></button>{/if}
          {/if}
          {#if canPop}<button class="icon-btn" title={t('stage.popOut')} aria-label={t('stage.popOut')} onclick={popOut}><Icon name="popout" size={16} /></button>{/if}
          {#if !windowed}<button class="icon-btn" title={t('cm.hidePlayer')} aria-label={t('cm.hidePlayer')} onclick={() => media.showPlayer(false)}><Icon name="x" size={16} /></button>{/if}
        </div>
      </div>
      {#if player.seekable && item?.duration}
        <div class="time">
          <span>{clockTime(position)}</span>
          <input class="slim" style:--part={part(position, item.duration)} type="range" min="0" max={item.duration} step="1" value={position} disabled={!may?.control} aria-label={t('cm.position')}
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
          <button class="icon-btn" title={t('cm.queueCount', { n: player.queueLength })} aria-label={t('cm.queue')} onclick={onlists}><Icon name="list" size={16} /></button>
        </div>
        <div class="mine">
          {#if listening}
            <button class="btn small" onclick={() => media.leave()}>{t('cm.leave')}</button>
            <button class="icon-btn" title={media.muted ? t('userBar.unmute') : t('userBar.mute')} aria-label={media.muted ? t('cm.unmute') : t('cm.mute')} aria-pressed={media.muted} onclick={() => media.toggleMute()}><Icon name={media.muted || !own ? 'volume-off' : 'volume'} size={16} /></button>
            <input class="slim" style:--part={own} type="range" min="0" max="1" step="0.01" value={own} aria-label={t('cm.ownVolume')} title={t('cm.ownVolume')}
              oninput={e => media.setVolume(Number(e.currentTarget.value))} onchange={() => store.saveSettings()} />
          {:else}
            <button class="btn small primary" title={t('cm.listenHint')} onclick={() => media.listen(id)}>{item?.kind === 'video' ? t('cm.watch') : t('cm.listen')}</button>
          {/if}
        </div>
        {#if may?.control}
          <label class="mine all" title={t('cm.sharedVolumeHint')}>
            <span>{t('cm.sharedVolume')}</span>
            <input class="slim" style:--part={part(shared ?? player.volume, player.maxVolume)} type="range" min="0" max={player.maxVolume} step="1" value={shared ?? player.volume}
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
  .media-stage > :global(.resize.bottom) { bottom: calc(-4px - var(--to-chat)); }
  /* Below the tabs, clear of them and their scrollbar, like the channel list's handle (ChatTabs.svelte) */
  .media-stage.over-tabs > :global(.resize.bottom) { bottom: calc(-7px - var(--to-chat)); --line-at: 0px; }
  .media-stage:fullscreen > :global(.resize) { display: none; }
  .pic { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; }
  .bar { flex: none; padding: 8px 12px; }
  .away { display: flex; align-items: center; gap: 8px; color: var(--text-dim); }
  .away span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The window belongs to the player: the picture, or the cover, takes what the controls leave */
  .windowed { flex: 1; min-height: 0; border-bottom: 0; }
  .windowed .media-stage, .cover { flex: 1 1 0; min-height: 0; }
  .wake { margin: auto; }
  .cover { position: relative; display: grid; place-items: center; overflow: hidden; color: var(--text-faint); background: var(--bg-0); }
  .cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
  .ask { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--text-dim); }
  .ask p { flex: 1 1 260px; margin: 0; }
  .ask a { margin-right: 8px; color: var(--link); }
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
  .mine { flex: 1 1 160px; max-width: 230px; display: flex; align-items: center; gap: 6px; }
  .mine input { flex: 1; min-width: 60px; }
  .all { margin: 0; font-size: 12px; font-weight: 400; color: var(--text-dim); }
  .n { width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
  input[type='range'] { min-width: 0; }
  /* Without the right to control it only shows the time */
  input:disabled { cursor: default; opacity: 0.5; }
  .error { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
  .link { color: var(--link); font-size: 12px; }
</style>
