<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from './Modal.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { textToHtml } from '../lib/html.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // A text to a channel with everything below it, on the root to the whole server. Text only:
  // the usual message box would also offer files, which are sent to one chat.
  let { id, server }: { id: number; server: string } = $props();
  const channel = $derived(session.channel(id));
  let text = $state('');
  let field: HTMLTextAreaElement;

  // Counted as sent, since that is what the server's limit applies to
  const html = $derived(text.trim() ? textToHtml(text.trim()) : '');
  const limit = $derived(session.messageLimit(`ch:${id}`));
  const over = $derived(limit > 0 && html.length > limit);

  const close = () => { ui.treeMessage = null; };

  // Gone when it does not apply any more: ids can be given to other channels later
  $effect(() => {
    if (session.server?.id !== server || session.status !== 'connected' || !channel || session.isText(id)) close();
  });
  onMount(() => field.focus());

  function send() {
    if (over || !html) return;
    if (session.sendTree(id, html)) close();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    send();
  }
</script>

<Modal title={id === 0 ? t('tree.messageAllTitle') : t('tree.messageTitle', { name: channel?.name ?? '' })} onclose={close} width={520}>
  <p class="help">{id === 0 ? t('tree.messageAllText') : t('tree.messageText')}</p>
  <label for="tree-text">{t('tree.message')}</label>
  <textarea id="tree-text" rows="3" bind:this={field} bind:value={text} {onkeydown} title={t('sendFiles.hint')}></textarea>
  {#snippet footer()}
    {#if over}<span class="over" role="alert">{t('system.tooLongServer', { n: html.length, limit })}</span>{/if}
    <button class="btn" onclick={close}>{t('common.cancel')}</button>
    <button class="btn primary" disabled={over || !html} onclick={send}>{t('composer.send')}</button>
  {/snippet}
</Modal>

<style>
  .help { color: var(--text-dim); margin: 0 0 12px; }
  textarea { width: 100%; resize: vertical; max-height: 30vh; }
  .over { margin-right: auto; align-self: center; font-size: 12px; font-weight: 600; color: var(--danger); font-variant-numeric: tabular-nums; }
</style>
