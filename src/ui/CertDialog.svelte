<script lang="ts">
  import Modal from './Modal.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  const p = $derived(session.certPrompt!);
</script>

<Modal title={t('cert.changed')} onclose={() => (session.certPrompt = null)} width={520}>
  <p>{t('cert.changedText', { server: p.hostPort })}</p>
  <p class="k">{t('cert.previous')}</p><code>{p.previous}</code>
  <p class="k">{t('cert.now')}</p><code>{p.fingerprint}</code>
  {#snippet footer()}
    <button class="btn" onclick={() => (session.certPrompt = null)}>{t('common.cancel')}</button>
    <button class="btn danger" onclick={() => session.acceptCertificate()}>{t('cert.trust')}</button>
  {/snippet}
</Modal>

<style>
  p { color: var(--text-dim); }
  .k { margin: 12px 0 4px; font-size: 13px; font-weight: 600; color: var(--text-dim); }
  code { display: block; padding: 8px; background: var(--bg-0); font: 12px var(--mono); overflow-wrap: anywhere; }
</style>
