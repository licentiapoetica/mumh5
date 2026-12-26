<script lang="ts">
  import { captionHeight } from '../lib/caption-height.ts';
  import Icon from './Icon.svelte';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import {
    DEFAULT_PLAYER_TOOLBAR, DEFAULT_TOOLBAR, TOOLS, addToolbarSpacer, moveToolbarItem, normalizeToolbar, removeToolbarSpacer,
    setToolHidden, type PlayerToolId, type ToolbarLayout, type ToolId
  } from '../core/toolbar.ts';
  import { t } from '../lib/i18n.svelte.ts';

  const q = $derived(ui.toolbarEdit!);
  const player = $derived(q.bar === 'player');
  const defaults = $derived<ToolbarLayout<string>>(player ? DEFAULT_PLAYER_TOOLBAR : DEFAULT_TOOLBAR);
  const layout = $derived(normalizeToolbar(player ? store.settings.playerToolbar : store.settings.toolbar, defaults));
  const atDefault = $derived(JSON.stringify(layout) === JSON.stringify(defaults));
  const title = $derived(player ? t('toolbar.playerTitle') : t('toolbar.title'));
  let el: HTMLDivElement | undefined = $state();
  let list: HTMLOListElement | undefined = $state();
  let pos = $state({ x: 0, y: 0 });
  // The row that was right-clicked or last moved; a new spacer goes after it
  let selected = $state<number | null>(ui.toolbarEdit!.index);
  let dragging = $state<number | null>(null);

  $effect(() => {
    void layout.items.length;
    if (!el) return;
    const view = el.ownerDocument.defaultView ?? window;
    const r = el.getBoundingClientRect();
    pos = {
      x: Math.max(8, Math.min(q.x, view.innerWidth - r.width - 8)),
      y: Math.max(captionHeight(el.ownerDocument) + 8, Math.min(q.y, view.innerHeight - r.height - 8))
    };
  });

  const close = () => (ui.toolbarEdit = null);
  // The window it is in, which can be the player's own
  $effect(() => {
    const view = el?.ownerDocument.defaultView;
    if (!view) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    view.addEventListener('keydown', key);
    view.addEventListener('resize', close);
    return () => { view.removeEventListener('keydown', key); view.removeEventListener('resize', close); };
  });
  const TOOL_NAMES: Record<ToolId, () => string> = {
    info: () => t('userBar.serverInfo'), mic: () => t('userBar.mute'), deafen: () => t('userBar.deafen'), camera: () => t('common.camera'),
    screen: () => t('toolbar.screen'), profile: () => t('profile.edit'), settings: () => t('userBar.configure'),
    tree: () => t('toolbar.tree'), you: () => t('toolbar.you')
  };
  // text: the buttons that have no icon in the player either
  const PLAYER_TOOLS: Record<PlayerToolId, { name: () => string; icon?: string; text?: string }> = {
    previous: { name: () => t('cm.previous'), icon: 'previous' }, back: { name: () => t('cm.back10'), text: '-10' },
    play: { name: () => t('toolbar.playPause'), icon: 'play' }, stop: { name: () => t('cm.stop'), icon: 'stop' },
    forward: { name: () => t('cm.forward10'), text: '+10' }, next: { name: () => t('cm.next'), icon: 'next' },
    shuffle: { name: () => t('cm.shuffle'), icon: 'shuffle' }, repeat: { name: () => t('toolbar.repeat'), icon: 'repeat' },
    queue: { name: () => t('cm.queue'), icon: 'list' }, add: { name: () => t('cm.toQueue'), icon: 'plus' },
    copy: { name: () => t('cm.copySource'), icon: 'copy' }
  };
  function tool(item: string): { name: string; icon?: string; text?: string } | null {
    if (item === 'sep') return null;
    if (player) { const p = PLAYER_TOOLS[item as PlayerToolId]; return { ...p, name: p.name() }; }
    return { name: TOOL_NAMES[item as ToolId](), icon: TOOLS.find(t => t.id === item)!.icon };
  }

  function commit(next: ToolbarLayout<string>) {
    if (player) store.settings.playerToolbar = next as ToolbarLayout<PlayerToolId>;
    else store.settings.toolbar = next as ToolbarLayout;
    store.saveSettings();
  }

  function move(from: number, to: number) {
    commit(moveToolbarItem(layout, from, to));
    selected = to;
  }

  function addSpacer() {
    const at = selected ?? layout.items.length - 1;
    commit(addToolbarSpacer(layout, at));
    selected = at + 1;
  }

  function removeSpacer(i: number) {
    commit(removeToolbarSpacer(layout, i));
    selected = null;
  }

  function reset() {
    commit(structuredClone(defaults));
    selected = null;
  }

  // Rows are keyed by place, so the grabbed handle stays in the DOM and keeps the pointer
  function dragStart(e: PointerEvent, i: number) {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging = selected = i;
  }

  function dragMove(e: PointerEvent) {
    if (dragging === null || !list) return;
    const rows = [...list.children];
    const under = rows.findIndex(r => e.clientY < r.getBoundingClientRect().bottom);
    const to = under < 0 ? rows.length - 1 : under;
    if (to === dragging) return;
    commit(moveToolbarItem(layout, dragging, to));
    dragging = selected = to;
  }
