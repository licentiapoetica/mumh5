<script lang="ts">
  import Modal from './Modal.svelte';
  import { t } from '../lib/i18n.svelte.ts';

  let { title, label, confirm, danger = false, input = 'text', initial = '', maxlength, required = false, text = '', onsubmit, onclose }:
    { title: string; label: string; confirm: string; danger?: boolean; input?: 'text' | 'password' | 'none'; initial?: string; maxlength?: number; required?: boolean;
      text?: string; onsubmit: (value: string) => void; onclose: () => void } = $props();

  // svelte-ignore state_referenced_locally
  let value = $state(initial);
  const blank = $derived(required && !value.trim());
</script>

<Modal {title} {onclose}>
  <form id="prompt" onsubmit={e => { e.preventDefault(); if (blank) return; onsubmit(value); onclose(); }}>
    {#if text}<p>{text}</p>{/if}
    {#if input !== 'none'}
      <label for="p-val">{label}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="p-val" type={input} bind:value {maxlength} autofocus autocomplete="off" />
    {/if}
  </form>
  {#snippet footer()}
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    <button class="btn" class:primary={!danger} class:danger type="submit" form="prompt" disabled={blank}>{confirm}</button>
  {/snippet}
</Modal>

<style>
  p { color: var(--text-dim); }
</style>
