<script lang="ts">
  import { exportWords, reasonText } from '../lib/error-text.ts';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import { native, isWeb, type IdentitySummary } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { identities } from '../lib/identities.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { CERT_TEXT_LIMITS, KEY_SIZES, MAX_CERT_YEARS, cleanCertOptions } from '../core/cert-options.ts';

  // setup: first start (marks setup as done at the end); add: adding another identity from Settings
  let { mode = 'setup', onclose }: { mode?: 'setup' | 'add'; onclose: () => void } = $props();

  type Step = 'welcome' | 'create' | 'import' | 'backup' | 'done';
  let step = $state<Step>('welcome');
  let busy = $state(false);
  let error = $state('');
  let result = $state<IdentitySummary | null>(null);
  let mumble = $state<{ name: string } | null>(null);

  // create
  let name = $state('');
  const details = $state({ organization: '', unit: '', locality: '', state: '', country: '', email: '' });
  let years = $state<number | null>(null);
  let keyBits = $state<number>(KEY_SIZES[0]);
  // import
  let file = $state<File | null>(null);
  let filePassword = $state('');
  // backup
  let backupPassword = $state('');
  let backupConfirm = $state('');
  let savedTo = $state('');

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

  // Suggest the identity's name as the username in the connect dialog
  let useAsUsername = $state(true);
  const create = (e: SubmitEvent) => {
    e.preventDefault();
    run(async () => {
      const created = await native!.identities.create(name.trim(), cleanCertOptions({ ...details, years, keyBits }));
      if (useAsUsername) store.setIdentityName(created.id, name);
      return created;
    }, 'backup');
  };

  // A field in the closed part cannot take the focus, so the form would refuse without a word
  const showInvalid = (e: Event) => {
    const part = (e.target as HTMLElement).closest('details');
    if (part) part.open = true;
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
    step = 'backup';
  }

  async function saveBackup() {
    if (!result) return;
    busy = true;
    error = '';
    try {
      const path = await native!.identities.exportP12(result.id, backupPassword, exportWords());
      if (path) {
        savedTo = path;
        step = 'done';
      }
    } catch (e) {
      error = reasonText((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      busy = false;
    }
  }

  async function finish() {
    if (mode === 'setup') await native?.identities.finishSetup();
    await identities.refresh();
    onclose();
  }

  const title = $derived(mode === 'setup' ? t('wizard.setupTitle') : t('wizard.addTitle'));
  const passwordsOk = $derived(backupPassword.length >= 8 && backupPassword === backupConfirm);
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
    <form id="w-create" onsubmit={create} oninvalidcapture={showInvalid}>
      <p>{t('wizard.nameHelp')}</p>
      <label for="w-name">{t('common.name')}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="w-name" bind:value={name} required autofocus placeholder={t('wizard.namePlaceholder')} />
      <label class="check"><input type="checkbox" bind:checked={useAsUsername} /> {t('wizard.useAsUsername')}</label>
      <details>
        <summary>{t('wizard.advanced')}</summary>
        <p class="dim">{t('wizard.advancedNote')}</p>
        <div class="fields">
          <div><label for="w-o">{t('cert.o')}</label><input id="w-o" bind:value={details.organization} maxlength={CERT_TEXT_LIMITS.organization} autocomplete="off" /></div>
          <div><label for="w-ou">{t('cert.ou')}</label><input id="w-ou" bind:value={details.unit} maxlength={CERT_TEXT_LIMITS.unit} autocomplete="off" /></div>
          <div><label for="w-l">{t('cert.l')}</label><input id="w-l" bind:value={details.locality} maxlength={CERT_TEXT_LIMITS.locality} autocomplete="off" /></div>
          <div><label for="w-st">{t('cert.st')}</label><input id="w-st" bind:value={details.state} maxlength={CERT_TEXT_LIMITS.state} autocomplete="off" /></div>
          <div><label for="w-c">{t('cert.c')}</label><input id="w-c" bind:value={details.country} maxlength="2" pattern="[A-Za-z]{'{2}'}" title={t('wizard.countryHelp')} placeholder={t('wizard.countryPlaceholder')} autocomplete="off" /></div>
          <div><label for="w-email">{t('cert.email')}</label><input id="w-email" type="email" bind:value={details.email} maxlength={CERT_TEXT_LIMITS.email} autocomplete="off" /></div>
          <!-- The gateway's certificates last 10 years, the desktop app's 20 -->
          <div><label for="w-years">{t('wizard.years')}</label><input id="w-years" type="number" min="1" max={MAX_CERT_YEARS} step="1" bind:value={years} placeholder={isWeb ? '10' : '20'} /></div>
          <div><label for="w-bits">{t('wizard.keySize')}</label>
            <select id="w-bits" bind:value={keyBits}>{#each KEY_SIZES as n (n)}<option value={n}>RSA {n} bit</option>{/each}</select></div>
        </div>
      </details>
    </form>
  {:else if step === 'import'}
    <form id="w-import" onsubmit={importFile}>
      <label for="w-file">{t('wizard.file')}</label>
      <input id="w-file" type="file" accept=".p12,.pfx,application/x-pkcs12" onchange={e => (file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)} />
      <label for="w-fpass">{t('common.password')} <span class="opt">{t('wizard.noPassword')}</span></label>
      <input id="w-fpass" type="password" bind:value={filePassword} autocomplete="off" />
    </form>
  {:else if step === 'backup' && result}
    {@const ready = t('wizard.ready', { name: '\0' }).split('\0')}
    <p>{ready[0]}<strong>{result.name}</strong>{ready[1]}</p>
    <p class="mono">{result.fingerprint}</p>
    <p>{isWeb ? t('wizard.lossWeb') : t('wizard.lossDesktop')} {t('wizard.saveNow')}</p>
    <label for="w-bpass">{t('wizard.backupPassword')} <span class="opt">{t('wizard.minLength')}</span></label>
    <input id="w-bpass" type="password" bind:value={backupPassword} autocomplete="new-password" />
    <label for="w-bconf">{t('wizard.repeat')}</label>
    <input id="w-bconf" type="password" bind:value={backupConfirm} autocomplete="new-password" />
  {:else if step === 'done'}
    <p>{result ? t('wizard.doneAs', { name: result.name }) : t('wizard.done')}</p>
    {#if result}<p class="mono">{result.fingerprint}</p>{/if}
    {#if savedTo}<p class="ok">{t('wizard.savedTo', { path: savedTo })}</p>{/if}
    <p class="dim">{t('wizard.manage')}</p>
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
    {:else if step === 'backup'}
      <button class="btn" onclick={() => (step = 'done')}>{t('wizard.skip')}</button>
      <button class="btn primary" disabled={busy || !passwordsOk} onclick={saveBackup}>{t('wizard.saveBackup')}</button>
    {:else}
      <button class="btn primary" onclick={finish}>{t('common.done')}</button>
    {/if}
  {/snippet}
</Modal>

<style>
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin-top: 14px; }
  details { margin-top: 18px; }
  summary { width: fit-content; cursor: pointer; font-size: 14px; color: var(--text-dim); }
  summary:hover { color: var(--text); }
  .fields { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
  .fields > div { min-width: 0; }
  @media (max-width: 480px) { .fields { grid-template-columns: 1fr; } }
  p { color: var(--text-dim); margin: 10px 0 0; }
  p strong { color: var(--text); }
  .choices { display: flex; flex-direction: column; gap: 8px; margin-top: 16px; }
  .choice { display: flex; align-items: center; gap: 14px; padding: 13px 16px; text-align: left; background: var(--bg-2); border: 1px solid var(--line-strong); transition: background 120ms var(--ease), border-color 120ms var(--ease); }
  .choice:hover:not(:disabled) { border-color: var(--accent); background: var(--bg-hover); }
  .choice span { display: flex; flex-direction: column; gap: 1px; }
  .choice :global(svg) { flex: none; color: var(--text-dim); }
  .choice small { color: var(--text-dim); font-size: 13px; }
  .opt { text-transform: none; font-weight: 400; letter-spacing: 0; color: var(--text-faint); }
  .mono { font: 12px var(--mono); overflow-wrap: anywhere; color: var(--text); }
  .ok { color: var(--speaking); overflow-wrap: anywhere; }
  .dim { font-size: 13px; }
  .error { color: var(--danger); }
</style>
