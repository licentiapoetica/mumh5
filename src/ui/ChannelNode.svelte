<script lang="ts">
  import UserSelectMark from './UserSelectMark.svelte';
  import Icon from './Icon.svelte';
  import Avatar from './Avatar.svelte';
  import RoleBadges from './RoleBadges.svelte';
  import ChannelNode from './ChannelNode.svelte';
  import LinkCard from './LinkCard.svelte';
  import ListenerTip from './ListenerTip.svelte';
  import ChannelMedia from './ChannelMedia.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { menu } from '../lib/menu.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { channelMenu, userMenu, openProfile, voiceMark, hasDescription, toggleDescription } from '../lib/actions.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { studio } from '../lib/theme-studio.svelte.ts';
  import { drag } from '../lib/drag.svelte.ts';
  import { selectUser, selectHint, selectHintMid } from '../lib/user-selection.svelte.ts';
  import { sounds } from '../lib/audio/sounds.svelte.ts';
  import { renderIncoming } from '../lib/html.ts';
  import { share } from '../lib/share.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import type { Channel } from '../core/client.ts';
  import { stripMark } from '../core/text-signal.ts';
  import { stripProfileMarks } from '../core/banner.ts';
  import { planMove } from '../core/channel-order.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';

  let { channel, depth = 0, last = true, onnavigate }: { channel: Channel; depth?: number; last?: boolean; onnavigate: () => void } = $props();

  const users = $derived(session.usersIn(channel.id));
  const listeners = $derived(session.listenersOf(channel.id));
  const children = $derived(session.childrenOf(channel.id));
  const filled = $derived(children.length > 0 || users.length > 0 || listeners.length > 0);
  const expanded = $derived(session.isExpanded(channel.id));
  const here = $derived(session.self?.channelId === channel.id);
  // Read and written without joining: a click opens its chat
  const isText = $derived(session.isText(channel.id));
  // Without a tab strip the tree is the only place that shows which text channel is open
  const viewing = $derived(isText && !ui.chatTabs && session.view === `ch:${channel.id}`);
  const selected = $derived(!isText && session.selectedChannel === channel.id);
  const unread = $derived(session.unread[`ch:${channel.id}`] ?? 0);
  const total = $derived(session.subtreeUserCount(channel.id));
  // Links: a mark on channels linked to yours (your voice reaches them) and, fainter, on other linked ones
  const link = $derived(session.linkState(channel.id));
  const linkTitle = $derived.by(() => {
    if (link.kind === 'none') return '';
    if (link.kind === 'yours') return link.heard === false ? t('links.yoursMuted') : t('links.yours');
    const names = session.linkedGroup(channel.id).map(id => session.channel(id)?.name || t('userBar.root')).join(', ');
    return link.kind === 'here' ? t('links.here', { names }) : t('links.other', { names });
  });
  // Lit while the pointer is on the link mark, or its card is open, of a channel in the same group
  const linkLit = $derived(ui.linkFocus != null && (ui.linkFocus === channel.id || session.linkedGroup(ui.linkFocus).includes(channel.id)));
  // The card that lists the linked channels: opens when the pointer rests on the mark, stays open on a click
  let linkCard = $state<'hover' | 'pinned' | null>(null);
  let linkEl = $state<HTMLElement>();
  let linkTimer: ReturnType<typeof setTimeout> | undefined;
  function showLinkCard(how: 'hover' | 'pinned' | null) {
    clearTimeout(linkTimer);
    linkCard = how;
    if (how) { clearTimeout(hoverTimer); preview = null; ui.linkFocus = channel.id; }
    else if (ui.linkFocus === channel.id) ui.linkFocus = null;
  }
  function enterLink() {
    ui.linkFocus = channel.id;
    clearTimeout(linkTimer);
    if (!linkCard) linkTimer = setTimeout(() => showLinkCard('hover'), 350);
  }
  // Short grace period, so the pointer can move from the mark into the card
  function leaveLink() {
    clearTimeout(linkTimer);
    if (linkCard === 'pinned') return;
    if (!linkCard) { if (ui.linkFocus === channel.id) ui.linkFocus = null; return; }
    linkTimer = setTimeout(() => showLinkCard(null), 250);
  }
  $effect(() => { if (link.kind === 'none' && linkCard) showLinkCard(null); });
  $effect(() => () => { clearTimeout(linkTimer); if (ui.linkFocus === channel.id) ui.linkFocus = null; });

  // Resting on a channel that has a description for 1 second opens a quick preview next to its row;
  // the marker, Space or the menu pin it there until a click elsewhere or Escape
  const described = $derived(hasDescription(channel));
  const pinned = $derived(ui.pinnedChannel === channel.id);
  const descriptionHtml = $derived(channel.description ? renderIncoming(stripMark(channel.description), store.trustedHosts).html : '');
  let preview = $state<{ x: number; y: number } | null>(null);
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  // Where the pointer is while it rests on the row; the preview opens there
  let pointer = { x: 0, y: 0 };
  function trackPointer(e: MouseEvent) {
    pointer = { x: e.clientX, y: e.clientY };
  }
  function hoverRow(e: MouseEvent) {
    if (!described || pinned) return;
    trackPointer(e);
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      // Not while something is dragged, and not when the row moved away in the meantime
      if (drag.item || linkCard || !rowEl?.matches(':hover')) return;
      // Long descriptions are only announced by hash; the text is fetched now
      session.loadDescription(channel.id);
      // Just below and right of the pointer, kept inside the window
      preview = { x: Math.max(8, Math.min(pointer.x + 12, window.innerWidth - 348)), y: Math.max(8, Math.min(pointer.y + 12, window.innerHeight - 340)) };
    }, 1000);
  }
  // Short grace period, so the pointer can move from the row into the preview
  function leaveRow() {
    clearTimeout(hoverTimer);
    // An image opened from the preview covers it; the preview stays underneath
    hoverTimer = setTimeout(() => { if (!ui.image) preview = null; }, 250);
  }
  // A row that moves away under the pointer (after a drop) never reports the pointer leaving,
  // so an open preview also watches where the pointer is
  let rowEl = $state<HTMLElement>();
  $effect(() => {
    if (!preview) return;
    let away: ReturnType<typeof setTimeout> | undefined;
    const inside = () => !!rowEl?.matches(':hover') || !!popEl?.matches(':hover') || !!ui.image;
    const check = () => {
      if (inside()) { clearTimeout(away); away = undefined; }
      else away ??= setTimeout(() => { away = undefined; if (!inside()) preview = null; }, 300);
    };
    window.addEventListener('mousemove', check);
    return () => { window.removeEventListener('mousemove', check); clearTimeout(away); };
  });
  // Back from the image: the preview stays while the pointer is on it, and goes when it is not
  let popEl = $state<HTMLElement>();
  let hadImage = false;
  $effect(() => {
    const open = !!ui.image;
    if (hadImage && !open && preview && !popEl?.matches(':hover')) {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => { if (!popEl?.matches(':hover')) preview = null; }, 1500);
    }
    hadImage = open;
  });
  // A pinned description sits beside the channel list at its row. Where the window has no room
  // beside the list (stacked, where it is as wide as the window, and phones) it hangs under the
  // marker and ends at it, or sits above the row near the bottom. It follows the row on scroll.
  let markEl = $state<HTMLElement>();
  let pinAt = $state<{ x: number; y: number } | null>(null);
  function placePin() {
    const row = rowEl?.getBoundingClientRect();
    if (!row) return;
    const mark = markEl?.getBoundingClientRect() ?? row;
    const w = popEl?.offsetWidth || 340, h = popEl?.offsetHeight || 320, gap = 8;
    const W = window.innerWidth, H = window.innerHeight;
    if (row.right + gap + w + gap <= W) {
      pinAt = { x: row.right + gap, y: Math.max(gap, Math.min(row.top, H - h - gap)) };
      return;
    }
    const below = row.bottom + 4;
    pinAt = {
      x: Math.max(gap, Math.min(mark.right - w, W - w - gap)),
      y: below + h <= H - gap ? below : Math.max(gap, row.top - 4 - h)
    };
  }
  $effect(() => {
    if (!pinned) return;
    clearTimeout(hoverTimer);
    preview = null;
    placePin();
    // Not while an image from it is shown large: closing that is a click elsewhere too
    const away = (e: PointerEvent) => {
      const at = e.target as Node;
      if (ui.image || popEl?.contains(at) || markEl?.contains(at)) return;
      ui.pinnedChannel = null;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || ui.image) return;
      e.preventDefault();
      e.stopPropagation();
      ui.pinnedChannel = null;
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('scroll', placePin, true);
    window.addEventListener('resize', placePin);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('scroll', placePin, true);
      window.removeEventListener('resize', placePin);
    };
  });
  // A row that goes away (collapsed parent, channel removed, other server) takes its pin along
  $effect(() => () => { if (ui.pinnedChannel === channel.id) ui.pinnedChannel = null; });

  // The listener whose tooltip shows, by session, and their row
  let tipFor = $state<number | null>(null);
  let tipEl = $state<HTMLElement>();
  function showTip(el: HTMLElement, who: number) { tipEl = el; tipFor = who; }
  function hideTip(who: number) { if (tipFor === who) tipFor = null; }

  // Under the body: inside the channel list, the chat next to it would paint over the preview
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  // Single click previews, double click acts. The single action waits briefly so a
  // double click does not also flash the preview.
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clickOrDouble(single: (el: HTMLElement) => void, double: () => void) {
    return {
      onclick: (e: MouseEvent) => {
        const el = e.currentTarget as HTMLElement;
        const selection = session.selectedUsers;
        clearTimeout(timer);
        // Your own channel's chat returns at once: a double click there only picks the same chat again
        if (here && session.view !== `ch:${channel.id}`) { session.selectedChannel = channel.id; session.selectView(`ch:${channel.id}`); onnavigate(); return; }
        timer = setTimeout(() => { if (selection === session.selectedUsers) single(el); }, 220);
      },
      ondblclick: () => { clearTimeout(timer); double(); }
    };
  }

  // Drop a person to move them here. A channel dropped on the middle of a row becomes a
  // subchannel; dropped on the upper or lower third it goes in front of or behind this one.
  type Zone = 'before' | 'after' | 'into';
  let zone = $state<Zone | null>(null);
  const dragging = $derived(drag.item?.kind === 'channel' && drag.item.id === channel.id);
  const open = $derived(expanded && filled);
  const lines = $derived(store.settings.treeLines);

  function intoAllowed(): boolean {
    const d = drag.item;
    if (!d) return false;
    if (d.kind === 'user') return d.serverId === session.server?.id && !isText && d.ids.some(id => {
      const user = session.user(id);
      return user && user.channelId !== channel.id;
    });
    return d.id !== channel.id && channel.id !== session.channel(d.id)?.parent && !session.isInside(channel.id, d.id);
  }

  function zoneAt(e: DragEvent, row: HTMLElement): Zone | null {
    const d = drag.item;
    if (!d) return null;
    const into = intoAllowed();
    if (d.kind === 'user' || channel.id === 0) return into ? 'into' : null;
    if (d.id === channel.id || session.isInside(channel.id, d.id)) return null;
    const box = row.getBoundingClientRect();
    const y = (e.clientY - box.top) / box.height;
    if (y < 0.34) return 'before';
    if (y > 0.66) return 'after';
    if (into) return 'into';
    return y < 0.5 ? 'before' : 'after';
  }

  // Resting on a closed channel opens it, to reach the channels inside
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  function setZone(z: Zone | null) {
    if (z === zone) return;
    zone = z;
    clearTimeout(openTimer);
    if (z === 'into' && !expanded && children.length) openTimer = setTimeout(() => { if (zone === 'into' && !expanded) session.toggleExpanded(channel.id); }, 700);
  }

  function onDragOver(e: DragEvent, fixed?: Zone) {
    const z = fixed ? (intoAllowed() ? fixed : null) : zoneAt(e, e.currentTarget as HTMLElement);
    if (z) e.preventDefault();
    setZone(z);
  }

  // Leaving for an element inside the same target is not leaving
  function onDragLeave(e: DragEvent) {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setZone(null);
  }

  function onDrop(e: DragEvent, fixed?: Zone) {
    e.preventDefault();
    // Work out the target before clearing: it depends on the dragged item
    const d = drag.item;
    const z = fixed ? (intoAllowed() ? fixed : null) : zoneAt(e, e.currentTarget as HTMLElement);
    setZone(null);
    drag.item = null;
    const client = session.client;
    if (!d || !z || !client) return;
    if (d.kind === 'user') {
      session.moveUsers(d.ids, channel.id);
      return;
    }
    if (z === 'into') {
      client.updateChannel(d.id, { parent: channel.id });
    } else {
      const moved = session.channel(d.id);
      if (!moved || channel.parent == null) return;
      const rest = session.childrenOf(channel.parent).filter(c => c.id !== d.id);
      const plan = planMove(rest, moved, rest.findIndex(c => c.id === channel.id) + (z === 'after' ? 1 : 0));
      const own = plan.find(u => u.id === d.id);
      const reparent = moved.parent !== channel.parent;
      if (!reparent && !plan.length) return;
      if (reparent || own) client.updateChannel(d.id, { ...(reparent ? { parent: channel.parent } : {}), ...(own ? { position: own.position } : {}) });
      for (const u of plan) if (u.id !== d.id) client.updateChannel(u.id, { position: u.position });
    }
    sounds.play('channelMoved');
  }

  // A text channel opens its chat. A voice channel only has one while you are in it (Murmur sends
  // channel messages to the people inside), so a click on another one selects it and a double click
  // joins; a click on your own channel returns to its chat. The description is the marker, the menu or Space.
  const channelClicks = $derived(isText ? { onclick: () => { session.selectView(`ch:${channel.id}`); onnavigate(); } } : clickOrDouble(
    () => { session.selectedChannel = channel.id; },
    () => { session.joinChannel(channel.id); onnavigate(); }
  ));
  // The marker pins the description, again to close it
  function toggleInfo() {
    if (!isText) session.selectedChannel = channel.id;
    toggleDescription(channel.id);
  }
