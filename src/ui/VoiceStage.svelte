<script lang="ts">
  import { statusText } from '../lib/status-text.ts';
  import Icon from './Icon.svelte';
  import Avatar from './Avatar.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { menu } from '../lib/menu.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { userMenu, openProfile, voiceMark, mutedForMe } from '../lib/actions.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { share } from '../lib/share.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import ResizeHandle from './ResizeHandle.svelte';
  import ShareStats from './ShareStats.svelte';
  import ZoomView from './ZoomView.svelte';
  import { PictureWindow } from '../lib/picture-window.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { fullscreenKey } from '../lib/fullscreen-key.ts';
  import { spare } from '../lib/spare.ts';
  import { tabsBelow } from '../lib/tabs-below.ts';

  // People in your voice channel as tiles. Shown on narrower windows
  // (always), and on any window while someone in the channel shares something. A screen is shown
  // large above the tiles, which become a strip; cameras play in the tiles themselves, as many
  // as are on, and a click enlarges one.
  // videoOnly: just the picture, as wide as the chat (stacked layout, where the channel list
  // above already shows who is here)
  let { always = false, videoOnly = false }: { always?: boolean; videoOnly?: boolean } = $props();

  const self = $derived(session.self);
  const channel = $derived(self ? session.channel(self.channelId) : undefined);
  const inChannel = $derived(self ? session.usersIn(self.channelId) : []);
  const here = (s: { server?: { id: string } | null } | null | undefined) => !!s && s.server?.id === session.server?.id;

  const watches = $derived(share.watches.filter(w => here(w.host)));
  // The screen being watched; cameras are watched next to it
  const watching = $derived(watches.find(w => w.kind === 'screen') ?? null);
  const watchOf = (s: number) => watches.find(w => w.session === s);
  const mine = $derived(share.stream && here(share.host) ? share.stream : null);
  const anySharing = $derived(inChannel.some(u => session.sharing[u.session]));
  const anyCamera = $derived(inChannel.some(u => session.sharing[u.session] === 'camera' && u.session !== self?.session));
  const visible = $derived(!!self && (videoOnly ? watches.length > 0 || !!mine : always || anySharing || watches.length > 0 || !!mine));

  // The picture we have of someone: our own stream, or one we are watching
  function streamOf(s: number): MediaStream | null {
    if (s === self?.session) return mine;
    return watchOf(s)?.stream ?? null;
  }
  // A camera plays in the person's tile; a screen never does
  const camOf = (s: number) => session.sharing[s] === 'camera' ? streamOf(s) : null;

  // People with a stream we can show come first, then others who share
  const rank = (s: number) => streamOf(s) ? 0 : session.sharing[s] ? 1 : 2;
  const people = $derived([...inChannel].sort((a, b) => rank(a.session) - rank(b.session)));
  // Who gets a tile: everyone, or in the stacked layout only the people with a picture
  const shown = $derived(videoOnly ? people.filter(u => streamOf(u.session)) : people);

  // Tile on the large stage
  let focus = $state<number | null>(null);
  const focused = $derived(focus != null ? streamOf(focus) : null);
  // Stacked: the picture in the window is not repeated in the strip under it
  const strip = $derived(videoOnly ? shown.filter(u => u.session !== focus) : shown);
  // Your own camera follows the mirror setting wherever it is shown
  const focusMirror = $derived(focus != null && focus === self?.session && share.mirror);
  const focusUser = $derived(focus != null ? session.user(focus) : undefined);
  // Screen or camera, for the wording and the icons
  const focusKind = $derived((focus != null && session.sharing[focus]) || 'screen');
  // A stream we just started watching goes to the stage; it leaves when the stream ends
  let lastWatch: number | null = null;
  $effect(() => {
    const now = watching?.session ?? null;
    if (now !== lastWatch) {
      if (now != null) focus = now;
      else if (focus === lastWatch) focus = null;
      lastWatch = now;
    }
  });
  // Our own stream opens large when it starts, unless another one is on the stage
  let hadMine = false;
  $effect(() => {
    const has = !!mine;
    if (has && !hadMine && focus == null && self && share.kind === 'screen') focus = self.session;
    else if (!has && focus === self?.session) focus = null;
    hadMine = has;
  });
  // Stacked has no tile view: every stream plays in the one window. A screen goes there when it
  // starts; otherwise someone else's camera, else our own. The rest wait in the strip below.
  let lastSolo: number | null = null;
  $effect(() => {
    if (!videoOnly) return;
    const solo = watching ? watching.session : mine && share.kind === 'screen' ? self?.session ?? null : null;
    if (solo !== lastSolo) { focus = solo; lastSolo = solo; }
    if (focus == null || !streamOf(focus)) focus = (shown.find(u => u.session !== self?.session) ?? shown[0])?.session ?? null;
  });
  // A stream that has no picture yet, for the line shown instead of the window
  const waiting = $derived(watching ?? watches[0] ?? null);

  // The stage is as tall as the user drags it; the tiles grow and shrink to fill it. The
  // meeting view (one picture large) remembers its own height.
  const stored = (key: string, fallback: number) => { try { return Number(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
  let tilesHeight = $state(stored('mumh5.stageHeight', 210));
  let meetingHeight = $state(stored('mumh5.stageHeightMeeting', 460));
  let stage = $state<HTMLElement>();
  const maxHeight = () => Math.max(160, window.innerHeight - 220);
  // Stacked: only the picture has a height, like the media player's; its handle is at the edge to the chat
  const PIC_MIN = 120;
  const picInitial = Math.max(240, Math.round(window.innerHeight * 0.4));
  let picHeight = $state(stored('mumh5.streamHeight', picInitial));
  let pic = $state<HTMLElement>();
  let stripHeight = $state(0);
  let tabsUnder = $state(0);
  const toChat = $derived((strip.length ? stripHeight : 0) + tabsUnder);
  $effect(() => { if (videoOnly && stage) return tabsBelow(stage, h => (tabsUnder = h)); });
  // As tall as the picture can get until the chat is at its minimum
  const picRoom = () => {
    const log = stage?.parentElement?.querySelector<HTMLElement>(':scope > .logbox');
    return pic && log ? pic.offsetHeight + spare(log) : Infinity;
  };
  // With a media player above: until the chat, and for a large stream the player's picture, are at their minimum
  const room = () => {
    const player = stage?.parentElement?.querySelector<HTMLElement>(':scope > .channel-player');
    const log = stage?.parentElement?.querySelector<HTMLElement>(':scope > .logbox');
    return stage && player && log ? stage.offsetHeight + spare(log) + (focused ? spare(player) : 0) : Infinity;
  };

  // The tiles fill the stage completely, like a meeting's tile view: rows of equal tiles, with
  // the number of columns chosen so the tiles come closest to a 16:9 shape. A last row with
  // fewer people stretches, so no space is left over. Measured live, so it follows every resize.
  let gridW = $state(0), gridH = $state(0);
  const GAP = 8, PAD = 8;
  const cols = $derived.by(() => {
    const n = shown.length;
    const w = gridW - PAD * 2, h = gridH - PAD * 2;
    if (n < 2 || w <= 0 || h <= 0) return 1;
    let best = 1, bestSize = 0;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c);
      // Width of the largest 16:9 picture that fits one cell
      const size = Math.min((w - GAP * (c - 1)) / c, ((h - GAP * (r - 1)) / r) * 16 / 9);
      if (size > bestSize + 0.5) { best = c; bestSize = size; }
    }
    return best;
  });
  // In the meeting view everyone sits in one row under the picture
  const rows = $derived.by(() => {
    if (focused) return [strip];
    const out: (typeof shown)[] = [];
    for (let i = 0; i < shown.length; i += cols) out.push(shown.slice(i, i + cols));
    return out;
  });
  const avatar = $derived.by(() => {
    if (focused) return 36;
    const cellW = (gridW - PAD * 2 - GAP * (cols - 1)) / cols;
    const cellH = (gridH - PAD * 2 - GAP * (rows.length - 1)) / Math.max(1, rows.length);
    return Math.max(24, Math.min(128, Math.round(Math.min(cellH * 0.5, cellW * 0.34))));
  });

  let folded = $state(load());
  const collapsed = $derived(folded);
  function load(): boolean {
    try { return localStorage.getItem('mumh5.stageCollapsed') === '1'; } catch { return false; }
  }
  function toggle() {
    folded = !folded;
    try { localStorage.setItem('mumh5.stageCollapsed', folded ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  const talking = (s: number) => !!voice.talking[s] || (s === self?.session && voice.transmitting);

  // Mobile browsers do not always honour autoplay for a stream attached later, so play is asked for too
  function media(node: HTMLMediaElement, stream: MediaStream | null) {
    const attach = (s: MediaStream | null) => {
      node.srcObject = s;
      if (s) node.play().catch(() => {});
    };
    attach(stream);
    return { update(next: MediaStream | null) { if (node.srcObject !== next) attach(next); } };
  }

  // Sound comes from hidden players, one per stream that has any, so it plays once however
  // many pictures are shown. They all follow the stream volume.
  const withSound = $derived(watches.filter(w => w.sound));
  const hasSound = $derived(focus != null && withSound.some(w => w.session === focus));
  function loud(node: HTMLMediaElement) {
    $effect(() => {
      node.volume = store.settings.shareVolume;
      node.muted = store.settings.shareVolume === 0;
    });
    $effect(() => {
      const sink = voice.sink;
      (node as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(sink).catch(() => { /* the system's device then */ });
    });
  }
  const focusWatch = $derived(focus != null ? watchOf(focus) : undefined);

  function tileClick(session_: number, at?: Element) {
    if (streamOf(session_)) focus = focus === session_ ? null : session_;
    else if (session.sharing[session_] && session_ !== self?.session) share.watch(sessions.active, session_);
    else openProfile(session_, at ?? { x: window.innerWidth / 2, y: window.innerHeight / 3 });
  }

  // Right-click on the picture
  let showStats = $state(false);
  const streamItems = () => [
    ...(zoom > 1 ? [{ label: t('stage.resetZoom'), action: resetZoom }] : []),
    { label: t('stage.popOut'), action: popOut },
    { label: t('common.fullScreen'), action: fullscreen },
    { separator: true, label: '' },
    { label: t('stage.stats'), checked: showStats, action: () => (showStats = !showStats) }
  ];
  const streamMenu = (e: MouseEvent) => menu.show(e, streamItems());
  // Touch screens have no right-click: holding a finger on the picture opens the same menu
  let hold: ReturnType<typeof setTimeout> | undefined;
  function touchStart(e: TouchEvent) {
    const touch = e.touches[0];
    clearTimeout(hold);
    if (e.touches.length !== 1) return;
    const { clientX, clientY } = touch;
    hold = setTimeout(() => menu.showAt(clientX, clientY, streamItems()), 550);
  }
  const touchEnd = () => clearTimeout(hold);

  // Zoom of the large picture (ZoomView); here for the menu, which lives in this window
  let zoom = $state(1);
  const resetZoom = () => { zoom = 1; };

  let frame = $state<HTMLElement>();
  function fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else frame?.requestFullscreen().catch(() => {});
  }

  // The large picture in a window of its own
  let spotVideo = $state<HTMLVideoElement>();
  const popup = new PictureWindow({
    name: 'mumh5-stream',
    onchange: open => {
      share.poppedOut = open;
      // Else the main window stays in full screen with nothing but the bar
      if (open && frame && document.fullscreenElement === frame) void document.exitFullscreen();
    },
    // Refused (a pop-up blocker, or an app build that predates this). The floating
    // picture-in-picture window needs no permission where the browser has it.
    blocked: () => {
      if (document.pictureInPictureEnabled && spotVideo) spotVideo.requestPictureInPicture().catch(() => { share.error = t('stage.popFailed'); });
      else share.error = t('stage.popBlocked');
    },
    failed: () => { share.error = t('stage.popFailed'); }
  });
  const popped = $derived(share.poppedOut);
  const popOut = () => popup.show(focused);
  const yours = (kind: string) => kind === 'camera' ? t('stage.yourCamera') : t('stage.yourScreen');
  const watchingTitle = (kind: string | null) => kind === 'camera' ? t('stage.watchingCamera') : t('stage.watchingScreen');
  function tileTitle(stream: boolean, focusedTile: boolean, sharing: string | undefined, name: string, isSelf: boolean): string {
    if (stream) return focusedTile ? t('stage.hideStream') : t('stage.showStream');
    if (!sharing || isSelf) return name;
    return sharing === 'camera' ? t('stage.sharingCamera') : t('stage.sharingScreen');
  }
  function tileLabel(stream: boolean, focusedTile: boolean, sharing: string | undefined, name: string, isSelf: boolean): string {
    if (stream) {
      if (sharing === 'camera') return focusedTile ? t('stage.hideCameraOf', { name }) : t('stage.showCameraOf', { name });
      if (sharing) return focusedTile ? t('stage.hideScreenOf', { name }) : t('stage.showScreenOf', { name });
      return focusedTile ? t('stage.hideStreamOf', { name }) : t('stage.showStreamOf', { name });
    }
    if (!sharing || isSelf) return name;
    return sharing === 'camera' ? t('stage.watchCameraOf', { name }) : t('stage.watchScreenOf', { name });
  }
  const failedText = (reason: string | undefined) => reason ? statusText(reason) : t('stage.failedHint');
  // The window follows the picture on the stage and closes with it
  $effect(() => {
    const stream = focused;
    const title = focus === self?.session ? yours(focusKind) : focusUser ? store.displayName(focusUser) : t('stage.screenShare');
    if (!popped) return;
    if (!stream) return popup.close();
    if (popup.props.stream !== stream) popup.props.stream = stream;
    popup.props.mirror = focusMirror;
    popup.title(title);
  });
  $effect(() => () => popup.close());
</script>

{#if share.error}<div class="bar bad" role="alert"><span>{statusText(share.error)}</span><button class="btn" onclick={() => (share.error = '')}>{t('common.dismiss')}</button></div>{/if}

{#snippet switcher()}
  {#if mine && share.kind === 'camera' && share.cameras > 1}
    <button class="icon-btn" title={t('stage.nextCamera')} aria-label={t('stage.switchCamera')} disabled={share.switching} onclick={() => share.switchCamera()}>
      <Icon name="switch" size={18} />
    </button>
  {/if}
{/snippet}

{#snippet changer()}
  {#if mine && share.kind === 'screen'}
    <button class="btn small" title={t('stage.changeHint')} onclick={() => share.changeScreen()}>{t('common.change')}</button>
  {/if}
{/snippet}

{#snippet spot()}
  {#if self && focus != null && focused}
      <div class="spot" class:popped role="region" aria-label={t('stage.screenShare')} bind:this={frame}>
      <div class="spot-head">
        <Icon name={focusKind} size={16} />
        <span class="spot-who">{focus === self.session ? yours(focusKind) : focusUser ? store.displayName(focusUser) : t('stage.screenShare')}</span>
        {#if popped}<span class="away-note">{t('stage.inWindow')}</span>{/if}
        {#if focusWatch?.route === 'mumpeer' && focusWatch.state === 'live'}
          <span class="away-note" title={t('stage.viaMumpeerHint')}>{t('stage.viaMumpeer')}</span>
        {/if}
        {#if focus !== self.session && hasSound}
          <Icon name={store.settings.shareVolume === 0 ? 'headphones-off' : 'headphones'} size={16} />
          <input class="vol" type="range" min="0" max="1" step="0.01" bind:value={store.settings.shareVolume} onchange={() => store.saveSettings()}
            aria-label={t('stage.volume')} title={t('stage.volume')} />
        {/if}
        {#if popped}
          <button class="btn small" onclick={() => popup.close()}>{t('stage.bringBack')}</button>
        {:else}
          <button class="icon-btn" title={t('stage.popOut')} aria-label={t('stage.popOut')} onclick={popOut}><Icon name="popout" size={16} /></button>
          <button class="icon-btn" title={t('common.fullScreenKey')} aria-label={t('common.fullScreen')} onclick={fullscreen}><Icon name="expand" size={16} /></button>
        {/if}
        {#if focus !== self.session}<button class="btn small" onclick={() => { if (focus != null) share.unwatch(focus); }}>{t('stage.stopWatching')}</button>
        {:else if videoOnly}
          {@render switcher()}
          <span class="status" role="status" title={watchingTitle(share.kind)}>{t('stage.viewers', { n: share.viewers })}</span>
          {@render changer()}
          <button class="btn small" onclick={() => share.stop()}>{t('stage.stopSharing')}</button>
        {/if}
        {#if !videoOnly}<button class="icon-btn" title={t('stage.backToTiles')} aria-label={t('stage.backToTiles')} onclick={() => (focus = null)}><Icon name="x" size={16} /></button>{/if}
      </div>
      {#if !popped}
        <div class="pic-box" class:over-tabs={tabsUnder > 0} bind:this={pic} use:fullscreenKey={{ toggle: fullscreen }} style:height={videoOnly ? `${Math.max(picHeight, PIC_MIN)}px` : undefined} style:--to-chat="{toChat}px">
          <div class="pic" role="presentation" oncontextmenu={streamMenu}
            ontouchstart={touchStart} ontouchend={touchEnd} ontouchmove={touchEnd} ontouchcancel={touchEnd}>
            <ZoomView stream={focused} mirror={focusMirror} bind:zoom bind:video={spotVideo} ondblclick={fullscreen} />
            {#if focus !== self.session && focusWatch && focusWatch.state !== 'live'}
              <p class="pending" class:bad={focusWatch.state === 'failed'}>{focusWatch.state === 'failed'
                ? failedText(focusWatch.error)
                : t('stage.connectingStream')}</p>
            {/if}
            {#if showStats}<ShareStats own={focus === self.session} session={focus} onclose={() => (showStats = false)} />{/if}
          </div>
          {#if videoOnly}<ResizeHandle bind:width={picHeight} edge="bottom" min={PIC_MIN} max={() => window.innerHeight} room={picRoom} initial={picInitial} storageKey="mumh5.streamHeight" label={t('stage.resizePicture')} />{/if}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet tiles()}
      <div class="tiles" class:strip={!!focused} role="group" aria-label={t('stage.people')} bind:clientWidth={gridW} bind:clientHeight={gridH}>
        {#each rows as row, r (r)}
          <div class="row" role="presentation">
        {#each row as u (u.session)}
          {@const stream = streamOf(u.session)}
          {@const sharing = session.sharing[u.session]}
          {@const isSelf = u.session === self?.session}
          <!-- While a camera is shown large, its tile goes back to the avatar: one picture, not two -->
          {@const cam = focus === u.session ? null : camOf(u.session)}
          {@const w = watchOf(u.session)}
          {@const mark = voiceMark(u)}
          <button class="tile" data-menu-row class:talking={talking(u.session)} class:self={isSelf} class:focused={focus === u.session}
            onclick={e => tileClick(u.session, e.currentTarget)}
            oncontextmenu={e => menu.show(e, userMenu(u))}
            title={w?.error ? statusText(w.error) : w?.route === 'mumpeer' && w.state === 'live' ? t('stage.viaMumpeer') : tileTitle(!!stream, focus === u.session, sharing, store.displayName(u), isSelf)}
            aria-label={tileLabel(!!stream, focus === u.session, sharing, store.displayName(u), isSelf)}>
            {#if cam}
              <!-- svelte-ignore a11y_media_has_caption -->
              <video class:mirror={isSelf && share.mirror} use:media={cam} autoplay playsinline muted></video>
            {:else}
              <Avatar name={store.displayName(u)} size={avatar} speaking={talking(u.session)} src={session.avatar(u.session)} keep />
            {/if}
            <span class="who">{store.displayName(u)}</span>
            {#if w && w.state !== 'live'}
              <span class="note">{w.state === 'connecting' ? t('userBar.connecting') : w.error ? statusText(w.error) : t('home.couldNotConnect')}</span>
            {/if}
            <span class="badges">
              <!-- A share hides their mute or deafen, but not yours: a sharer's sound may be what you muted -->
              {#if mark && (!sharing || mutedForMe(u))}<span class="badge" class:admin={mark.admin} title={mark.title}><Icon name={mark.icon} size={13} /></span>{/if}
              {#if sharing}<span class="badge live"><Icon name={sharing} size={13} /></span>{/if}
            </span>
          </button>
        {/each}
          </div>
        {/each}
      </div>
{/snippet}

{#if visible && self && videoOnly}
  <section class="stage solo" aria-label={t('stage.voiceChannel')} bind:this={stage}>
    {#each withSound as w (w.session)}
      <!-- The sound of streams you chose to watch -->
      <!-- svelte-ignore a11y_autoplay -->
      <audio use:media={w.stream} use:loud autoplay></audio>
    {/each}
    {#if focused}
      {@render spot()}
      {#if strip.length}<div class="strip-box" bind:offsetHeight={stripHeight}>{@render tiles()}</div>{/if}
    {:else if waiting}
      <p class="wait" class:bad={waiting.state === 'failed'}>
        <span>{waiting.state === 'failed' ? failedText(waiting.error) : t('stage.connectingStream')}</span>
        <button class="btn small" onclick={() => share.unwatch(waiting.session)}>{waiting.state === 'failed' ? t('common.close') : t('common.cancel')}</button>
      </p>
    {/if}
  </section>
{:else if visible && self}
  <section class="stage" class:meeting={!!focused} class:collapsed aria-label={t('stage.voiceChannel')} bind:this={stage}
    style:height={collapsed || (focused && popped) ? undefined : `${focused ? meetingHeight : tilesHeight}px`}>
    {#if !collapsed && !(focused && popped)}
      {#if focused}
        <ResizeHandle bind:width={meetingHeight} edge="bottom" min={240} max={maxHeight} {room} initial={460} storageKey="mumh5.stageHeightMeeting" label={t('stage.resizeMeeting')} />
      {:else}
        <ResizeHandle bind:width={tilesHeight} edge="bottom" min={110} max={maxHeight} {room} initial={210} storageKey="mumh5.stageHeight" label={t('stage.resizeTiles')} />
      {/if}
    {/if}
    <header>
      <button class="title" onclick={toggle} aria-expanded={!collapsed}>
        <svg class="caret" class:collapsed width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3l3 4 3-4" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
        <span class="name">{channel?.name || t('userBar.root')}</span>
        <span class="count">{people.length}</span>
        {#if collapsed}
          <span class="mini" aria-hidden="true">
            {#each people.slice(0, 8) as u (u.session)}<Avatar name={store.displayName(u)} size={18} speaking={talking(u.session)} src={session.avatar(u.session)} />{/each}
          </span>
        {/if}
      </button>
      <!-- Only about other people's pictures; your own camera is the button next to mute -->
      {#if anyCamera}
        <button class="icon-btn" aria-pressed={!share.cams} title={share.cams ? t('stage.hideOthers') : t('stage.showOthers')}
          aria-label={share.cams ? t('stage.hideAll') : t('stage.showAll')} onclick={() => share.setCams(sessions.active, !share.cams)}>
          <Icon name={share.cams ? 'eye' : 'eye-off'} size={18} />
        </button>
      {/if}
      {#if mine}
        {@render switcher()}
        <span class="status" role="status" title={watchingTitle(share.kind)}><Icon name={share.kind} size={14} />{t('stage.viewers', { n: share.viewers })}</span>
        {@render changer()}
        <button class="btn small" onclick={() => share.stop()}>{t('stage.stopSharing')}</button>
      {/if}
      <button class="icon-btn" class:on={self.selfMute} aria-label={self.selfMute ? t('userBar.unmute') : t('userBar.mute')} title={self.selfMute ? t('userBar.unmute') : t('userBar.mute')}
        onclick={() => session.setSelfMute(!self.selfMute)}>
        <Icon name={self.selfMute ? 'mic-off' : 'mic'} size={18} />
      </button>
      <button class="icon-btn" class:on={self.selfDeaf} aria-label={self.selfDeaf ? t('userBar.undeafen') : t('userBar.deafen')} title={self.selfDeaf ? t('userBar.undeafen') : t('userBar.deafen')}
        onclick={() => session.setSelfDeaf(!self.selfDeaf)}>
        <Icon name={self.selfDeaf ? 'headphones-off' : 'headphones'} size={18} />
      </button>
    </header>

    {#each withSound as w (w.session)}
      <!-- The sound of streams you chose to watch -->
      <!-- svelte-ignore a11y_autoplay -->
      <audio use:media={w.stream} use:loud autoplay></audio>
    {/each}

    {#if focused && focus != null && !collapsed}{@render spot()}{/if}

    {#if !collapsed}
      {@render tiles()}
      {#if watches.some(w => w.state === 'failed')}
        <p class="failed">{t('stage.failedStun')}</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .stage { position: relative; flex: none; display: flex; flex-direction: column; min-height: 0; border-bottom: 1px solid var(--line); background: var(--bg-0); }
  header { flex: none; display: flex; align-items: center; gap: 2px; padding: 4px 8px 4px 4px; background: var(--bg-1); }
  .title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 6px 8px; text-align: left; }
  .title:hover { background: var(--bg-hover); }
  .caret { flex: none; color: var(--text-faint); }
  .caret.collapsed { transform: rotate(-90deg); }
  .name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .count { font-size: 12px; color: var(--text-faint); }
  .mini { display: flex; gap: 3px; min-width: 0; overflow: hidden; margin-left: 4px; }

  /* Tile view: equal 16:9 tiles, centered, sized by the script to fill the stage */
  .tiles { flex: 1; min-height: 0; padding: 8px; display: flex; flex-direction: column; gap: 8px; overflow: hidden; }
  .row { flex: 1 1 0; min-height: 0; display: flex; gap: 8px; }
  .tile { position: relative; flex: 1 1 0; min-width: 0; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden;
    background: var(--bg-2); border: 2px solid transparent; transition: border-color 80ms; }
  .tile:hover { background: var(--bg-hover); }
  .tile.talking { border-color: var(--speaking); box-shadow: 0 0 0 1px var(--speaking), 0 0 18px -4px var(--speaking); }
  .tile.focused { border-color: var(--accent); }
  /* A camera keeps its own shape inside the tile, whatever size the tile is: nothing is cut
     off, a phone held upright gets bars at the sides. Your own is mirrored, like a mirror. */
  .tile video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
  .tile video.mirror { transform: scaleX(-1); }
  /* Name tag over the lower left corner */
  .who { position: absolute; left: 4px; bottom: 4px; max-width: calc(100% - 8px); padding: 1px 6px; font-size: 12px; color: #fff; background: rgb(0 0 0 / 0.6);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tile.self .who { font-weight: 600; }
  .note { position: absolute; left: 0; right: 0; top: 4px; text-align: center; font-size: 11px; color: var(--text-dim); }
  .badges { position: absolute; top: 4px; right: 4px; display: flex; gap: 4px; }
  .badge { display: inline-flex; padding: 2px; color: #fff; background: rgb(0 0 0 / 0.6); }
  .badge.admin { color: var(--danger); }
  .badge.live { color: var(--speaking); }
  .failed { flex: none; margin: 0; padding: 0 12px 8px; font-size: 12px; color: var(--danger); }

  .bar { flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 12px; font-size: 13px; background: var(--bg-1); border-bottom: 1px solid var(--line); }
  .bar span { flex: 1; min-width: 0; }
  .bar.bad { color: var(--danger); }
  .bar .btn { padding: 4px 10px; font-size: 12px; flex: none; }
  .status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--speaking); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; margin-right: 4px; }

  /* Meeting view: the chosen picture large, everyone in one row below */
  .spot { flex: 1; min-height: 0; display: flex; flex-direction: column; background: #000; }
  /* Wraps on narrow windows: the name keeps the first line, the buttons go below */
  .spot-head { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-height: 36px; padding: 2px 6px 2px 12px; background: var(--bg-0); color: var(--text-dim); font-size: 13px; }
  .away-note { flex: none; font-size: 12px; color: var(--text-faint); white-space: nowrap; }
  /* The picture is in its own window: only the bar stays */
  .spot.popped { flex: none; background: var(--bg-0); }
  .spot-who { flex: 1 0 auto; max-width: 100%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font-weight: 600; }
  .pic-box { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .pic { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; -webkit-touch-callout: none; user-select: none; }
  .pending { position: absolute; inset: 0; margin: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 16px;
    color: #ddd; font-size: 13px; background: rgb(0 0 0 / 0.6); }
  .pending.bad { color: #ffb3ad; }
  .vol { width: 110px; flex: none; padding: 0; }
  /* Stacked: the picture as wide as the chat, with a height of its own. It gives way when the
     window is short, its bar and at least 120 px stay (PIC_MIN) */
  .stage.solo { flex: none; }
  .stage.solo:has(.spot:not(.popped)) { flex: 0 1 auto; }
  .stage.solo .spot { flex: 0 1 auto; }
  .stage.solo .spot.popped { flex: none; }
  .stage.solo .spot:not(.popped) { min-height: 156px; }
  .stage.solo .pic-box { flex: 0 1 auto; min-height: 120px; }
  .spot:fullscreen .pic-box { flex: 1; height: auto !important; }
  /* The handle is on the edge to the chat, like the media player's (ChannelPlayer.svelte) */
  .pic-box > :global(.resize.bottom) { bottom: calc(-4px - var(--to-chat)); }
  .pic-box.over-tabs > :global(.resize.bottom) { bottom: calc(-7px - var(--to-chat)); --line-at: 0px; }
  .spot:fullscreen :global(.resize) { display: none; }
  .strip-box { flex: none; }
  /* As tall as the bar that takes its place */
  .wait { margin: 0; display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 2px 6px 2px 12px; font-size: 13px; color: var(--text-dim); background: var(--bg-1); }
  .wait span { flex: 1; min-width: 0; }
  .wait.bad { color: var(--danger); }
  /* One row of a fixed height; tiles share the width and scroll sideways when there are many */
  .tiles.strip { flex: none; height: 92px; padding: 6px 8px; overflow-x: auto; overflow-y: hidden; }
  .tiles.strip .tile { flex: 1 0 120px; max-width: 220px; }
</style>
