<script lang="ts">
  import Icon from './Icon.svelte';
  import { AD_TIME, command, embedUrl, Follower, lengthCounts, LISTENING, LIVE_EDGE, PLAYER_FRAME, readMessage, YT, YT_ORIGIN } from '../core/youtube-embed.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { playerPlugins } from '../lib/player-plugins.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // The channel's current title in YouTube's own player, kept at the media server's position. It
  // lives beside the app's views and only lies over the place the stage keeps free for it: moved
  // in the page a frame starts anew, so switching the server or opening Home would stop the
  // sound; there it sits small in the corner. The same when the player is hidden, unless a plugin
  // lets it go on unseen: then it keeps its size, since a frame that is not rendered may stop.
  const media = $derived(sessions.list.find(s => s.media.youtube)?.media ?? null);
  const current = $derived(media?.youtube ?? null);
  const video = $derived(current?.item.youtube ?? '');
  const wanted = $derived(!!current && media!.youtubeAllowed);

  let box = $state<HTMLElement>();
  let frame = $state<HTMLIFrameElement>();
  let src = $state('');

  // As told by the frame
  let at = 0, atTime = 0, playState: number = YT.unstarted, shown = '', length = 0, live = false, failed = false, retried = false, stateSince = 0, askedAt = 0, matched = false, atLive = true, strangeSince = 0;
  // When its time last moved and last leapt, when someone was in the frame, whether it has played, and whether we paused it
  let movedAt = 0, leaptAt = 0, touchedAt = -Infinity, played = false, held = false, lengthSince = 0;
  // Since when it only loads, and whether its time stood still when the channel was paused
  let loadingSince = 0, still = false;
  const NO_ANSWER = 20000;
  // An ad may show as endless loading, a pause, a time that stands still or another video. A jump could
  // cut it off, loading the title again would start it anew, and giving up could skip the title for
  // everyone. So nothing is done about any of these for longer than ads take, unless someone was in the frame.
  const STUCK = 45000;
  const follower = new Follower();
  let loaded = '', item = '', reportedLength = 0, lastReady = 0, lastPush = 0;
  const send = (func: string, ...args: unknown[]) => frame?.contentWindow?.postMessage(command(func, ...args), YT_ORIGIN);

  // Plugins have to be in place before the frame loads anything
  let round = 0;
  $effect(() => {
    if (!wanted) { round++; src = ''; loaded = ''; item = ''; desktop?.playerPlugins.use(false).catch(() => {}); return; }
    if (src || !video) return;
    const mine = ++round, first = video;
    (desktop && store.settings.playerPlugins ? desktop.playerPlugins.use(true) : Promise.resolve(false)).catch(() => false).then(() => {
      if (mine !== round || !current) return;
      forget(first);
      item = current.item.id;
      src = embedUrl(first, media!.position(current.channel), location.origin);
    });
  });
  $effect(() => () => { desktop?.playerPlugins.use(false).catch(() => {}); });

  function forget(next: string) {
    loaded = next;
    retried = false;
    shown = ''; at = 0; atTime = 0; length = 0; live = false; failed = false; matched = false; atLive = true; strangeSince = 0; touchedAt = -Infinity; played = held = still = false; loadingSince = 0; movedAt = performance.now(); playState = YT.unstarted; stateSince = askedAt = performance.now(); reportedLength = 0;
    if (media) media.youtubeError = false;
    follower.reset();
  }

  function message(e: MessageEvent) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== YT_ORIGIN) return;
    const m = readMessage(e.data);
    if (!m) return;
    if (m.video) {
      shown = m.video;
      if (shown === loaded) { matched = true; strangeSince = 0; } else strangeSince ||= performance.now();
    }
    if (m.atLive != null) atLive = m.atLive;
    // Everyone hears the same speed
    if (m.rate != null && m.rate !== 1) send('setPlaybackRate', 1);
    // 5 is the player's own trouble, which a second try often solves; the others are final
    if (m.error === 5 && !retried) { retry(); return; }
    if (m.error != null) return fail();
    if (m.duration) { if (Math.abs(m.duration - length) > 1) lengthSince = performance.now(); length = m.duration; }
    if (m.live != null) live = m.live;
    if (m.time != null) {
      if (m.time !== at) movedAt = performance.now();
      if (m.time < at || m.time > at + 3) leaptAt = performance.now();
      at = m.time;
      atTime = performance.now();
    }
    if (m.state != null && m.state !== playState) { playState = m.state; stateSince = performance.now(); if (m.state === YT.playing) { played = true; held = false; loadingSince = 0; failed = false; if (media) media.youtubeError = false; } }
  }
  /** Shown here, and told to the media server, which skips a title that fails for most. */
  function fail() {
    failed = true;
    if (media) media.youtubeError = true;
    report({ failed: true });
  }
  function retry() {
    if (!current || !media) return;
    retried = true;
    playState = YT.unstarted;
    stateSince = lastPush = performance.now();
    follower.reset();
    send('loadVideoById', { videoId: loaded, startSeconds: media.position(current.channel) });
  }
  const report = (fields: object) => { if (current) media?.report(current.item.id, fields); };

  function hello() {
    frame?.contentWindow?.postMessage(LISTENING, YT_ORIGIN);
    for (const event of ['onStateChange', 'onError']) send('addEventListener', event);
    volume();
  }

  const loudness = $derived(media && current ? media.loudness(current.channel) : 0);
  function volume() { send('setVolume', Math.round(loudness * 100)); send(loudness ? 'unMute' : 'mute'); }
  $effect(() => { void loudness; if (src) volume(); });

  function tick() {
    if (!src || !current || !media) return;
    const now = performance.now();
    const { status } = current;
    const target = media.position(current.channel);
    const fresh = current.item.id !== item;
    if (document.activeElement === frame) touchedAt = now;
    const touched = now - touchedAt < 5000;
    const strange = matched && shown !== video && (touched || now - strangeSince > AD_TIME);
    if (video !== loaded || (fresh && failed) || strange) {
      // The next title in the same frame: no new load, and browsers let it play on. The same
      // video queued again gets another try after it failed, and a video someone picked inside
      // YouTube's player gives way to the channel's. Without a click it is an ad, which ends by itself.
      if (strange) frame?.blur();
      item = current.item.id;
      forget(video);
      send('loadVideoById', { videoId: video, startSeconds: target });
      return;
    }
    if (fresh) { item = current.item.id; reportedLength = 0; }
    if (failed || (shown && shown !== video)) return;
    // The first message can be lost when the frame was not ready for it
    if (!shown) {
      // No answer at all: an add-on, a filter or the network keeps YouTube away
      if (now - askedAt > NO_ANSWER) return fail();
      if (now - lastPush > 1000) { lastPush = now; hello(); }
      return;
    }

    const actual = playState === YT.playing ? at + (now - atTime) / 1000 : at;
    const known = current.item.duration ?? 0, runs = now - movedAt < 1000 && now - leaptAt > 1000;
    if (length && !live && lengthCounts(length, known, playState, now - lengthSince, now - movedAt < 1000) && Math.abs(length - known) > 1 && reportedLength !== length) { reportedLength = length; report({ duration: length }); }
    if (live && !current.item.live && reportedLength !== -1) { reportedLength = -1; report({ live: true }); }

    if (status === 'paused') {
      if (!held) { held = true; still = !runs; }
      loadingSince = 0;
      if (playState === YT.playing || playState === YT.buffering) send('pauseVideo');
      else if (!live && !still && Math.abs(target - at) > 1 && now - lastPush > 2000) { lastPush = now; send('seekTo', target, true); }
      return;
    }
    if (playState !== YT.playing) {
      // Without a known length the end is news to the media server, which then goes on
      const over = !live && (known ? target >= known - 1 : playState === YT.ended && now - stateSince < 5000);
      const waited = now - stateSince;
      if (playState === YT.buffering) {
        // Paused while it loaded, it stays silent about it; and sometimes no more data comes at all
        loadingSince ||= now;
        if (now - loadingSince > AD_TIME) return fail();
        if (waited > STUCK && !retried) retry();
        else if (waited > 3000 && now - lastPush > 3000) { lastPush = now; send('playVideo'); }
      } else if (!over && waited > 700 && now - lastPush > 1500) {
        // Paused by nobody we know of: probably an ad
        if (playState === YT.paused && played && !held && !touched && waited < AD_TIME) return;
        lastPush = now;
        if (touched) { frame?.blur(); touchedAt = -Infinity; held = true; still = false; }
        // Paused with YouTube's own controls, which are only this person's: back to where the others are
        if (playState === YT.paused && live) send('seekTo', LIVE_EDGE, true);
        else if (playState === YT.paused && !still && Math.abs(target - at) > 0.5) { follower.reset(); send('seekTo', target, true); }
        send('playVideo');
      }
      return;
    }
    // It says it plays but its time stands still, or has just leapt somewhere: an ad, or it loads
    if (!runs && now - movedAt < AD_TIME) return;
    if (live) {
      if (status === 'buffering') report({ ready: true });
      if (!atLive && now - lastPush > 5000) { lastPush = now; send('seekTo', LIVE_EDGE, true); }
      return;
    }
    if (status === 'buffering') {
      // The clock starts with the first player that is there
      const to = follower.step(target, actual, now, false);
      if (to != null) send('seekTo', to, true);
      else if (Math.abs(actual - target) < 3 && now - lastReady > 700) { lastReady = now; report({ ready: true }); }
      return;
    }
    const to = follower.step(target, actual, now);
    if (to != null) send('seekTo', to, true);
  }
  $effect(() => {
    if (!src) return;
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  });

  // Over the stage's free place, or in the corner
  let docked = $state(true);
  let unseen = $state(false);
  $effect(() => {
    if (!src || !box) return;
    const node = box;
    let last = '', id = 0;
    const place = () => {
      id = requestAnimationFrame(place);
      const inApp = !sessions.homeShown && media === sessions.active?.media;
      const slot = inApp ? ui.youtubeSlot : null;
      const r = slot?.isConnected ? slot.getBoundingClientRect() : null;
      const free = r && r.width >= 200 && r.height > 0 ? r : null;
      const hide = playerPlugins.unseen && (!!media?.hidden || (inApp && !free));
      const key = free ? [free.left, free.top, free.width, free.height].join() : hide ? 'hidden' : 'dock';
      if (key === last) return;
      last = key;
      docked = !free;
      unseen = !free && hide;
      node.style.cssText = free ? `left:${free.left}px;top:${free.top}px;width:${free.width}px;height:${free.height}px` : '';
    };
    place();
    return () => cancelAnimationFrame(id);
  });
  // A click in the frame takes the keyboard along; push to talk and shortcuts get it back once the pointer leaves
  $effect(() => {
    if (!src || !box) return;
    const node = box, back = () => { if (document.activeElement === frame) { touchedAt = performance.now(); frame?.blur(); } };
    node.addEventListener('mouseleave', back);
    return () => node.removeEventListener('mouseleave', back);
  });
  $effect(() => { ui.youtubeBox = src ? box ?? null : null; return () => { ui.youtubeBox = null; }; });