</script>

<!-- Behind an open channel is below its people and subchannels; the line is drawn there -->
<li class:after-end={zone === 'after' && open} style:--indent="{8 + depth * 14}px" style:--d={depth}>
  <div class="row channel" data-menu-row data-channel={channel.id} class:is-root={lines && channel.id === 0} class:here class:selected class:viewing class:dragging class:link-lit={linkLit} class:into={zone === 'into'} class:before={zone === 'before'} class:after={zone === 'after' && !open} class:target={zone === 'after' && open}
    style:padding-left="{8 + depth * 14}px"
    oncontextmenu={e => menu.show(e, channelMenu(channel))} role="presentation"
    ondragover={onDragOver}
    ondragleave={onDragLeave}
    ondrop={onDrop} bind:this={rowEl}
    onmouseenter={hoverRow} onmousemove={trackPointer} onmouseleave={leaveRow}>
    {#if lines && depth > 0}<span class="branch" class:end={last} class:leaf={!filled}></span>{/if}
    {#if lines && open}<span class="stem" class:from-root={channel.id === 0}></span>{/if}
    <!-- Root is always open, so it has a node like a root commit instead of a caret -->
    {#if channel.id !== 0 && filled}
      <button class="caret" class:collapsed={!expanded} onclick={() => session.toggleExpanded(channel.id)}
        aria-label={expanded ? t('tree.collapse') : t('tree.expand')} aria-expanded={expanded}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3l3 4 3-4" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
      </button>
    {:else if channel.id !== 0}
      <span class="caret"></span>
    {:else if lines}
      <span class="root-mark"><Icon name="root" size={15} /></span>
    {/if}
    <!-- The name is what people grab; a drag cannot start from a button inside a draggable element -->
    <button class="name" class:text={isText} title={isText ? t('tree.textHint') : channel.canEnter ? t('tree.joinHint') : t('tree.lockedHint')} {...channelClicks}
      draggable={channel.id !== 0}
      ondragstart={e => { clearTimeout(hoverTimer); preview = null; drag.item = { kind: 'channel', id: channel.id }; e.dataTransfer?.setData('text/plain', channel.name); }}
      ondragend={() => { drag.item = null; setZone(null); }}>
      {#if isText}<Icon name="hash" size={14} />{:else if !channel.canEnter}<Icon name="lock" size={14} />{/if}
      <span class="label">{channel.name || t('userBar.root')}</span>
      {#if link.kind !== 'none'}
        <!-- A button cannot sit inside the row's button -->
        <span class="link {link.kind}" class:muted={link.kind === 'yours' && link.heard === false} role="button" tabindex="0"
          aria-label={linkTitle} aria-expanded={linkCard === 'pinned'} bind:this={linkEl}
          onmouseenter={enterLink} onmouseleave={leaveLink}
          onclick={e => { e.stopPropagation(); clearTimeout(timer); showLinkCard(linkCard === 'pinned' ? null : 'pinned'); }}
          ondblclick={e => e.stopPropagation()}
          onkeydown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); showLinkCard(linkCard === 'pinned' ? null : 'pinned'); } }}><Icon name="link" size={13} /></span>
      {/if}
      {#if !expanded && total > 0}<span class="count" title={tn('tree.inside', total)}>{total}</span>{/if}
      {#if unread}<span class="badge">{unread}</span>{/if}
    </button>
    {#if described}
      <button class="desc" title={t('tree.showDescription')} aria-label={t('tree.showDescriptionOf', { name: channel.name || t('userBar.root') })}
        aria-expanded={pinned} bind:this={markEl} onclick={toggleInfo}><span></span></button>
    {/if}
  </div>
  {#snippet descBody()}
    <strong>{channel.name || t('userBar.root')}</strong>
    {#if descriptionHtml}<div class="html">{@html descriptionHtml}</div>
    {:else if channel.descriptionHash && !channel.description}<p>{t('channel.loadingDescription')}</p>
    {:else}<p>{t('panel.noChannelDescription')}</p>{/if}
  {/snippet}
  {#if pinned && pinAt}
    <div class="desc-pop" role="dialog" aria-label={channel.name || t('userBar.root')} use:portal bind:this={popEl} style:left="{pinAt.x}px" style:top="{pinAt.y}px">
      {@render descBody()}
    </div>
  {:else if preview}
    <div class="desc-pop" role="tooltip" use:portal bind:this={popEl} style:left="{preview.x}px" style:top="{preview.y}px"
      onmouseenter={() => clearTimeout(hoverTimer)} onmouseleave={leaveRow}>
      {@render descBody()}
    </div>
  {/if}

  {#if linkCard && linkEl}
    <LinkCard channelId={channel.id} title={linkTitle} anchor={linkEl} pinned={linkCard === 'pinned'} onclose={() => showLinkCard(null)}
      onenter={() => clearTimeout(linkTimer)} onleave={leaveLink} />
  {/if}

  <!-- The channel's media player, part of the channel; only with a media server that has one here -->
  {#if session.media.channels[channel.id] && (expanded || here)}
    <div class="media-row">
      <ChannelMedia id={channel.id} indent={24 + depth * 14} {here} />
      <!-- The line to the people and channels below passes this row -->
      {#if lines && open}<span class="trunk person"></span>{/if}
    </div>
  {/if}

  {#if (users.length || listeners.length) && expanded}
    <!-- The people under a channel belong to its drop target, so there is more to aim at -->
    <ul class="users" class:into={zone === 'into'} role="presentation"
      ondragover={e => onDragOver(e, 'into')} ondragleave={onDragLeave} ondrop={e => onDrop(e, 'into')}>
      {#each users as u, i (u.session)}
        {@const isSelf = u.session === session.self?.session}
        {@const mark = voiceMark(u)}
        {@const lastRow = i === users.length - 1 && !listeners.length && !children.length}
        {@const clicks = clickOrDouble(
          el => openProfile(u.session, el),
          () => { if (!isSelf) { session.selectView(`dm:${u.session}`); onnavigate(); } }
        )}
        <li>
          <button class="row user" data-menu-row class:self={isSelf} style:padding-left="{40 + depth * 14}px"
            draggable="true"
            use:selectUser={{ id: u.session, onselect: () => clearTimeout(timer) }}
            aria-pressed={session.selectedUsers.includes(u.session)}
            title={isSelf ? `${t('message.you')}. ${selectHint()}` : `${store.displayName(u)}. ${t('members.hint', { hint: selectHintMid() })}`} {...clicks}
            oncontextmenu={e => menu.show(e, userMenu(u))}>
            {#if lines}<span class="branch person" class:end={lastRow} class:marked={mark && store.settings.avatars !== 'spheres'} class:picking={session.selectingUsers}></span>{/if}
            <UserSelectMark id={u.session} left={22 + depth * 14} />
            <!-- The icon takes a sphere's place; beside a picture it sits in the indent, or behind the name while the checkbox is there. Names stay aligned either way -->
            {#if mark && store.settings.avatars === 'spheres'}
              <span class="state face" class:admin={mark.admin} title={mark.title}><Icon name={mark.icon} size={18} /></span>
            {:else}
              {#if mark && !session.selectingUsers}<span class="state voice" style:left="{24 + depth * 14}px" class:admin={mark.admin} title={mark.title}><Icon name={mark.icon} size={14} /></span>{/if}
              <Avatar name={store.displayName(u)} size={22} speaking={voice.talking[u.session] || (isSelf && voice.transmitting)} src={session.avatar(u.session)} />
            {/if}
            <span class="label" class:talking={studio.colorsTalkingName && (voice.talking[u.session] || (isSelf && voice.transmitting))} style:color={studio.colorsTalkingName && (voice.talking[u.session] || (isSelf && voice.transmitting)) ? undefined : session.roleColor(u)}>{store.displayName(u)}</span>
            <RoleBadges user={u} />{#if !session.isAdmin(u) && u.userId != null && !session.rolesFor(u).length}<span class="reg" title={t('audience.auth')}>R</span>{/if}
            {#if mark && session.selectingUsers && store.settings.avatars !== 'spheres'}<span class="state" class:admin={mark.admin} title={mark.title}><Icon name={mark.icon} size={14} /></span>{/if}
            {#if session.sharing[u.session]}
              {@const kind = session.sharing[u.session]}
              {#if isSelf}
                <span class="state sharing" title={kind === 'camera' ? t('share.yourCamera') : t('share.yourScreen')}><Icon name={kind} size={14} /></span>
              {:else if kind === 'screen' && !share.screenSupported(sessions.active)}
                <span class="state sharing" title={t('tree.sharingOff')}><Icon name={kind} size={14} /></span>
              {:else}
                <!-- A button cannot sit inside the row's button -->
                <span class="state sharing" role="button" tabindex="0" title={kind === 'camera' ? t('stage.sharingCamera') : t('stage.sharingScreen')} aria-label={kind === 'camera' ? t('stage.watchCameraOf', { name: store.displayName(u) }) : t('stage.watchScreenOf', { name: store.displayName(u) })}
                  onclick={e => { e.stopPropagation(); clearTimeout(timer); share.watch(sessions.active, u.session); }}
                  ondblclick={e => e.stopPropagation()}
                  onkeydown={e => { if (e.key === 'Enter') { e.stopPropagation(); share.watch(sessions.active, u.session); } }}><Icon name={kind} size={14} /></span>
              {/if}
            {/if}
            {#if u.comment ? stripProfileMarks(u.comment) : u.commentHash}<span class="state slot" title={t('tree.hasDescription')}><Icon name="message" size={12} /></span>{/if}
            {#if u.prioritySpeaker}<span class="state" title={t('profile.priority')}><Icon name="channel" size={14} /></span>{/if}
            {#if u.recording}<span class="rec" title={t('profile.recording')}>REC</span>{/if}
          </button>
          {#if lines && !lastRow}<span class="trunk person"></span>{/if}
        </li>
      {/each}
      <!-- They are in another channel, where they can be dragged and selected; here only the ear and a paler name -->
      {#each listeners as u, i (u.session)}
        {@const lastRow = i === listeners.length - 1 && !children.length}
        {@const listening = t('tree.listening', { name: store.displayName(u) })}
        <li>
          <button class="row user listener" data-menu-row style:padding-left="{40 + depth * 14}px"
            aria-label={listening}
            onpointerenter={e => { if (e.pointerType !== 'touch') showTip(e.currentTarget, u.session); }} onpointerleave={() => hideTip(u.session)}
            onfocus={e => { if (e.currentTarget.matches(':focus-visible')) showTip(e.currentTarget, u.session); }} onblur={() => hideTip(u.session)}
            onclick={e => { hideTip(u.session); openProfile(u.session, e.currentTarget); }}
            oncontextmenu={e => { hideTip(u.session); menu.show(e, userMenu(u)); }}>
            {#if lines}<span class="branch person" class:end={lastRow}></span>{/if}
            <span class="state ear"><Icon name="ear" size={16} /></span>
            <span class="label">{store.displayName(u)}</span>
          </button>
          {#if tipFor === u.session && tipEl}<ListenerTip text={listening} anchor={tipEl} onclose={() => hideTip(u.session)} />{/if}
          {#if lines && !lastRow}<span class="trunk person"></span>{/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if children.length && expanded}
    <ul>
      {#each children as c, i (c.id)}
        <ChannelNode channel={c} depth={depth + 1} last={i === children.length - 1} {onnavigate} />
      {/each}
    </ul>
  {/if}
  <!-- Last in the item, so it paints over the hover background of the rows it passes -->
  {#if lines && depth > 0 && !last}<span class="trunk"></span>{/if}
</li>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  li { position: relative; margin: 0; }
  .media-row { position: relative; }
  /* Tree lines. A channel's line runs under its caret; each item draws its piece of its parent's line */
  .branch, .stem, .trunk { position: absolute; pointer-events: none; border: 0 solid var(--line-strong); }
  .branch { top: 0; left: calc(1px + var(--d) * 14px); width: 8px; height: 50%; border-bottom-width: 1px; }
  .branch.leaf { width: 21px; }
  .branch.end { border-left-width: 1px; }
  .trunk { top: 0; bottom: 0; left: calc(1px + var(--d) * 14px); border-left-width: 1px; }
  .stem { top: calc(50% + 7px); bottom: 0; left: calc(15px + var(--d) * 14px); border-left-width: 1px; }
  .stem.from-root { top: calc(50% + 4px); }
  /* On the text's baseline, then raised to the middle of its capitals (half of Inter's cap height),
     so it follows the letters at every display scale. 15px wide puts its center on the 1px line */
  .row.is-root { align-items: baseline; }
  .root-mark { flex: none; display: inline-flex; position: relative; top: calc(7.5px - 0.364em); margin-right: -1px; color: var(--line-strong); }
  .branch.person, .trunk.person { left: calc(15px + var(--d) * 14px); }
  /* As long as a channel's line, so pictures start where channel names do */
  .branch.person { width: 21px; }
  /* Stops at the voice icon in the indent */
  .branch.person.marked { width: 9px; }
  /* Stops at the checkbox */
  .branch.person.picking { width: 7px; }
  .row { display: flex; align-items: center; gap: 4px; width: 100%; min-height: 30px; padding-right: 8px; color: var(--text-dim); transition: background 260ms var(--ease), color 260ms var(--ease); }
  /* A see-through tint of the accent, so the list's background shows through */
  .channel:hover, .user:hover { background: color-mix(in srgb, var(--accent) 9%, transparent); color: var(--text); transition-duration: 70ms; }
  .channel.selected { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text); }
  .channel.selected:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
  /* Drop targets: the whole row for "into", a line with a square end for "in front of" and "behind" */
  .channel { position: relative; }
  .channel.dragging { opacity: 0.4; }
  .channel.into { background: var(--accent); color: var(--accent-text); outline: 2px solid var(--accent-hover); outline-offset: -2px; }
  .channel.into .label { color: var(--accent-text); }
  .users.into { background: var(--bg-active); box-shadow: inset 3px 0 0 var(--accent); }
  .channel.before::before, .channel.after::before, li.after-end::before { content: ''; position: absolute; z-index: 2; left: var(--indent); right: 4px; height: 4px; background: var(--accent); pointer-events: none; }
  .channel.before::after, .channel.after::after, li.after-end::after { content: ''; position: absolute; z-index: 2; left: calc(var(--indent) - 4px); width: 12px; height: 12px; background: var(--accent); pointer-events: none; }
  .channel.before::before { top: -2px; }
  .channel.before::after { top: -6px; }
  .channel.after::before, li.after-end::before { bottom: -2px; }
  .channel.after::after, li.after-end::after { bottom: -6px; }
  .channel.before, .channel.after, .channel.target { background: var(--bg-hover); color: var(--text); }
  /* The group of the link mark under the pointer */
  .channel.link-lit { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text); }
  /* The padding is its hover area; the margin keeps the icon itself in place */
  .link { flex: none; display: inline-flex; padding: 3px; margin: 0 -3px; color: var(--text-faint); transition: background 100ms var(--ease); }
  .link:hover, .link[aria-expanded=true] { background: var(--bg-active); }
  .link.yours, .link.here { color: var(--accent-hover); }
  .link.muted { color: var(--warn); }
  .channel.viewing { box-shadow: inset 3px 0 0 var(--accent); }
  .channel.viewing .label { color: var(--text); font-weight: 600; }
  .channel.here .label { color: var(--text); font-weight: 600; }
  .caret { width: 14px; flex: none; display: inline-flex; justify-content: center; color: var(--text-faint); }
  button.caret { position: relative; }
  button.caret::after { content: ''; position: absolute; inset: -8px 0 -8px -10px; }
  .caret.collapsed svg { transform: rotate(-90deg); }
  .name { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; padding: 5px 0; text-align: left; color: inherit; font-weight: 500; user-select: none; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The same 14px column as the icons in the rows below; an even square stays on whole pixels */
  .desc { position: relative; flex: none; width: 14px; height: 20px; display: inline-flex; align-items: center; justify-content: center; }
  .desc::after { content: ''; position: absolute; inset: 0 -3px; }
  .desc span { width: 8px; height: 8px; background: var(--warn); outline: 2px solid transparent; outline-offset: 1px; transition: outline-color 100ms var(--ease); }
  .desc:hover span { outline-color: var(--warn); }
  .desc-pop { position: fixed; z-index: 40; width: 340px; max-width: calc(100vw - 16px); max-height: 320px; overflow: auto; padding: 12px 14px;
    background: var(--bg-1); border: 1px solid var(--line-strong); color: var(--text); font-size: 14px; }
  .desc-pop strong { display: block; margin-bottom: 6px; }
  .desc-pop p { margin: 0; color: var(--text-dim); }
  .desc-pop .html { overflow-wrap: anywhere; user-select: text; }
  .desc-pop .html :global(img) { max-width: 100%; }
  .count { flex: none; font-size: 11px; font-weight: 600; color: var(--text-dim); background: var(--bg-3); padding: 0 6px; line-height: 18px; }
  .badge { flex: none; min-width: 18px; text-align: center; background: var(--danger); color: #fff; font-size: 11px; font-weight: 700; padding: 0 5px; line-height: 18px; }
  .user { position: relative; gap: 8px; min-height: 28px; text-align: left; user-select: none; }
  /* Selected people look like a selected channel */
  .user[aria-pressed=true] { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text); }
  .user[aria-pressed=true]:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
  .state.voice { position: absolute; top: 50%; transform: translateY(-50%); }
  /* Your own name in bold, as in the desktop client */
  .user.self .label { color: var(--text); font-weight: 600; }
  .label.talking { color: var(--name-talking, var(--speaking)); }
  /* Your own name stays plain unless the theme chose a color for talking names */
  .user.self .label.talking { color: var(--name-talking, var(--text)); }
  .reg { flex: none; width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: var(--accent-hover); border: 1px solid var(--accent); }
  .state { color: var(--text-faint); display: inline-flex; }
  .state.admin { color: var(--danger); }
  .state.face { flex: none; width: 22px; height: 22px; align-items: center; justify-content: center; }
  .state.face:not(.admin) { color: var(--text); }
  .state.ear { flex: none; width: 22px; justify-content: center; }
  .listener:not(:hover) { color: var(--text-faint); }
  .listener .label { font-style: italic; }
  .state.slot { flex: none; width: 14px; justify-content: center; }
  /* The padding is its hover area; the margin keeps the icon itself in the column */
  .state.sharing { color: var(--speaking); padding: 3px; margin: 0 -3px; transition: background 100ms var(--ease); }
  .state.sharing[role=button]:hover { background: var(--bg-active); }
  .rec { font-size: 10px; font-weight: 700; color: var(--danger); border: 1px solid var(--danger); padding: 0 3px; }
</style>
