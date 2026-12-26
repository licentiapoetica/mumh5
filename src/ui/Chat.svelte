<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import Background from './Background.svelte';
  import Icon from './Icon.svelte';
  import ServerButton from './ServerButton.svelte';
  import ChatLog from './ChatLog.svelte';
  import ChatTabs from './ChatTabs.svelte';
  import Composer from './Composer.svelte';
  import VoiceStage from './VoiceStage.svelte';
  import ChannelPlayer from './ChannelPlayer.svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import { share } from '../lib/share.svelte.ts';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { serverUnread } from '../lib/server-menu.ts';
  import { channelTopic } from '../core/text-signal.ts';
  import { updates } from '../lib/updates.svelte.ts';

  // showStage: voice tiles above the chat on narrower windows, also while nobody shares anything
  // videoOnly: streams as a plain picture without the tiles (stacked layout)
  // tabs: private chats as tabs above the log (stacked and narrow; elsewhere the channel list has them)
  // onplayer: the media player shows (null), or was closed and leaves this height (stacked layout)
  let { onmenu, showMenu, showStage = false, videoOnly = false, serverButton = false, tabs = false, onplayer }: { onmenu: () => void; showMenu: boolean; showStage?: boolean; videoOnly?: boolean; serverButton?: boolean; tabs?: boolean; onplayer?: (closed: number | null) => void } = $props();

  // Stacked layout with a stream above the chat: the chat's height can be dragged larger than
  // its minimum; the picture gets the rest. Unset until dragged, then the picture decides.
  const LOG_MIN = 124;
  // The picture above always keeps its bar and some of the picture (see the styles below)
  const STREAM_MIN = 156;
  let chatEl = $state<HTMLElement>();
  // The message box's real height: it grows with the formatting bar and longer messages
  let composerH = $state(64);
  $effect(() => {
    // The message box only exists while connected
    void session.status;
    const box = chatEl?.querySelector<HTMLElement>('.composer');
    if (!box) return;
    const ro = new ResizeObserver(() => (composerH = box.offsetHeight));
    ro.observe(box);
    return () => ro.disconnect();
  });
  // As tall as the chat can get without squeezing the picture under its minimum
  const logMax = () => {
    const composer = chatEl?.querySelector<HTMLElement>('.composer')?.offsetHeight ?? 0;
    const strip = chatEl?.querySelector<HTMLElement>('.chat-tabs')?.offsetHeight ?? 0;
    // The row of other cameras under the picture
    const cams = chatEl?.querySelector<HTMLElement>('.stage.solo .tiles.strip')?.offsetHeight ?? 0;
    const player = chatEl?.querySelector<HTMLElement>(':scope > .channel-player')?.offsetHeight ?? 0;
    return Math.max(LOG_MIN, (chatEl?.clientHeight ?? window.innerHeight) - composer - strip - STREAM_MIN - cams - player);
  };
  const here = (s: { server?: { id: string } | null } | null | undefined) => !!s && s.server?.id === session.server?.id;
  // Not while the picture is in a window of its own: then only a bar is left above the chat
  const streamAbove = $derived(videoOnly && session.status === 'connected' && !share.poppedOut && ((!!share.stream && here(share.host)) || share.watches.some(w => here(w.host))));
  let logHeight = $state(Number((() => { try { return localStorage.getItem('mumh5.stackedChatHeight'); } catch { return null; } })()) || 0);
  // The media player of the channel you are in. A question about an add-on brings it back: it waits for you
  const mediaPlayer = $derived(session.status === 'connected' && session.self ? session.media.channels[session.self.channelId] : undefined);
  const playerShown = $derived(!store.settings.mediaPlayerHidden || (!!session.media.addon && !session.media.addonAllowed));
  let playerMin = $state(0);
  const logFixed = $derived(streamAbove && logHeight >= LOG_MIN);
  // Stacked layout: a closed player leaves its room to the channel list, so the chat stays where it
  // is. Before the page changes, while the player still has its height. A chat with a height of its
  // own stays anyway: the stream above it takes the room.
  let openPlayer = '';
  $effect.pre(() => {
    const key = mediaPlayer ? `${session.server?.id}:${mediaPlayer.id}` : '', shown = playerShown;
    if (!videoOnly) return;
    untrack(() => {
      if (key && shown) onplayer?.(null);
      else if (key && key === openPlayer && !logFixed) {
        const height = chatEl?.querySelector<HTMLElement>(':scope > .channel-player')?.getBoundingClientRect().height;
        if (height) onplayer?.(height);
      }
      openPlayer = shown ? key : '';
    });
  });

  const isDm = $derived(session.view.startsWith('dm:'));
  const isText = $derived(!isDm && session.isText(Number(session.view.slice(3))));
  const title = $derived(session.status === 'connected' ? session.viewTitle() : 'mumh5');
  // On phones the servers and the channel list are in the drawer: its button carries what is
  // unread only there (other servers, text channels not open as tabs)
  const drawerUnread = $derived.by(() => {
    if (!showMenu) return 0;
    let n = store.servers.reduce((sum, s) => sum + serverUnread(s.id), 0);
    for (const [key, count] of Object.entries(session.unread)) {
      if (!key.startsWith('ch:')) continue;
      const id = Number(key.slice(3));
      if (session.isText(id) && !session.openTexts.includes(id)) n += count;
    }
    return n;
  });
  const topic = $derived.by(() => {
    if (isDm || session.status !== 'connected') return '';
    return channelTopic(session.channel(Number(session.view.slice(3)))?.description ?? '');
  });