</script>

<svelte:window onmessage={message} />

{#if src}
  <section class="youtube" class:docked class:unseen inert={unseen} bind:this={box} aria-label={t('cm.youtubePlayer')}>
    {#if docked}
      <div class="bar">
        <span>{current?.item.title}</span>
        <button class="icon-btn" title={t('cm.leave')} aria-label={t('cm.leave')} onclick={() => media?.leave()}><Icon name="x" size={14} /></button>
      </div>
    {/if}
    <iframe bind:this={frame} {src} name={PLAYER_FRAME} onload={hello} title={current?.item.title ?? 'YouTube'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe>
  </section>
{/if}

<style>
  /* Under drawers, menus and dialogs, which start at 15 */
  .youtube { position: fixed; z-index: 13; display: flex; flex-direction: column; background: #000; }
  .docked { z-index: 14; right: 16px; bottom: 96px; width: 356px; height: 232px; max-width: calc(100vw - 32px); border: 1px solid var(--line-strong); }
  .unseen { opacity: 0; pointer-events: none; z-index: -1; }
  .bar { flex: none; display: flex; align-items: center; height: 30px; padding: 0 2px 0 8px; font-size: 12px; color: var(--text-dim); background: var(--bg-1); }
  .bar span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar .icon-btn { width: 26px; height: 26px; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; }
</style>
