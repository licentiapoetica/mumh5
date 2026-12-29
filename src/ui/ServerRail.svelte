<script lang="ts">
  import Icon from './Icon.svelte';
  import ServerTip from './ServerTip.svelte';
  import { serverInitials as initials, store } from '../lib/settings.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { menu } from '../lib/menu.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { railMenu, tileStyle, serverState as stateOf, serverUnread as unreadOf } from '../lib/server-menu.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { build, updates } from '../lib/updates.svelte.ts';
  import { reasonText } from '../lib/error-text.ts';

  // canHide: false in the phone drawer, which opens and closes by itself
  let { onadd, onsettings, onbrowse, canHide = true }:
    { onadd: () => void; onsettings: () => void; onbrowse: () => void; canHide?: boolean } = $props();

  // The home screen over a connected server takes the marker from that server's tile
  const homeOver = $derived(sessions.homeShown && sessions.active.status !== 'idle');

  function hide() {
    store.settings.railHidden = true;
    store.saveSettings();
  }

  // The update button's name, short: also what screen readers say
  const updateTitle = $derived(updates.available ? t('rail.update') : updates.checking ? t('rail.checking') : t('rail.checkUpdates'));

  // Its tooltip says how the last check went and what a click does. Like the servers' tooltips it
  // shows whether or not hints are on, since nothing else on screen says it, and these buttons
  // have no title attribute so the two never show together.
  const tipStatus = $derived.by(() => {
    const install = updates.install;
    if (install.phase === 'downloading') return t('update.downloading', { percent: install.percent });
    if (updates.checking) return t('about.checking');
    if (install.phase === 'ready') {
      const ready = updates.outdated ? t('update.outdated') : t('update.ready');
      return updates.error ? `${ready} ${t('about.checkFailed', { error: reasonText(updates.error) })}` : ready;
    }
    if (install.phase === 'error' && updates.info?.newer) return t('update.failed', { error: install.error });
    if (updates.info?.newer) {
      const newer = tn('about.newer', updates.info.changes);
      return updates.error ? `${newer} ${t('about.checkFailed', { error: reasonText(updates.error) })}` : newer;
    }
    if (updates.error) return t('about.checkFailed', { error: reasonText(updates.error) });
    if (updates.info) return updates.lastCheck ? t('about.upToDateAt', { time: new Date(updates.lastCheck).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }) : t('about.upToDate');
    return t('about.notChecked');
  });
  const tipAction = $derived(updates.available ? t('rail.tipShowCheck') : updates.checking ? '' : t('rail.tipCheck'));

  const tipId = $props.id();
  let tipFor = $state<HTMLElement | null>(null);
  let tipServerId = $state<string | null>(null); // null: the update button's
  const tipServer = $derived(store.servers.find(s => s.id === tipServerId));
  let tipW = $state(0), tipH = $state(0);
  let tipPos = $state({ x: 0, y: 0 });
  let tipTimer: ReturnType<typeof setTimeout> | undefined;

  function showTip(button: HTMLElement, delay: number, server: string | null = null) {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => { tipFor = button; tipServerId = server; }, delay);
  }
  function hideTip() {
    clearTimeout(tipTimer);
    tipFor = null;
  }
  // Keyboard focus only: a tap focuses the button too, and its result shows in the bar
  function focusTip(e: FocusEvent, server: string | null = null) {
    const button = e.currentTarget as HTMLElement;
    if (button.matches(':focus-visible')) showTip(button, 0, server);
  }

  // Right of the button, centred on it, inside the window; again when its text changes its size
  $effect(() => {
    if (!tipFor) return;
    const r = tipFor.getBoundingClientRect(), view = tipFor.ownerDocument.defaultView ?? window;
    const w = tipW, h = tipH, gap = 8, edge = 8;
    const x = Math.min(r.right + gap, view.innerWidth - w - edge);
    const y = Math.max(edge, Math.min(r.top + r.height / 2 - h / 2, view.innerHeight - h - edge));
    tipPos = { x, y };
  });
  $effect(() => {
    if (!tipFor) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hideTip(); };
    // Only a scroll of the list moves the button away; other parts of the app scroll by themselves
    const list = tipFor.closest('.rail');
    window.addEventListener('keydown', key);
    list?.addEventListener('scroll', hideTip);
    return () => {
      window.removeEventListener('keydown', key);
      list?.removeEventListener('scroll', hideTip);
    };
  });
  $effect(() => () => clearTimeout(tipTimer));

  // Moved to body: the rail scrolls and clips, and sits in a sliding drawer on phones
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  // Drag and drop reordering
  let dragging = $state<string | null>(null);
  let dropIndex = $state<number | null>(null);

  function onDragOver(e: DragEvent, i: number) {
    if (!dragging) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dropIndex = e.clientY < r.top + r.height / 2 ? i : i + 1;
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    if (dragging && dropIndex !== null) {
      const from = store.servers.findIndex(s => s.id === dragging);
      store.moveServer(dragging, dropIndex > from ? dropIndex - 1 : dropIndex);
    }
    dragging = null;
    dropIndex = null;
  }

  // A double click on the collapsed button opens the list under the pointer. Its second click
  // lands on whatever tile appeared there and must not switch servers or close the list again.
  let firstClickHere = false;
  function guardClick(e: MouseEvent) {
    if (e.detail <= 1) firstClickHere = true;
    else if (!firstClickHere) { e.preventDefault(); e.stopPropagation(); }
  }