</script>

<section data-background class="chat" class:video-only={videoOnly} class:log-fixed={logFixed} class:with-player={!!mediaPlayer && playerShown} aria-label={t('sound.group.chat')} bind:this={chatEl} style:--composer-h="{composerH}px" style:--player-min="{playerMin}px">
  <Background />
  <!-- Stacked layout: no title bar; the channel list above already names the channel -->
  {#if !videoOnly}
  <header class:with-server={serverButton} class:compact={ui.appWidth <= 600}>
    {#if serverButton}<ServerButton />{/if}
    <!-- The drawer holds the server list, and with it the update button and what is unread there -->
    {#if showMenu}<button class="icon-btn menu" class:update={updates.available} onclick={onmenu} aria-label={t('chat.openChannels')}
      title={updates.available ? t('rail.update') : undefined}><Icon name="menu" />
      {#if drawerUnread}<span class="unread">{drawerUnread > 99 ? '99+' : drawerUnread}</span>{/if}</button>{/if}
    <Icon name={isDm ? 'message' : isText ? 'hash' : 'volume'} size={20} />
    <h1>{title}</h1>
    {#if topic}<span class="topic" title={topic}>{topic}</span>{/if}
    <span class="grow"></span>
    {#if mediaPlayer && !playerShown}<button class="icon-btn" onclick={() => session.media.showPlayer(true)} title={t('cm.showPlayer')} aria-label={t('cm.showPlayer')}><Icon name="note" /></button>{/if}
  </header>
  {/if}

  {#if mediaPlayer && playerShown}{#key mediaPlayer.id}<ChannelPlayer id={mediaPlayer.id} bind:minHeight={playerMin} />{/key}{/if}
  {#if session.status === 'connected'}<VoiceStage always={showStage} {videoOnly} />{/if}


  {#if tabs}<ChatTabs always={videoOnly} />{/if}
  <div class="logbox" style:height={logFixed ? `${logHeight}px` : undefined}>
  {#if streamAbove}
    <ResizeHandle bind:width={logHeight} edge="top" min={LOG_MIN} max={logMax} initial={220}
      storageKey="mumh5.stackedChatHeight" label={t('chat.resize')} />
  {/if}
  <ChatLog key={session.view}>
    {#snippet empty()}
      <div class="empty">
        {#if session.status === 'connected'}
          <h2>{isDm ? t('chat.dmTitle', { name: title }) : t('chat.welcome', { name: title })}</h2>
          <p>{isDm ? t('chat.dmHelp') : isText ? t('chat.textHelp') : t('chat.channelHelp')}</p>
        {:else}
          <h2>{t('userBar.connecting')}</h2>
        {/if}
      </div>
    {/snippet}
  </ChatLog>
  </div>

  {#if session.status === 'connected'}
    <Composer target={session.view} placeholder={t('chat.placeholder', { target: `${isDm ? '@' : '#'}${title}` })} />
  {/if}
</section>

<style>
  /* Stacked layout: room for about five lines of chat whatever the stream above takes */
  .chat.video-only .logbox { min-height: var(--log-min); flex-shrink: 0; }
  /* Stacked layout: the shortest chat plus the message box (as tall as it is now) always fit, and
     the picture's bar and minimum too when one is shown; the channel list gives way instead */
  .chat.video-only { --log-min: 124px; --tabs-h: calc(var(--control-h) + 3px); min-height: calc(var(--log-min) + var(--composer-h, 64px) + var(--tabs-h) + var(--player-min, 0px)); }
  .chat.video-only:has(:global(.stage.solo .spot:not(.popped))) { min-height: calc(36px + 120px + var(--log-min) + var(--composer-h, 64px) + var(--tabs-h) + var(--player-min, 0px)); }
  .chat.video-only:has(:global(.stage.solo .spot:not(.popped))):has(:global(.stage.solo .tiles.strip)) { min-height: calc(36px + 120px + 92px + var(--log-min) + var(--composer-h, 64px) + var(--tabs-h) + var(--player-min, 0px)); }
  /* A stream and the player's picture on a short window: a line of chat, and no row of other cameras, so the message box stays in view */
  @media (max-height: 700px) {
    .chat.video-only.with-player:has(:global(.media-stage)):has(:global(.stage.solo .spot:not(.popped))) { --log-min: 44px; min-height: calc(36px + 120px + var(--log-min) + var(--composer-h, 64px) + var(--tabs-h) + var(--player-min, 0px)); }
    .chat.video-only.with-player:has(:global(.media-stage)) :global(.stage.solo:has(.spot:not(.popped))) { min-height: 156px; }
    .chat.video-only.with-player:has(:global(.media-stage)) :global(.stage.solo .spot:not(.popped) ~ .tiles.strip) { display: none; }
  }
  .logbox { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  /* Beside the channel list the player and the voice tiles share the room, and the chat keeps some
     lines. The tiles give way before the player's picture, a large stream after it. */
  .chat.with-player:not(.video-only) .logbox { min-height: min(124px, 16vh); }
  .chat.with-player:not(.video-only) > :global(.stage:not(.collapsed)) { flex-shrink: 1000; min-height: 110px; }
  .chat.with-player:not(.video-only) > :global(.stage.meeting:not(.collapsed)) { flex-shrink: 1; min-height: 200px; }
  .chat.with-player:not(.video-only) > :global(.stage.meeting:has(.spot.popped)) { min-height: 0; }
  .chat.with-player:not(.video-only):has(> :global(.stage.meeting)) > :global(.channel-player) { flex-shrink: 1000; }
  /* No room for both pictures and the chat: the message box stays */
  @media (max-height: 700px) { .chat.with-player:not(.video-only):has(> :global(.stage.meeting:not(.collapsed))) .logbox { min-height: 0; } }
  /* Dragged to a height of its own: the stream above takes what is left */
  /* Its own height, but it gives way (down to its minimum) when the window gets shorter */
  .chat.log-fixed .logbox { flex: 0 1 auto; }
  .chat.log-fixed :global(.stage.solo), .chat.log-fixed :global(.stage.solo .spot), .chat.log-fixed :global(.stage.solo .pic) { flex: 1 1 0; min-height: 0; }
  /* The picture is never squeezed away: its bar and at least 120 px stay (STREAM_MIN) */
  .chat.video-only :global(.stage.solo:has(.spot:not(.popped))), .chat.video-only :global(.stage.solo .spot:not(.popped)) { min-height: 156px; }
  .chat.video-only :global(.stage.solo:has(.spot:not(.popped)):has(.tiles.strip)) { min-height: 248px; }
  .chat.log-fixed :global(.stage.solo .spot .pic > video) { flex: 1 1 0; max-height: none; }
  .chat { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg-2); }
  /* Solid, so the background starts under it like under the voice tiles */
  .menu { position: relative; }
  .menu.update::before {
    content: ''; position: absolute; left: 2px; top: 2px; width: 8px; height: 8px;
    background: var(--accent); border: 2px solid var(--bg-2);
  }
  header { height: var(--header-h); flex: none; display: flex; align-items: center; gap: 8px; padding: 0 10px 0 16px; border-bottom: 1px solid var(--line); color: var(--text-faint); background: var(--bg-2); }
  header.with-server { padding-left: 8px; }
  header.with-server > :global(.server-btn) { margin-top: 1px; color: var(--text); }
  h1 { flex: 0 1 auto; max-width: 60%; font-size: 15px; font-weight: 650; margin: 0; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topic { flex: 1 1 0; font-size: 13px; color: var(--text-dim); padding-left: 12px; margin-left: 4px; border-left: 1px solid var(--line); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .grow { flex: 1; }
  .topic + .grow { flex: 0; }
  /* On phones the channel name matters more than its description */
  header.compact .topic { display: none; }
  header.compact h1 { max-width: none; }
  header.compact .topic + .grow { flex: 1; }
  .unread {
    position: absolute; right: -3px; top: -3px; min-width: 18px; padding: 0 3px; line-height: 14px; text-align: center;
    font-size: 10px; font-weight: 700; background: var(--danger); color: #fff; border: 2px solid var(--bg-2);
  }
  .empty { padding: 40px 20px 8px; max-width: 640px; }
  .empty h2 { margin: 0 0 6px; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
  .empty p { margin: 0; color: var(--text-dim); }
</style>
