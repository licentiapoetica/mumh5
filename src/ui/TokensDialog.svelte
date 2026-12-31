<script lang="ts">
  import Modal from './Modal.svelte';
  import { hostKey, sessions } from '../lib/session.svelte.ts';
  import { store, type SavedServer } from '../lib/settings.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // The channel passwords and access keys kept for a server's address, connected or not
  let { server, onclose }: { server: SavedServer; onclose: () => void } = $props();

  const key = $derived(hostKey(server));
  const tokens = $derived(store.tokensFor(key));
  // Secrets: hidden until asked for, one at a time
  let shown = $state<string | null>(null);

  function remove(token: string) {
    shown = null;
    sessions.removeToken(key, token);
  }
</script>

<Modal title={t('tokens.title', { name: server.label })} {onclose} width={520}>
  <p class="help">{t('tokens.help')}</p>
  {#if tokens.length}
    <ul aria-label={t('tokens.list')}>
      {#each tokens as token, i (token)}
        <li>
          <!-- Always as many dots, so the length stays secret too -->
          {#if shown === token}<code>{token}</code>{:else}<span class="dots" role="img" aria-label={t('tokens.hidden', { n: i + 1 })}>••••••••</span>{/if}
          <span class="acts">
            <button class="btn" aria-label={shown === token ? t('tokens.hide', { n: i + 1 }) : t('tokens.show', { n: i + 1 })}
              onclick={() => (shown = shown === token ? null : token)}>{shown === token ? t('common.hide') : t('common.show')}</button>
            <button class="btn danger" aria-label={t('tokens.remove', { n: i + 1 })} onclick={() => remove(token)}>{t('common.remove')}</button>
          </span>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="none">{t('tokens.none')}</p>
  {/if}
  {#snippet footer()}
    <button class="btn primary" onclick={onclose}>{t('common.done')}</button>
  {/snippet}
</Modal>

<style>
  .help, .none { margin: 0 0 12px; color: var(--text-dim); }
  .none { margin: 0; }
  ul { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); }
  li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; padding: 6px 10px; }
  li + li { border-top: 1px solid var(--line); }
  code { min-width: 0; font-family: var(--mono); font-size: 13px; overflow-wrap: anywhere; user-select: text; }
  .dots { color: var(--text-dim); letter-spacing: 0.1em; }
  .acts { flex: none; display: inline-flex; gap: 6px; }
  .btn.danger { color: var(--danger); }
</style>