</script>

<nav class="rail" aria-label={t('home.servers')} onclickcapture={guardClick} ondrop={onDrop} ondragover={e => { if (dragging) e.preventDefault(); }}>
  {#each store.servers as s, i (s.id)}
    {@const state = stateOf(s.id)}
    {@const unread = unreadOf(s.id)}
    {#if dropIndex === i && dragging}<div class="drop-line"></div>{/if}
    <button class="tile" class:active={sessions.activeId === s.id && !homeOver} class:live={state === 'connected'}
      class:connecting={state === 'connecting'} class:voice={sessions.voiceId === s.id && state === 'connected'}
      class:dragged={dragging === s.id} style={tileStyle(s.color)}
      aria-label="{s.label} ({s.host}){state === 'connected' ? `, ${sessions.voiceId === s.id ? t('rail.voice') : t('home.connected')}` : ''}{unread ? `, ${t('rail.unread', { n: unread })}` : ''}"
      aria-describedby={tipFor && tipServerId === s.id ? tipId : undefined}
      onpointerenter={e => { if (e.pointerType !== 'touch') showTip(e.currentTarget, 0, s.id); }} onpointerleave={hideTip}
      onpointerdown={hideTip} onfocus={e => focusTip(e, s.id)} onblur={hideTip}
      draggable="true"
      ondragstart={e => { hideTip(); dragging = s.id; e.dataTransfer?.setData('text/plain', s.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; }}
      ondragend={() => { dragging = null; dropIndex = null; }}
      ondragover={e => onDragOver(e, i)}
      onclick={() => sessions.open(s)}
      ondblclick={() => { if (canHide && firstClickHere) hide(); }}
      oncontextmenu={e => { hideTip(); menu.show(e, railMenu(s, i, e.currentTarget)); }}>
      {#if s.icon}<img class="icon" src={s.icon} alt="" draggable="false" />{:else}{initials(s.label)}{/if}
      {#if unread}<span class="unread">{unread > 99 ? '99+' : unread}</span>{/if}
    </button>
  {/each}
  {#if dropIndex === store.servers.length && dragging}<div class="drop-line"></div>{/if}
  <button class="tile add" title={t('home.addServer')} onclick={onadd}><Icon name="plus" size={18} /></button>
  <!-- The public list and its pings need the desktop app -->
  {#if desktop}<button class="tile add" title={t('home.browsePublic')} onclick={onbrowse}><Icon name="globe" size={18} /></button>{/if}
  <div class="spacer"></div>
  {#if sessions.active.status !== 'idle'}
    {@const label = sessions.homeShown ? t('rail.back') : t('rail.home')}
    <button class="tile ghost" class:active={homeOver} title={label} aria-label={label} aria-pressed={homeOver} onclick={() => (sessions.homeShown = !sessions.homeShown)}><Icon name="home" size={18} /></button>
  {/if}
  {#if canHide}<button class="tile ghost" title={t('rail.hide')} aria-label={t('rail.hide')} onclick={hide}><Icon name="sidebar" size={18} /></button>{/if}
  {#if updates.inRail}
    <button class="tile ghost update" class:new={updates.available} class:checking={updates.checking} aria-label={updateTitle}
      aria-describedby={tipFor && !tipServerId ? tipId : undefined}
      onpointerenter={e => { if (e.pointerType !== 'touch') showTip(e.currentTarget, 400); }} onpointerleave={hideTip}
      onfocus={focusTip} onblur={hideTip}
      onclick={() => void updates.reveal()}><Icon name={updates.available && !updates.checking ? 'download' : 'refresh'} size={18} /></button>
  {/if}
  <button class="tile ghost" title={t('settings.title')} onclick={onsettings}><Icon name="settings" size={18} /></button>
</nav>
{#if tipFor && (!tipServerId || tipServer)}
  <div class="rail-tip" id={tipId} role="tooltip" bind:offsetWidth={tipW} bind:offsetHeight={tipH} use:portal style:left="{tipPos.x}px" style:top="{tipPos.y}px">
    {#if tipServer}<ServerTip server={tipServer} />{:else}
    <div class="tip-head">mumh5 {build.version}{#if build.commit}, {t('about.build')} <code>{build.commit.slice(0, 7)}</code>{/if}</div>
    <div class="tip-status">{tipStatus}</div>
    {#if tipAction}<div class="tip-action">{tipAction}</div>{/if}
    {/if}
  </div>
{/if}

<style>
  /* The server you are talking on leads the list, wherever it sits in your own order */
  .tile.voice { order: -1; }
  /* The first tile sits exactly where ServerButton sits while the list is hidden */
  .rail {
    width: var(--rail-w); flex: none; background: var(--bg-0); display: flex; flex-direction: column;
    align-items: center; gap: 8px; padding: 8px 0; overflow-y: auto;
  }
  .tile {
    position: relative; width: 36px; height: 36px; flex: none; display: flex; align-items: center; justify-content: center;
    background: var(--bg-3); font-weight: 650; font-size: 12px; letter-spacing: 0.02em; transition: background 120ms var(--ease), color 120ms var(--ease);
  }
  .tile:hover { background: var(--accent); color: var(--accent-text); }
  .tile.active { background: var(--accent); color: var(--accent-text); }
  .tile.active::before {
    content: ''; position: absolute; left: -8px; top: 8px; bottom: 8px; width: 3px; background: var(--text);
  }
  .tile.dragged { opacity: 0.4; }
  .icon { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
  /* Connection state: grey square while connecting, green once connected */
  .tile.live::after, .tile.connecting::after {
    content: ''; position: absolute; right: -2px; bottom: -2px; width: 9px; height: 9px;
    background: var(--speaking); border: 2px solid var(--bg-0);
  }
  .tile.connecting::after { background: var(--text-faint); }
  .unread {
    position: absolute; right: -5px; top: -5px; min-width: 18px; padding: 0 3px; line-height: 14px; text-align: center;
    font-size: 10px; font-weight: 700; letter-spacing: 0; background: var(--danger); color: #fff; border: 2px solid var(--bg-0);
  }
  .drop-line { width: 36px; height: 3px; flex: none; background: var(--accent); margin: -5px 0; }
  .add { color: var(--speaking); background: var(--bg-2); }
  .add:hover { background: var(--speaking); color: var(--bg-0); }
  .ghost { background: transparent; color: var(--text-dim); }
  .ghost:hover { background: var(--bg-3); color: var(--text); }
  .tile.ghost.active:hover { background: var(--accent); color: var(--accent-text); }
  .spacer { flex: 1; }
  .update.new { color: var(--accent); }
  .update.new::after {
    content: ''; position: absolute; right: 3px; top: 3px; width: 8px; height: 8px;
    background: var(--accent); border: 2px solid var(--bg-0);
  }
  .update.checking :global(svg) { animation: spin 900ms linear infinite; }
  .rail-tip {
    position: fixed; z-index: 1000; width: max-content; max-width: min(340px, calc(100vw - 16px)); padding: 8px 10px; pointer-events: none;
    font-size: 13px; line-height: 1.4; color: var(--text); background: var(--bg-1); border: 1px solid var(--line-strong);
  }
  .tip-head { font-size: 12px; color: var(--text-faint); margin-bottom: 3px; }
  .tip-action { color: var(--text-dim); margin-top: 2px; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .update.checking :global(svg) { animation: none; } }
</style>
