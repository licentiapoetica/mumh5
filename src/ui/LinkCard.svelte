<script lang="ts">
  // The channels linked with one channel, next to its link mark in the tree. Says where each one is
  // when its row is out of view, and a click brings it into view.
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { revealChannel } from '../lib/actions.ts';
  import { t } from '../lib/i18n.svelte.ts';

  let { channelId, title, anchor, pinned, onclose, onenter, onleave }: {
    channelId: number; title: string; anchor: HTMLElement; pinned: boolean;
    onclose: () => void; onenter: () => void; onleave: () => void;
  } = $props();

  const nameOf = (id: number) => session.channel(id)?.name || t('userBar.root');
  // The channels above, without root, so channels with the same name can be told apart
  function path(id: number): string {
    const names: string[] = [];
    for (let p = session.channel(id)?.parent; p != null && p !== 0; p = session.channel(p)?.parent) names.unshift(nameOf(p));
    return names.length ? `${names.join(' / ')} / ` : '';
  }
  const entries = $derived(session.linkedGroup(channelId).map(id => {
    const state = session.linkState(id);
    return { id, name: nameOf(id), path: path(id), mine: session.self?.channelId === id, yours: state.kind !== 'other', muted: state.kind === 'yours' && state.heard === false };
  }).sort((a, b) => (a.path + a.name).localeCompare(b.path + b.name)));

  // Where each row is: in view, above or below the list's visible part, or inside a closed channel
  type Where = 'shown' | 'above' | 'below' | 'closed';
  let where = $state<Record<number, Where>>({});
  function measure() {
    const next: Record<number, Where> = {};
    for (const e of entries) {
      const row = document.querySelector<HTMLElement>(`.row.channel[data-channel="${e.id}"]`);
      const box = row?.closest('.scroll')?.getBoundingClientRect();
      const r = row?.getBoundingClientRect();
      next[e.id] = !row || !r ? 'closed' : !box ? 'shown' : r.bottom <= box.top + 4 ? 'above' : r.top >= box.bottom - 4 ? 'below' : 'shown';
    }
    where = next;
  }

  let el = $state<HTMLElement>();
  let at = $state({ x: 0, y: 0 });
  function place() {
    const a = anchor.getBoundingClientRect();
    const w = el?.offsetWidth || 280, h = el?.offsetHeight || 160, gap = 8;
    const x = a.right + gap + w <= innerWidth - gap ? a.right + gap : a.left - gap - w;
    at = { x: Math.max(gap, x), y: Math.max(gap, Math.min(a.top - 10, innerHeight - h - gap)) };
  }
  function update() { place(); measure(); }

  // Again when the tree changes (a channel opened or closed, someone moved)
  $effect(() => {
    void entries;
    void JSON.stringify(session.expanded);
    tick().then(update);
  });
  $effect(() => {
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => { window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); };
  });
  // Pinned by a click on the mark: stays until a click elsewhere or Escape
  $effect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!el?.contains(target) && !anchor.contains(target)) onclose();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onclose();
      anchor.focus();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', escape, true); };
  });

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }
  function jump(id: number) {
    onclose();
    revealChannel(id);
  }
</script>

<div class="link-card" role={pinned ? 'dialog' : 'tooltip'} aria-label={title} use:portal bind:this={el}
  style:left="{at.x}px" style:top="{at.y}px" onmouseenter={onenter} onmouseleave={onleave}>
  <p>{title}</p>
  <ul>
    {#each entries as e (e.id)}
      {@const w = where[e.id]}
      <li>
        <button title={t('links.jump', { name: e.name })} onclick={() => jump(e.id)}>
          <span class="mark" class:yours={e.yours} class:muted={e.muted} title={e.muted ? t('links.notHeard') : undefined}><Icon name="link" size={13} /></span>
          <span class="name"><span class="path">{e.path}</span>{e.name}</span>
          {#if e.mine}<span class="tag">{t('links.yourChannel')}</span>{/if}
          {#if w === 'above'}<span class="where" title={t('links.above')}><Icon name="arrow-up" size={13} /></span>
          {:else if w === 'below'}<span class="where" title={t('links.below')}><Icon name="arrow-down" size={13} /></span>
          {:else if w === 'closed'}<span class="where text">{t('links.closed')}</span>{/if}
        </button>
      </li>
    {/each}
  </ul>
</div>

<style>
  .link-card { position: fixed; z-index: 40; width: 280px; max-width: calc(100vw - 16px); max-height: 320px; overflow: auto; padding: 10px 0 6px;
    background: var(--bg-1); border: 1px solid var(--line-strong); color: var(--text); font-size: 13px; }
  p { margin: 0 12px 6px; color: var(--text-dim); }
  ul { list-style: none; margin: 0; padding: 0; }
  button { display: flex; align-items: center; gap: 6px; width: 100%; padding: 5px 12px; text-align: left; color: var(--text); }
  button:hover, button:focus-visible { background: var(--bg-hover); }
  .mark { flex: none; display: inline-flex; color: var(--text-faint); }
  .mark.yours { color: var(--accent-hover); }
  .mark.muted { color: var(--warn); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .path { color: var(--text-faint); }
  .tag { flex: none; font-size: 11px; color: var(--text-dim); }
  .where { flex: none; display: inline-flex; color: var(--text-dim); }
  .where.text { font-size: 11px; }
</style>
