<script lang="ts">
  import { reasonText } from '../lib/error-text.ts';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import { native, isWeb, type IdentitySummary } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { identities } from '../lib/identities.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { DEFAULT_KEY_SIZE, KEY_SIZES } from '../core/key-size.ts';

  // setup: first start (marks setup as done at the end); add: adding another identity from Settings
  let { mode = 'setup', onclose }: { mode?: 'setup' | 'add'; onclose: () => void } = $props();

  type Step = 'welcome' | 'create' | 'import' | 'done';
  let step = $state<Step>('welcome');
  let busy = $state(false);
  let error = $state('');
  let result = $state<IdentitySummary | null>(null);
  let mumble = $state<{ name: string } | null>(null);

  // create
  let name = $state('');
  let keyBits = $state<number>(DEFAULT_KEY_SIZE);
  // The certificate was made here, so there is no copy of it yet
  let onlyCopy = $state(false);
  // import
  let file = $state<File | null>(null);
  let filePassword = $state('');

  // svelte-ignore state_referenced_locally
  const existing = mode === 'setup' ? identities.default : undefined;

  native?.identities.findMumble().then(m => (mumble = m));

  async function run(task: () => Promise<IdentitySummary>, next: Step) {
    busy = true;
    error = '';
    try {
      result = await task();
      await identities.refresh();
      step = next;
    } catch (e) {
      error = reasonText((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      busy = false;
    }
  }

  const create = (e: SubmitEvent) => {
    e.preventDefault();
    run(async () => {
      const created = await native!.identities.create(name.trim(), keyBits);
      onlyCopy = true;
      // Suggested as the username in the connect dialog
      store.setIdentityName(created.id, name);
      return created;
    }, 'done');
  };

  const importFile = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    run(() => native!.identities.importP12(bytes, filePassword, ''), 'done');
  };

  const importMumble = () => run(() => native!.identities.importMumble(''), 'done');

  function keepExisting() {
    result = existing ?? null;
    onlyCopy = true;
    step = 'done';
  }

  async function finish() {
    if (mode === 'setup') await native?.identities.finishSetup();
    await identities.refresh();
    onclose();
  }

  const title = $derived(step === 'done' ? t('wizard.readyTitle') : mode === 'setup' ? t('wizard.setupTitle') : t('wizard.addTitle'));
</script>

<Modal {title} onclose={mode === 'setup' ? () => {} : onclose} width={560}>
  {#if step === 'welcome'}
    <p>{t('wizard.introBefore')} <strong>{t('wizard.introCert')}</strong>{t('wizard.introAfter')}</p>
    {#if isWeb}<p class="dim">{t('wizard.web', { host: location.host })}</p>{/if}
    <div class="choices">
      <button class="choice" onclick={() => (step = 'create')}>
        <Icon name="plus" /><span><strong>{t('wizard.create')}</strong><small>{t('wizard.createNote')}</small></span>
      </button>
      {#if mumble}
        <button class="choice" disabled={busy} onclick={importMumble}>
          <Icon name="download" /><span><strong>{t('wizard.mumble')}</strong><small>{t('wizard.mumbleNote', { name: mumble.name })}</small></span>
        </button>
      {/if}
      <button class="choice" onclick={() => (step = 'import')}>
        <Icon name="file" /><span><strong>{t('wizard.import')}</strong><small>{t('wizard.importNote')}</small></span>
      </button>
      {#if existing}
        <button class="choice" onclick={keepExisting}>
          <Icon name="shield" /><span><strong>{t('wizard.keep')}</strong><small>{t('wizard.keepNote', { name: existing.name })}</small></span>
        </button>
      {/if}
    </div>
  {:else if step === 'create'}
    <form id="w-create" onsubmit={create}>
      <p>{t('wizard.nameHelp')}</p>
      <label for="w-name">{t('common.name')}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="w-name" bind:value={name} required autofocus placeholder={t('wizard.namePlaceholder')} />
      <details>
        <summary>{t('wizard.advanced')}</summary>
        <label for="w-bits">{t('wizard.keySize')}</label>
        <select id="w-bits" bind:value={keyBits}>{#each KEY_SIZES as n (n)}<option value={n}>RSA {n} bit</option>{/each}</select>
      </details>
    </form>
  {:else if step === 'import'}
    <form id="w-import" onsubmit={importFile}>
      <label for="w-file">{t('wizard.file')}</label>
      <input id="w-file" type="file" accept=".p12,.pfx,application/x-pkcs12" onchange={e => (file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)} />
      <label for="w-fpass">{t('common.password')} <span class="opt">{t('wizard.noPassword')}</span></label>
      <input id="w-fpass" type="password" bind:value={filePassword} autocomplete="off" />
    </form>
  {:else if result}
    <div class="made">
      <Icon name="shield" />
      <span><strong>{result.name}</strong><code>{result.fingerprint}</code></span>
    </div>
    <p>{onlyCopy ? t('wizard.backupHint') : t('wizard.manage')}</p>
  {/if}

  {#if error}<p class="error">{error}</p>{/if}

  {#snippet footer()}
    {#if step === 'welcome'}
      {#if mode === 'add'}<button class="btn" onclick={onclose}>{t('common.cancel')}</button>{/if}
    {:else if step === 'create'}
      <button class="btn" onclick={() => (step = 'welcome')}>{t('common.back')}</button>
      <button class="btn primary" type="submit" form="w-create" disabled={busy || !name.trim()}>{busy ? t('wizard.generating') : t('common.create')}</button>
    {:else if step === 'import'}
      <button class="btn" onclick={() => (step = 'welcome')}>{t('common.back')}</button>
      <button class="btn primary" type="submit" form="w-import" disabled={busy || !file}>{t('common.import')}</button>
    {:else}
      <button class="btn primary" onclick={finish}>{t('common.done')}</button>
    {/if}
  {/snippet}
</Modal>

<style>
  details { margin-top: 18px; }
  summary { width: fit-content; cursor: pointer; font-size: 14px; color: var(--text-dim); }
  summary:hover { color: var(--text); }
  p { color: var(--text-dim); margin: 10px 0 0; }
  p strong { color: var(--text); }
  .choices { display: flex; flex-direction: column; gap: 8px; margin-top: 16px; }
  .choice { display: flex; align-items: center; gap: 14px; padding: 13px 16px; text-align: left; background: var(--bg-2); border: 1px solid var(--line-strong); transition: background 120ms var(--ease), border-color 120ms var(--ease); }
  .choice:hover:not(:disabled) { border-color: var(--accent); background: var(--bg-hover); }
  .choice span { display: flex; flex-direction: column; gap: 1px; }
  .choice :global(svg) { flex: none; color: var(--text-dim); }
  .choice small { color: var(--text-dim); font-size: 13px; }
  .opt { text-transform: none; font-weight: 400; letter-spacing: 0; color: var(--text-faint); }
  .made { display: flex; align-items: center; gap: 14px; margin: 8px 0 16px; padding: 13px 16px; background: var(--bg-0); border: 1px solid var(--line-strong); }
  .made :global(svg) { flex: none; color: var(--accent); }
  .made span { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .made strong { overflow-wrap: anywhere; }
  .made code { font: 11px var(--mono); color: var(--text-faint); overflow-wrap: anywhere; }
  .dim { font-size: 13px; }
  .error { color: var(--danger); }
</style>
