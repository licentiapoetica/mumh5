<script lang="ts">
  import { tick } from 'svelte';
  import CopyAddress from './CopyAddress.svelte';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import { clockTime } from '../core/clock-time.ts';
  import type { MediaItem, MediaLibrary } from '../core/media-signal.ts';
  import { mediaAdder } from '../lib/actions.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { mediaErrorText } from '../lib/media-server.svelte.ts';
  import { session, type Session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // Queue, library and playlists of a channel's media player. The media server keeps them; the
  // lists are fetched again whenever its numbers say that they changed.
  // source: the server, when it is not the one the app shows; ask: where its questions go
  let { id, onclose, source = session, ask = q => (ui.prompt = q) }: { id: number; onclose: () => void; source?: Session; ask?: (question: NonNullable<typeof ui.prompt>) => void } = $props();

  const media = $derived(source.media);
  const player = $derived(media.channels[id]);
  const may = $derived(player?.rights);
  let tab = $state<'queue' | 'library' | 'playlists'>('queue');
  let queue = $state<{ rev: number; items: MediaItem[] }>({ rev: -1, items: [] });
  let library = $state<MediaLibrary>({ rev: -1, items: [], playlists: [] });
  let error = $state('');
  let busy = $state(false);
  let url = $state('');
  let find = $state('');
  let favorites = $state(false);
  let open = $state('');
  let upload = $state<{ name: string; part: number; cancel: () => void } | null>(null);
  let picker = $state<HTMLInputElement>();
  let pinsOpen = $state(true);
  let queueList = $state<HTMLUListElement>();
  let body = $state<HTMLDivElement>();
  // Sorting: `list` is the playlist, or '' for the queue, `to` the row it goes in front of
  let drag = $state<{ list: string; item: string; to: number } | null>(null);
  // A move was sent, and the list with its new number is not here yet
  let sent = $state(false);

  $effect(() => { if (player && player.queueRev !== queue.rev) void load(() => media.queue(id).then(q => { queue = q; sent = false; })); });
  $effect(() => { if (player && player.libraryRev !== library.rev) void load(() => media.library(id).then(l => { library = l; sent = false; })); });

  // The last to play on top, so what was just added is in sight. Only `move` needs the play order.
  const rows = $derived([...queue.items].reverse());
  const currentAt = $derived(rows.findIndex(i => i.id === player?.item?.id));
  const pins = $derived(library.items.filter(i => i.favorite));

  // Once both lists are there, since the pins above move the queue down
  let revealed = false;
  $effect(() => {
    if (tab !== 'queue') { revealed = false; return; }
    if (revealed || queue.rev < 0 || library.rev < 0) return;
    revealed = true;
    queueList?.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  });

  async function load(get: () => Promise<unknown>) { try { await get(); } catch (e) { error = mediaErrorText(e); } }

  async function run(type: string, fields: object = {}): Promise<boolean> {
    error = '';
    busy = true;
    try {
      await media.request(id, type, fields);
      return true;
    }
    catch (e) { error = mediaErrorText(e); return false; }
    finally { busy = false; }
  }
  const control = (type: string, fields: object = {}) => run(type, { rev: player?.playRev, ...fields });

  /** In the order on the screen */
  const itemsOf = (list: string) => (list ? library.playlists.find(p => p.id === list)?.items : rows) ?? [];

  /** Shows the new order at once; the media server's own follows. */
  async function move(list: string, item: string, to: number) {
    const items = itemsOf(list), from = items.findIndex(i => i.id === item);
    if (sent || from < 0 || to < 0 || to >= items.length || to === from) return;
    const rev = list ? library.rev : queue.rev;
    const show = (order: MediaItem[]) => {
      const playlist = library.playlists.find(p => p.id === list);
      if (playlist) playlist.items = order;
      else if (!list) queue.items = [...order].reverse();
    };
    const before = [...items], after = items.filter(i => i.id !== item);
    after.splice(to, 0, items[from]);
    show(after);
    sent = true;
    error = '';
    try { await media.request(id, list ? 'playlist.move' : 'queue.move', { ...(list ? { playlist: list } : {}), item, to: list ? to : items.length - 1 - to, rev }); }
    catch (e) {
      error = mediaErrorText(e);
      sent = false;
      if ((list ? library.rev : queue.rev) === rev) show(before);
    }
  }

  // The rows stay where they are until the drop, so the grabbed handle keeps the pointer
  let pointer = 0;
  let place = () => {};
  function dragStart(e: PointerEvent, list: string, item: string) {
    if (e.button || sent || drag) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    // The player may be in a window of its own
    const view = grip.ownerDocument.defaultView ?? window;
    grip.setPointerCapture(e.pointerId);
    pointer = e.clientY;
    drag = { list, item, to: itemsOf(list).findIndex(i => i.id === item) };
    place = () => {
      if (!drag) return;
      const rows = [...grip.closest('ul')?.children ?? []].filter(r => (r as HTMLElement).dataset.list === list);
      const under = rows.findIndex(r => { const b = r.getBoundingClientRect(); return pointer < b.top + b.height / 2; });
      drag.to = under < 0 ? rows.length : under;
    };
    // Goes on while the pointer rests at an edge of a long list
    const follow = () => {
      if (!grip.isConnected) drag = null;
      if (!drag) { view.removeEventListener('keydown', cancelDrag, true); return; }
      if (body) {
        const b = body.getBoundingClientRect();
        body.scrollTop += pointer < b.top + 24 ? -8 : pointer > b.bottom - 24 ? 8 : 0;
      }
      place();
      view.requestAnimationFrame(follow);
    };
    view.addEventListener('keydown', cancelDrag, true);
    view.requestAnimationFrame(follow);
  }
  function dragMove(e: PointerEvent) { pointer = e.clientY; place(); }
  function drop() {
    if (!drag) return;
    place();
    const { list, item, to } = drag, from = itemsOf(list).findIndex(i => i.id === item);
    drag = null;
    void move(list, item, to > from ? to - 1 : to);
  }
  async function gripKey(e: KeyboardEvent, list: string, item: string) {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    void move(list, item, itemsOf(list).findIndex(i => i.id === item) + by);
    // A row that moved in the page lost its focus
    await tick();
    grip.focus();
  }
  function cancelDrag(e: KeyboardEvent) {
    if (!drag || e.key !== 'Escape') return;
    e.stopImmediatePropagation();
    drag = null;
  }
  /** Where the dragged row would go: nothing next to its own place. */
  function mark(list: string, n: number): 'before' | 'after' | undefined {
    if (drag?.list !== list) return undefined;
    const items = itemsOf(list), from = items.findIndex(i => i.id === drag!.item);
    if (drag.to === from || drag.to === from + 1) return undefined;
    return drag.to === n ? 'before' : drag.to === items.length && n === items.length - 1 ? 'after' : undefined;
  }

  const addon = $derived(media.addonFor(id, url));

  async function addUrl(where: 'play' | 'queue' | 'library') {
    const address = url.trim();
    if (!address) return;
    let what: object;
    error = '';
    busy = true;
    try { what = await media.source(id, address); }
    catch (e) { error = mediaErrorText(e); return; }
    finally { busy = false; }
    const ok = where === 'library' ? await run('library.add', what) : await run('queue.add', { ...what, play: where === 'play' });
    if (ok) url = '';
  }

  async function send(files: FileList | null) {
    for (const file of files ?? []) {
      error = '';
      const job = media.upload(id, file, part => { if (upload) upload.part = part; });
      upload = { name: file.name, part: 0, cancel: job.cancel };
      try { await job.done; } catch (e) { error = `${file.name}: ${mediaErrorText(e)}`; break; } finally { upload = null; }
    }
    if (picker) picker.value = '';
  }

  const shown = $derived(library.items.filter(i => (!favorites || i.favorite) && `${i.title} ${i.artist}`.toLowerCase().includes(find.trim().toLowerCase())));

  function rename(i: MediaItem) {
    ask({ title: t('cm.rename'), label: t('common.name'), confirm: t('common.save'), initial: i.title, maxlength: 200, onsubmit: title => { if (title.trim()) void run('library.edit', { item: i.id, title: title.trim() }); } });
  }
  function changeUrl(i: MediaItem) {
    ask({ title: t('cm.changeAddress'), label: t('common.address'), confirm: t('common.save'), initial: i.url ?? '', maxlength: 2048, onsubmit: v => { if (v.trim()) void run('library.edit', { item: i.id, url: v.trim() }); } });
  }
  function remove(i: MediaItem) {
    if (!i.file) { void run('library.remove', { item: i.id }); return; }
    ask({ title: t('common.deleteQuestion', { name: i.title }), label: '', confirm: t('common.delete'), danger: true, input: 'none', text: t('cm.deleteFile'), onsubmit: () => { void run('library.remove', { item: i.id }); } });
  }
  function newPlaylist(fromQueue: boolean) {
    ask({ title: t('cm.newPlaylist'), label: t('common.name'), confirm: t('common.save'), maxlength: 80, onsubmit: name => { if (name.trim()) void run('playlist.create', { name: name.trim(), fromQueue }); } });
  }
  function renamePlaylist(playlist: string, name: string) {
    ask({ title: t('cm.rename'), label: t('common.name'), confirm: t('common.save'), initial: name, maxlength: 80, onsubmit: v => { if (v.trim()) void run('playlist.rename', { playlist, name: v.trim() }); } });
  }
</script>

{#snippet grip(list: string, i: MediaItem)}
  <button class="grip" title={t('toolbar.drag')} aria-label={t('cm.moveNamed', { name: i.title })}
    onpointerdown={e => dragStart(e, list, i.id)} onpointermove={dragMove} onpointerup={drop} onpointercancel={() => (drag = null)}
    onkeydown={e => gripKey(e, list, i.id)}><Icon name="menu" size={14} /></button>
{/snippet}
{#snippet about(i: MediaItem, plays = false)}
  <span class="t"><span class="kind"><Icon name={i.kind === 'video' ? 'video' : i.live ? 'globe' : 'note'} size={13} /></span>{#if plays}<span class="go"><Icon name="play" size={13} /></span>{/if}{i.title}</span>
  <small>{[i.artist, i.live ? t('cm.live') : i.duration != null ? clockTime(i.duration) : '', i.by ? mediaAdder(i.by, source).text : ''].filter(Boolean).join(' · ')}</small>
{/snippet}
{#snippet names(i: MediaItem, play?: () => void)}
  <span class="names">
    <!-- Only as wide as its text: a click beside a small button must not change the title for everyone -->
    {#if play}<button class="plays" title={t('cm.playNamed', { name: i.title })} aria-label={t('cm.playNamed', { name: i.title })} disabled={busy} onclick={play}>{@render about(i, true)}</button>
    {:else}{@render about(i)}{/if}
  </span>
{/snippet}
{#snippet pin(i: MediaItem)}
  <button class="icon-btn" class:on={i.favorite} title={t('cm.pin')} aria-label={t('cm.pinNamed', { name: i.title })} aria-pressed={!!i.favorite} disabled={busy}
    onclick={() => run('library.edit', { item: i.id, favorite: !i.favorite })}><Icon name="star" size={15} /></button>
{/snippet}
{#snippet libraryNames(i: MediaItem)}
  {@render names(i, may?.queue && may.control ? () => run('queue.add', { media: i.id, play: true }) : undefined)}
{/snippet}
{#snippet fromLibrary(i: MediaItem)}
  {#if may?.queue}{@render tool('plus', t('cm.queueNamed', { name: i.title }), () => run('queue.add', { media: i.id }))}{/if}
{/snippet}
{#snippet tool(icon: string, label: string, action: () => void, off = false)}
  <button class="icon-btn" title={label} aria-label={label} disabled={off || busy} onclick={action}><Icon name={icon} size={15} /></button>
{/snippet}

<Modal title={t('cm.dialog', { name: source.channel(id)?.name || t('userBar.root') })} {onclose} bind:body width={680} height={600}>
  <div class="tabs" role="tablist">
    <button role="tab" aria-selected={tab === 'queue'} class:active={tab === 'queue'} onclick={() => (tab = 'queue')}>{t('cm.queue')}</button>
    <button role="tab" aria-selected={tab === 'library'} class:active={tab === 'library'} onclick={() => (tab = 'library')}>{t('cm.library')}</button>
    <button role="tab" aria-selected={tab === 'playlists'} class:active={tab === 'playlists'} onclick={() => (tab = 'playlists')}>{t('cm.playlists')}</button>
  </div>

  {#if may?.source && tab !== 'playlists'}
    {#if player?.allow.external}
      <form class="add" onsubmit={e => { e.preventDefault(); void addUrl(tab === 'library' ? 'library' : 'queue'); }}>
        <input bind:value={url} placeholder={media.sendsFiles ? t('cm.addressHint') : t('cm.addressHintRadio')} aria-label={t('cm.address')} autocomplete="off" inputmode="url" />
        {#if tab === 'library'}
          <button class="btn primary" disabled={busy || !url.trim()}>{t('common.add')}</button>
        {:else}
          <button class="btn" disabled={busy || !url.trim()}>{t('cm.toQueue')}</button>
          {#if may.control}<button class="btn primary" type="button" disabled={busy || !url.trim()} onclick={() => addUrl('play')}>{t('cm.playNow')}</button>{/if}
        {/if}
      </form>
      {#if addon}<p class="dim">{addon.hosts.length ? t('cm.addonFind', { name: addon.name, hosts: addon.hosts.join(', ') }) : t('cm.addonFindLocal', { name: addon.name })}</p>{/if}
    {/if}
    {#if tab === 'library' && media.sendsFiles}
      <div class="add">
        <input class="file" type="file" multiple accept="audio/*,video/*,.flac,.opus,.ogg,.m4a" bind:this={picker} aria-label={t('cm.upload')} onchange={e => send(e.currentTarget.files)} />
        <button class="btn" disabled={!!upload} onclick={() => picker?.click()}>{t('cm.upload')}</button>
        {#if upload}
          <progress max="1" value={upload.part} aria-label={upload.name}></progress>
          <button class="btn small" onclick={() => upload?.cancel()}>{t('common.cancel')}</button>
        {:else}<span class="dim">{t('cm.uploadHint', { n: media.uploadMb })}</span>{/if}
      </div>
    {/if}
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if busy}<p class="dim" role="status">{t('cm.working')}</p>{/if}

  {#if tab === 'queue'}
    {#if pins.length}
      <button class="heading" aria-expanded={pinsOpen} title={t('cm.pinnedHint')} onclick={() => (pinsOpen = !pinsOpen)}>
        <svg class="caret" class:collapsed={!pinsOpen} width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3l3 4 3-4" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>{t('cm.pinned')} ({pins.length})
      </button>
      {#if pinsOpen}
        <ul aria-label={t('cm.pinned')}>
          {#each pins as i (i.id)}
            <li>
              {@render libraryNames(i)}
              <CopyAddress item={i} onerror={text => (error = text)} />
              {#if may?.source}{@render pin(i)}{/if}
              {@render fromLibrary(i)}
            </li>
          {/each}
        </ul>
      {/if}
      <h3 class="heading">{t('cm.queue')}</h3>
    {/if}
    <ul bind:this={queueList} aria-label={t('cm.queue')}>
      {#each rows as i, n (i.id)}
        <li data-list="" data-drop={mark('', n)} class:current={n === currentAt} class:played={currentAt >= 0 && n > currentAt && !player?.shuffle} class:dragged={drag?.item === i.id && !drag.list}>
          {#if may?.queue}{@render grip('', i)}{/if}
          {@render names(i, may?.control ? () => control('jump', { item: i.id }) : undefined)}
          <CopyAddress item={i} onerror={text => (error = text)} />
          {#if may?.queue}
            {@render tool('x', t('cm.removeNamed', { name: i.title }), () => run('queue.remove', { item: i.id }))}
          {/if}
        </li>
      {:else}<li class="dim">{t('cm.queueEmpty')}</li>{/each}
    </ul>
    {#if may?.queue && queue.items.length}
      <div class="add">
        <button class="btn small" onclick={() => newPlaylist(true)}>{t('cm.saveQueue')}</button>
        <button class="btn small" onclick={() => run('queue.clear')}>{t('cm.clearQueue')}</button>
      </div>
    {/if}
  {:else if tab === 'library'}
    <div class="add">
      <input type="search" bind:value={find} placeholder={t('cm.search')} aria-label={t('cm.search')} />
      <label class="check"><input type="checkbox" bind:checked={favorites} /> {t('cm.pinnedOnly')}</label>
    </div>
    <ul class="library">
      {#each shown as i (i.id)}
        <li>
          {@render libraryNames(i)}
          <CopyAddress item={i} onerror={text => (error = text)} />
          {#if may?.source}{@render pin(i)}{/if}
          {@render fromLibrary(i)}
          {#if may?.queue}
            {#if library.playlists.length}
              <select class="to" aria-label={t('cm.toPlaylist')} title={t('cm.toPlaylist')} value="" disabled={busy}
                onchange={e => { void run('playlist.add', { playlist: e.currentTarget.value, media: i.id }); e.currentTarget.value = ''; }}>
                <option value="" disabled>{t('cm.toPlaylist')}</option>
                {#each library.playlists as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
              </select>
            {/if}
          {/if}
          {#if may?.source}
            {@render tool('pencil', t('cm.rename'), () => rename(i))}
            {#if i.url}{@render tool('link', t('cm.changeAddress'), () => changeUrl(i))}{/if}
            {@render tool('trash', t('cm.removeNamed', { name: i.title }), () => remove(i))}
          {/if}
        </li>
      {:else}<li class="dim">{t('cm.libraryEmpty')}</li>{/each}
    </ul>
  {:else}
    {#if may?.queue}<div class="add"><button class="btn small" onclick={() => newPlaylist(false)}>{t('cm.newPlaylist')}</button></div>{/if}
    <ul>
      {#each library.playlists as p (p.id)}
        <li>
          <button class="names" aria-expanded={open === p.id} onclick={() => (open = open === p.id ? '' : p.id)}><span class="t"><Icon name="list" size={13} />{p.name}</span><small>{t('cm.titles', { n: p.items.length })}</small></button>
          {#if may?.queue}
            {#if may.control}{@render tool('play', t('cm.playNamed', { name: p.name }), () => run('playlist.load', { playlist: p.id, replace: true, play: true }), !p.items.length)}{/if}
            {@render tool('plus', t('cm.queueNamed', { name: p.name }), () => run('playlist.load', { playlist: p.id }), !p.items.length)}
            {@render tool('pencil', t('cm.rename'), () => renamePlaylist(p.id, p.name))}
            {@render tool('trash', t('cm.removeNamed', { name: p.name }), () => run('playlist.remove', { playlist: p.id }))}
          {/if}
        </li>
        {#if open === p.id}
          {#each p.items as i, n (i.id)}
            <li class="inner" data-list={p.id} data-drop={mark(p.id, n)} class:dragged={drag?.item === i.id && drag.list === p.id}>
              {#if may?.queue}{@render grip(p.id, i)}{/if}
              {@render names(i)}
              <CopyAddress item={i} onerror={text => (error = text)} />
              {#if may?.queue}
                {@render tool('x', t('cm.removeNamed', { name: i.title }), () => run('playlist.take', { playlist: p.id, item: i.id }))}
              {/if}
            </li>
          {/each}
        {/if}
      {:else}<li class="dim">{t('cm.noPlaylists')}</li>{/each}
    </ul>
  {/if}

  {#snippet footer()}<button class="btn primary" onclick={onclose}>{t('common.close')}</button>{/snippet}
</Modal>

<style>
  .tabs { display: flex; gap: 2px; margin: 8px 0 8px; border-bottom: 1px solid var(--line); }
  .tabs button { padding: 8px 14px; color: var(--text-dim); font-weight: 600; }
  .tabs button.active { color: var(--text); box-shadow: inset 0 -2px 0 var(--accent); }
  .add { display: flex; align-items: center; gap: 6px; margin: 8px 0; }
  .add > input:not(.file) { flex: 1; min-width: 0; }
  .file { display: none; }
  progress { flex: 1; min-width: 40px; accent-color: var(--accent); }
  .check { flex: none; display: flex; align-items: center; gap: 6px; margin: 0; font-weight: 400; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { position: relative; display: flex; align-items: center; gap: 2px; min-height: 40px; padding: 2px 4px 2px 8px; border-bottom: 1px solid var(--line); }
  li.current { box-shadow: inset 3px 0 0 var(--accent); }
  li.played .t { color: var(--text-dim); }
  .heading { display: flex; align-items: center; gap: 4px; margin: 12px 0 4px; padding: 0; font-size: 11px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: var(--text-dim); }
  .caret.collapsed { transform: rotate(-90deg); }
  li.inner { padding-left: 26px; }
  li.dragged { opacity: 0.4; }
  li[data-drop]::after { content: ''; position: absolute; left: 0; right: 0; height: 2px; background: var(--accent); pointer-events: none; }
  li[data-drop='before']::after { top: -1px; }
  li[data-drop='after']::after { bottom: -1px; }
  .grip { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 28px; color: var(--text-faint); cursor: grab; touch-action: none; }
  .grip:hover { color: var(--text); }
  li.dragged .grip { cursor: grabbing; }
  .names { flex: 1; min-width: 0; display: flex; flex-direction: column; text-align: left; }
  .t { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--text); overflow: hidden; white-space: nowrap; }
  /* A long title would squeeze the icon */
  .t > :global(svg) { flex: none; }
  small { font-size: 12px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .to { flex: none; width: 92px; height: 28px; padding: 0 4px; font-size: 12px; }
  .icon-btn { flex: none; }
  .icon-btn:disabled { opacity: 0.4; }
  .icon-btn.on { color: var(--accent-hover); }
  .dim { font-size: 13px; color: var(--text-dim); }
  p.dim { margin: 4px 0; }
  .plays { align-self: flex-start; max-width: 100%; display: flex; flex-direction: column; text-align: left; }
  /* The list would flicker with every request */
  .plays:disabled { opacity: 1; }
  .kind, .go { flex: none; display: inline-flex; }
  .go { display: none; color: var(--accent-hover); }
  .plays:is(:hover, :focus-visible) .go { display: inline-flex; }
  .plays:is(:hover, :focus-visible) .kind { display: none; }
  .plays:is(:hover, :focus-visible) .t { color: var(--accent-hover); }
  /* Nothing to hover with, so the sign shows at once */
  @media (hover: none) {
    .plays .go { display: inline-flex; }
    .plays .kind { display: none; }
  }
  /* Up to seven controls, too many beside a name on a phone */
  @media (max-width: 600px) {
    .library li { flex-wrap: wrap; justify-content: flex-end; }
    .library .names { flex-basis: 100%; }
  }
  .error { margin: 6px 0; font-size: 13px; color: var(--danger); }
</style>
