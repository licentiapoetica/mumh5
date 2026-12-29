<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import Message from './Message.svelte';
  import EmojiPicker from './EmojiPicker.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // Message list for one chat (channel or DM), with drag and drop of files into that chat
  let { key, empty }: { key: string; empty: Snippet } = $props();

  const entries = $derived(session.logs[key] ?? []);
  const title = $derived(session.viewTitle(key));

  let list: HTMLDivElement;
  let pinned = $state(true); // stick to the bottom unless the user scrolled up
  let dragging = $state(0);

  // This component is reused when the view changes, so a new chat starts at the bottom
  let shownKey: string | undefined;
  $effect(() => {
    void entries.length;
    if (key !== shownKey) { if (shownKey !== undefined) pinned = true; shownKey = key; }
    // Untracked: coming near the bottom by hand must not snap to it
    if (untrack(() => pinned)) tick().then(() => list && (list.scrollTop = list.scrollHeight));
  });

  // A hidden list measures 0 and says nothing about where it was
  function measure() { if (list.clientHeight) pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 40; }

  function toBottom() {
    pinned = true;
    list.scrollTop = list.scrollHeight;
  }

  // Media loads after insertion and grows the list; keep the bottom pinned
  function onload() { if (pinned && list) list.scrollTop = list.scrollHeight; }

  // Reactions, edits and other late DOM changes grow a message without a new entry
  $effect(() => {
    if (!list) return;
    const mo = new MutationObserver(() => { if (pinned) list.scrollTop = list.scrollHeight; else measure(); });
    mo.observe(list, { childList: true, subtree: true, characterData: true });
    // A taller list can reach its bottom without a scroll event
    const ro = new ResizeObserver(() => { if (!pinned) measure(); });
    ro.observe(list);
    return () => { mo.disconnect(); ro.disconnect(); };
  });

  function ondrop(e: DragEvent) {
    e.preventDefault();
    dragging = 0;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length && session.status === 'connected') ui.sendFiles = { files, key, server: session.server?.id };
  }

  // The message the emoji picker adds a reaction to, and the one last tapped on a touch screen
  let reacting = $state<{ id: number; anchor: HTMLElement } | null>(null);
  let touched = $state<number | null>(null);
  $effect(() => {
    void key;
    reacting = null;
    touched = null;
  });
  $effect(() => { if (!session.canReact) reacting = null; });

  function openPicker(id: number, anchor: HTMLElement) {
    reacting = reacting?.anchor === anchor ? null : { id, anchor };
  }

  function pick(emoji: string, keepOpen: boolean) {
    if (!reacting) return;
    session.react(key, reacting.id, emoji, true);
    if (!keepOpen) reacting = null;
  }

  const grouped = (i: number) => {
    const a = entries[i - 1], b = entries[i];
    return !!a && a.kind === 'text' && b.kind === 'text' && a.authorIdentity === b.authorIdentity && a.authorSession === b.authorSession && a.author === b.author && a.self === b.self && b.time - a.time < 5 * 60000;
  };
</script>

<div class="wrap" role="log"
  ondragenter={e => { if (e.dataTransfer?.types.includes('Files')) dragging++; }}
  ondragleave={() => (dragging = Math.max(0, dragging - 1))}
  ondragover={e => e.preventDefault()} {ondrop}>
  <div class="list" bind:this={list} onscroll={measure}
    onloadcapture={onload} onloadedmetadatacapture={onload}>
    {#if !entries.length}{@render empty()}{/if}
    {#each entries as entry, i (entry.id)}
      {@const reactable = session.canReact && entry.kind === 'text' && !!entry.ref}
      <Message {entry} grouped={grouped(i)} active={reacting?.id === entry.id || touched === entry.id}
        onreact={reactable ? a => openPicker(entry.id, a) : undefined}
        ontoggle={reactable ? e => session.react(key, entry.id, e) : undefined}
        ontouch={() => (touched = entry.id)} />
    {/each}
    <div class="end"></div>
  </div>
  {#if !pinned}
    <button class="icon-btn to-bottom" aria-live="off" onclick={toBottom} title={t('chat.toBottom')} aria-label={t('chat.toBottom')}><Icon name="arrow-down" /></button>
  {/if}
  {#if reacting}
    <EmojiPicker anchor={reacting.anchor} onpick={pick} onclose={refocus => { if (refocus) reacting?.anchor.focus(); reacting = null; }} />
  {/if}
  {#if dragging}
    <div class="drop"><div><Icon name="download" size={40} /><p>{t('chat.drop', { target: `${key.startsWith('dm:') ? '@' : '#'}${title}` })}</p></div></div>
  {/if}
</div>

<style>
  .wrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .list { flex: 1; overflow-y: auto; overflow-x: hidden; padding-bottom: 12px; }
  .end { height: 4px; }
  .to-bottom { position: absolute; right: 20px; bottom: 8px; z-index: 2; background: var(--bg-1); border: 1px solid var(--line-strong); }
  .to-bottom:hover { background: var(--bg-hover); }
  .to-bottom:active { background: var(--bg-active); }
  .drop { position: absolute; inset: 0; z-index: 10; background: rgb(13 14 16 / 0.8); display: flex; align-items: center; justify-content: center; padding: 16px; pointer-events: none; }
  .drop div { border: 2px dashed var(--accent); padding: 32px 48px; text-align: center; color: var(--text); }
  .drop p { margin: 8px 0 0; font-weight: 600; }
</style>
