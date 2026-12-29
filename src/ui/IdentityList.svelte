<script lang="ts">
  import { exportWords, reasonText } from '../lib/error-text.ts';
  import { native, isWeb, type IdentitySummary } from '../lib/native.ts';
  import { identities } from '../lib/identities.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { raiseMain } from '../lib/popup-look.ts';

  let message = $state('');

  const usedBy = (id: string) => store.servers.filter(s => s.identityId === id).map(s => s.label);

  async function act(task: () => Promise<unknown>) {
    message = '';
    try {
      await task();
      await identities.refresh();
    } catch (e) {
      message = reasonText((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }

  // The wizard is in the main window, which this window may cover
  function add() {
    ui.wizard = 'add';
    raiseMain();
  }

  function exportId(i: IdentitySummary) {
    ui.prompt = {
      title: t('identity.backupTitle', { name: i.name }), label: t('identity.backupPassword'), confirm: isWeb ? t('common.download') : t('identity.chooseLocation'), input: 'password',
      text: t('identity.backupText'),
      onsubmit: pw => act(async () => {
        const path = await native!.identities.exportP12(i.id, pw, exportWords());
        if (path) message = t('identity.savedTo', { path });
      })
    };
  }

  function rename(i: IdentitySummary) {
    ui.prompt = { title: t('identity.renameTitle'), label: t('common.name'), confirm: t('common.rename'), initial: i.name, onsubmit: n => act(() => native!.identities.rename(i.id, n)) };
  }

  function remove(i: IdentitySummary) {
    const servers = usedBy(i.id);
    ui.prompt = {
      title: t('common.deleteQuestion', { name: i.name }), label: '', confirm: t('common.delete'), danger: true, input: 'none',
      text: t('identity.deleteText') + (servers.length ? ` ${t('identity.deleteUsedBy', { servers: servers.join(', ') })}` : ''),
      onsubmit: () => act(() => native!.identities.remove(i.id))
    };
  }
</script>

<ul class="ids">
  {#each identities.list as i (i.id)}
    <li class:default={i.isDefault}>
      <div class="head">
        <strong>{i.name}</strong>
        {#if i.isDefault}<span class="tag">{t('identity.defaultTag')}</span>{/if}
      </div>
      <code>{i.fingerprint}</code>
      {#if usedBy(i.id).length}<p class="help">{t('identity.usedFor', { servers: usedBy(i.id).join(', ') })}</p>{/if}
      <div class="actions">
        {#if !i.isDefault}<button class="link" onclick={() => act(() => native!.identities.setDefault(i.id))}>{t('identity.makeDefault')}</button>{/if}
        <button class="link" onclick={() => (ui.cert = { title: t('identity.certTitle', { name: i.name }), chain: [i.cert] })}>{t('identity.viewCert')}</button>
        <button class="link" onclick={() => exportId(i)}>{t('identity.backup')}</button>
        <button class="link" onclick={() => rename(i)}>{t('common.rename')}</button>
        <button class="link danger" onclick={() => remove(i)}>{t('common.delete')}</button>
      </div>
    </li>
  {:else}
    <li class="help">{t('identity.none')}</li>
  {/each}
</ul>
<button class="btn" onclick={add}>{t('identity.add')}</button>
{#if message}<p class="help msg">{message}</p>{/if}

<style>
  .ids { list-style: none; margin: 8px 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li { padding: 10px 12px; background: var(--bg-0); border: 1px solid var(--line); }
  li.default { border-color: var(--accent); }
  .head { display: flex; align-items: center; gap: 8px; }
  .tag { font-size: 11px; font-weight: 600; padding: 0 6px; background: var(--accent); color: var(--accent-text); }
  code { display: block; margin-top: 4px; font: 11px var(--mono); color: var(--text-dim); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; }
  .link { color: var(--link); font-size: 13px; }
  .link:hover { text-decoration: underline; }
  .link.danger { color: var(--danger); }
  .help { margin: 4px 0 0; font-size: 13px; color: var(--text-dim); }
  .msg { overflow-wrap: anywhere; }
</style>