</script>

<div class="catcher" role="presentation" onmousedown={close} oncontextmenu={e => { e.preventDefault(); close(); }}></div>
<div class="pop" role="dialog" aria-label={title} bind:this={el} style:left="{pos.x}px" style:top="{pos.y}px">
  <h2>{title}</h2>
  <ol bind:this={list}>
    {#each layout.items as item, i (i)}
      {@const info = tool(item)}
      {@const name = info?.name ?? t('toolbar.spacer')}
      <li class:selected={selected === i} class:dragging={dragging === i} class:off={layout.hidden.includes(item)}>
        <span class="grip" role="presentation" title={t('toolbar.drag')} onpointerdown={e => dragStart(e, i)} onpointermove={dragMove}
          onpointerup={() => (dragging = null)} onpointercancel={() => (dragging = null)}>
          <Icon name="menu" size={14} />
        </span>
        {#if info}
          <label class="name">
            <input type="checkbox" checked={!layout.hidden.includes(item)} aria-label={t('toolbar.show', { name })}
              onchange={e => { commit(setToolHidden(layout, item, !e.currentTarget.checked)); selected = i; }} />
            {#if info.icon}<Icon name={info.icon} size={15} />{:else}<span class="text" aria-hidden="true">{info.text}</span>{/if}
            <span>{name}</span>
          </label>
        {:else}
          <span class="name spacer"><span class="line"></span><span>{t('toolbar.spacer')}</span></span>
          <button class="icon-btn" title={t('toolbar.removeSpacer')} aria-label={t('toolbar.removeSpacerN', { n: i + 1 })} onclick={() => removeSpacer(i)}><Icon name="x" size={14} /></button>
        {/if}
        <button class="icon-btn" title={t('common.moveUp')} aria-label={t('toolbar.moveUp', { name, n: i + 1 })} disabled={i === 0} onclick={() => move(i, i - 1)}><Icon name="arrow-up" size={14} /></button>
        <button class="icon-btn" title={t('common.moveDown')} aria-label={t('toolbar.moveDown', { name, n: i + 1 })} disabled={i === layout.items.length - 1} onclick={() => move(i, i + 1)}><Icon name="arrow-down" size={14} /></button>
      </li>
    {/each}
  </ol>
  {#if q.bar === 'player'}{#if !q.all}<p>{t('toolbar.playerSome')}</p>{/if}
  {:else if !q.spacers}<p>{t('toolbar.topOnly')}</p>
  {:else if !q.you}<p>{t('toolbar.nameOnly')}</p>{/if}
  <footer>
    <button onclick={addSpacer}>{t('toolbar.addSpacer')}</button>
    <button disabled={atDefault} onclick={reset}>{t('common.reset')}</button>
  </footer>
</div>

<style>
  .catcher { position: fixed; inset: var(--caption-h, 0px) 0 0; z-index: 200; }
  .pop { position: fixed; z-index: 201; width: min(320px, calc(100vw - 16px)); max-height: calc(100dvh - 16px - var(--caption-h, 0px)); display: flex; flex-direction: column; padding: 10px; background: var(--bg-1); border: 1px solid var(--line-strong); }
  h2 { margin: 2px 4px 8px; font-size: 11px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: var(--text-dim); }
  ol { flex: 1; min-height: 0; overflow-y: auto; margin: 0; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 2px; min-height: 30px; padding-right: 2px; }
  li:hover { background: var(--bg-hover); }
  li.selected { background: var(--bg-active); }
  li.dragging { outline: 1px solid var(--accent); outline-offset: -1px; }
  li.off .name { color: var(--text-dim); }
  .grip { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 28px; color: var(--text-faint); cursor: grab; touch-action: none; }
  li.dragging .grip { cursor: grabbing; }
  .name { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; font-weight: 400; letter-spacing: 0; text-transform: none; color: var(--text); }
  .name > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name input { flex: none; width: auto; margin: 0; }
  .text { flex: none; width: 15px; display: inline-flex; justify-content: center; font-size: 10px; font-weight: 600; }
  .spacer { color: var(--text-dim); }
  .line { flex: none; width: 1px; height: 16px; margin: 0 7px 0 28px; background: var(--line-strong); }
  li .icon-btn { flex: none; width: 26px; height: 26px; }
  p { margin: 8px 4px 0; font-size: 12px; color: var(--text-dim); }
  footer { display: flex; justify-content: space-between; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
  footer button { padding: 4px; font-size: 13px; color: var(--link); }
  footer button:disabled { color: var(--text-faint); }
</style>
