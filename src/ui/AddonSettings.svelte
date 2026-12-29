<script lang="ts">
  import Icon from './Icon.svelte';
  import { ADDON_LIMIT, ADDON_SUFFIX, RADIO, type Addon } from '../core/addon.ts';
  import { addons } from '../lib/addons.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  // In the browser the operator chooses the add-ons, so there they are only shown
  const list = $derived(addons.list);
  // What "Always" was chosen for, each a player and its hosts
  const agreed = $derived(store.settings.agreedPlayers.map(key => {
    const [id, hosts] = key.split(' ');
    return { key, name: id === RADIO ? hosts : addons.get(id)?.name ?? id };
  }));
  function forget(key: string) {
    store.settings.agreedPlayers = store.settings.agreedPlayers.filter(k => k !== key);
    store.saveSettings();
  }
  let picker = $state<HTMLInputElement>();
  let busy = $state(false);
  let status = $state('');

  async function change(work: () => Promise<string>) {
    if (busy) return;
    busy = true;
    status = '';
    try { status = await work(); }
    catch { status = t('addons.storage'); }
    finally { busy = false; }
  }
  function importAddon(file: File | undefined) {
    if (picker) picker.value = '';
    if (file) void change(async () => {
      const added = file.size > ADDON_LIMIT ? null : await addons.add(await file.text());
      return added ? t('addons.installed', { name: added.name, version: added.version }) : t('addons.invalid');
    });
  }
  function askRemove(addon: Addon) {
    ui.prompt = {
      title: t('common.deleteQuestion', { name: addon.name }), label: '', confirm: t('common.delete'), danger: true, input: 'none',
      text: t('addons.removeText'),
      onsubmit: () => { void change(async () => { await addons.remove(addon.id); return ''; }); }
    };
  }
</script>

<div class="addons" role="group" aria-labelledby="addons-label">
  <div class="bar">
    <h3 id="addons-label">{t('addons.title')}</h3>
    {#if desktop}
      <button class="btn" disabled={busy} onclick={() => picker?.click()}>{t('addons.import')}</button>
      <input bind:this={picker} type="file" accept="{ADDON_SUFFIX},.js,text/javascript" aria-label={t('addons.file')}
        hidden onchange={e => importAddon(e.currentTarget.files?.[0])} />
    {/if}
  </div>
  {#if desktop || list.length}<p class="help">{desktop ? t('addons.help') : t('addons.helpWeb')}</p>{/if}
  <div class="addon">
    <span>{t('radio.name')} <small>{t('radio.builtIn')}</small><small class="line">{t('radio.help')}</small></span>
  </div>
  {#each list as addon (addon.id)}
    <div class="addon">
      <span>
        {addon.name} <small>{addon.version}</small>
        {#if addon.description}<small class="line">{addon.description}</small>{/if}
        <small class="line">{addon.hosts.length ? t('addons.hosts', { hosts: addon.hosts.join(', ') }) : t('addons.noHosts')}</small>
        {#if addon.links.length}
          <small class="line links">{#each addon.links as link (link.url)}<a href={link.url} target="_blank" rel="noopener noreferrer">{link.text}</a>{/each}</small>
        {/if}
      </span>
      {#if desktop}
        <button class="icon-btn" disabled={busy} aria-label={t('addons.remove', { name: addon.name })}
          title={t('common.delete')} onclick={() => askRemove(addon)}><Icon name="trash" size={15} /></button>
      {/if}
    </div>
  {/each}
  <div class="status" role="status">{status}</div>
  <label for="s-addons">{t('addons.setting')}</label>
  <select id="s-addons" bind:value={store.settings.channelAddons} onchange={() => store.saveSettings()}>
    <option value="ask">{t('addons.settingAsk')}</option>
    <option value="always">{t('addons.settingAlways')}</option>
  </select>
  {#if store.settings.channelAddons === 'ask' && agreed.length}
    <p class="help">{t('addons.agreed')}</p>
    {#each agreed as { key, name } (key)}
      <div class="addon">
        <span>{name}</span>
        <button class="icon-btn" aria-label={t('addons.askAgain', { name })} title={t('addons.askAgain', { name })} onclick={() => forget(key)}><Icon name="x" size={15} /></button>
      </div>
    {/each}
  {/if}
</div>

<style>
  .addons { margin-top: 24px; }
  .bar, .addon { display: flex; align-items: center; gap: 8px; }
  .bar { flex-wrap: wrap; }
  h3 { margin: 0; font-size: 15px; font-weight: 650; }
  .help { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .addon { min-height: var(--control-h); padding: 4px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
  .addon > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .addon small { color: var(--text-dim); }
  .line { display: block; }
  .links { display: flex; flex-wrap: wrap; gap: 0 12px; }
  .addon .icon-btn { width: 28px; height: 28px; }
  .status:not(:empty) { margin-top: 6px; font-size: 13px; color: var(--text-dim); }
</style>
