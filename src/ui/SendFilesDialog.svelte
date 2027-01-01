<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui, type SendFilesRequest } from '../lib/ui.svelte.ts';
  import { formatBytes, textToHtml } from '../lib/html.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // Everything pasted, dropped or picked for a chat waits here: a sent message cannot be taken back
  let { req }: { req: SendFilesRequest } = $props();

  interface Item { id: number; file: File; url: string }
  let nextId = 0;
  const item = (file: File): Item => ({ id: nextId++, file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' });
  // svelte-ignore state_referenced_locally
  let items = $state(req.files.map(item));
  let caption = $state('');
  let field: HTMLTextAreaElement;
  let sendButton = $state<HTMLButtonElement>();

  const dm = $derived(req.key.startsWith('dm:'));
  const id = $derived(Number(req.key.split(':')[1]));
  const sigil = $derived(dm ? '@' : req.key.startsWith('ch:') ? '#' : '');
  const html = $derived(caption.trim() ? textToHtml(caption.trim()) : '');
  const limit = $derived(session.messageLimit(req.key));
  const over = $derived(limit > 0 && html.length > limit);

  const close = () => { ui.sendFiles = null; };

  // Gone with the chat it was for: ids of people and channels can be given to others later
  $effect(() => {
    if (session.server?.id !== req.server || session.status !== 'connected' || !(dm ? session.user(id) : session.channel(id))) close();
  });

  // Enter confirms at once; on touch screens the button gets the focus, so no keyboard opens
  const fine = matchMedia('(pointer: fine)').matches;
  const before = document.activeElement as HTMLElement | null;
  const focus = () => (fine ? field : sendButton)?.focus();
  onMount(focus);
  onDestroy(() => {
    for (const i of items) if (i.url) URL.revokeObjectURL(i.url);
    if (fine && before?.isConnected) before.focus();
  });

  function remove(i: Item) {
    if (i.url) URL.revokeObjectURL(i.url);
    items = items.filter(x => x.id !== i.id);
    if (items.length) focus();
    else close();
  }

  function send() {
    if (over || !items.length) return;
    const { key, onsent, onproblem } = req;
    const files = items.map(i => i.file);
    // Each file can fail for a reason of its own
    const reasons: string[] = [];
    const failed = (text: string) => { reasons.push(text); return onproblem?.(reasons.join('\n')) ?? false; };
    session.sendFiles(files, key, caption, failed).then(sent => onsent?.({ key, sent, all: sent === files.length }));
    close();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    send();
  }

  function onpaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    items.push(...files.map(item));
  }
</script>

<Modal title={t('sendFiles.title', { target: `${sigil}${session.viewTitle(req.key)}` })} onclose={close} width={520}>
  <ul class:single={items.length === 1}>
    {#each items as i (i.id)}
      <li>
        {#if i.url}
          <!-- A picture the browser cannot show is listed like any other file -->
          <img src={i.url} alt="" onerror={() => { URL.revokeObjectURL(i.url); i.url = ''; }} />
        {:else}
          <span class="icon"><Icon name="file" size={20} /></span>
        {/if}
        <span class="name" title={i.file.name}>{i.file.name}</span>
        <span class="size">{formatBytes(i.file.size)}</span>
        {#if items.length > 1}
          <button class="icon-btn" title={t('common.remove')} aria-label={t('common.removeNamed', { name: i.file.name })} onclick={() => remove(i)}><Icon name="x" size={16} /></button>
        {/if}
      </li>
    {/each}
  </ul>
  <label for="send-caption">{t('sendFiles.caption')}</label>
  <textarea id="send-caption" rows="2" bind:this={field} bind:value={caption} {onkeydown} {onpaste}
    placeholder={t('sendFiles.optional')} title={t('sendFiles.hint')}></textarea>
  {#snippet footer()}
    {#if over}<span class="over">{t('info.characters', { n: `${html.length} / ${limit}` })}</span>{/if}
    <button class="btn" onclick={close}>{t('common.cancel')}</button>
    <button class="btn primary" bind:this={sendButton} disabled={over} onclick={send}>{t('composer.send')}</button>
  {/snippet}
</Modal>

<style>
  ul { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 45vh; overflow-y: auto; }
  li { flex: none; display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 4px 8px; background: var(--bg-0); border: 1px solid var(--line); }
  img, .icon { flex: none; width: 40px; height: 40px; }
  img { object-fit: contain; }
  .icon { display: flex; align-items: center; justify-content: center; color: var(--text-dim); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .size { flex: none; font-size: 12px; color: var(--text-faint); font-variant-numeric: tabular-nums; }
  /* One picture shows large, with its name below */
  .single li { flex-wrap: wrap; padding: 8px; }
  .single img { width: 100%; height: auto; max-height: 34vh; }
  textarea { width: 100%; resize: vertical; max-height: 30vh; }
  .over { margin-right: auto; align-self: center; font-size: 12px; font-weight: 600; color: var(--danger); font-variant-numeric: tabular-nums; }
</style>
