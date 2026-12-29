<script lang="ts">
  import Modal from './Modal.svelte';
  import { store, type SavedServer } from '../lib/settings.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';
  import { identities } from '../lib/identities.svelte.ts';
  import PickColor from './PickColor.svelte';
  import { tileStyle } from '../lib/server-menu.ts';
  import EmojiPicker from './EmojiPicker.svelte';
  import { makeEmojiIcon, makeServerIcon } from '../lib/images.ts';
  import { isWeb } from '../lib/native.ts';
  import { proxyInfo } from '../lib/web.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // prefill: values for a new server, e.g. picked from the public list
  let { server, prefill, onclose }: { server: SavedServer | null; prefill?: { host?: string; port?: number; label?: string }; onclose: () => void } = $props();

  // svelte-ignore state_referenced_locally
  const initial = server;
  // svelte-ignore state_referenced_locally
  const pre = prefill ?? {};
  let label = $state(initial?.label ?? pre.label ?? '');
  let host = $state(initial?.host ?? pre.host ?? '');
  let port = $state(initial?.port ?? pre.port ?? 64738);
  let password = $state(initial?.password ?? '');
  let autoReconnect = $state(initial?.autoReconnect ?? true);
  let autoConnect = $state(initial?.autoConnect ?? false);
  let identityId = $state(initial?.identityId ?? '');
  // The name chosen for an identity when it was created, if any
  const identityName = (id: string) => store.identityNames[identities.byId(id || undefined)?.id ?? ''] ?? '';
  // New servers start with the identity's name, else the name you used last
  const firstName = initial?.username || (identityName('') || store.servers.at(-1)?.username || '');
  let username = $state(firstName);
  // Picking another identity swaps the suggestion, unless the name was typed by hand
  let suggested = firstName;
  function identityChanged() {
    const next = identityName(identityId);
    if (next && (!username.trim() || username === suggested)) username = suggested = next;
  }
  let icon = $state(initial?.icon ?? '');
  let color = $state(initial?.color ?? '');
  let iconError = $state('');
  let iconPicker: HTMLInputElement;
  let emojiButton = $state<HTMLButtonElement>();
  let emojiOpen = $state(false);

  // In the browser the proxy decides which servers can be reached; offer those instead of free text
  const listed = $derived(isWeb && !proxyInfo.any ? proxyInfo.servers : null);
  const pick = $derived(listed ? `${host}:${port}` : '');
  function choose(value: string) {
    const s = listed?.find(x => `${x.host}:${x.port}` === value);
    if (!s) return;
    // Keep a label the user typed; replace one that came from the previous choice
    if (!label.trim() || listed?.some(x => x.label === label)) label = s.label;
    host = s.host;
    port = s.port;
  }
  // Refreshed per dialog, so a changed allowlist shows up without a reload
  if (isWeb) proxyInfo.load();
  // A new server starts on the first one the proxy offers
  $effect(() => {
    if (!initial && listed?.length && !listed.some(x => x.host === host && x.port === port)) choose(`${listed[0].host}:${listed[0].port}`);
  });

  async function pickIcon() {
    const file = iconPicker.files?.[0];
    iconPicker.value = '';
    if (!file) return;
    iconError = '';
    try { icon = await makeServerIcon(file); } catch { iconError = t('common.badImage'); }
  }

  const valid = $derived(host.trim() && username.trim() && port > 0 && port < 65536);

  function build(): SavedServer {
    // Accept "host:port" pasted into the host field
    let h = host.trim(), p = Number(port);
    const m = /^(.+):(\d+)$/.exec(h);
    if (m && !h.includes(']')) { h = m[1]; p = Number(m[2]); }
    return { id: initial?.id ?? crypto.randomUUID(), label: label.trim() || h, host: h, port: p, username: username.trim(), password, autoReconnect, autoConnect, identityId: identityId || undefined, icon: icon || undefined, color: color || undefined };
  }

  // svelte-ignore state_referenced_locally
  const live = !!initial && sessions.byServer(initial.id)?.status === 'connected';

  function save() {
    const s = build();
    store.upsertServer(s);
    sessions.byServer(s.id)?.serverSaved(s);
    onclose();
  }

  function connect() {
    const s = build();
    store.upsertServer(s);
    // Reconnect with the new settings if it was connected
    if (sessions.byServer(s.id)) sessions.close(s.id);
    sessions.open(s);
    onclose();
  }

  // Both buttons submit, so the browser checks the fields; Enter takes the main one:
  // Save for a saved server, Connect for a new one
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!valid) return;
    const action = (e.submitter as HTMLButtonElement | null)?.value || (initial ? 'save' : 'connect');
    if (action === 'save') save();
    else connect();
  }

  // Enter would press the first submit button, whichever is the main one
  function enter(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    e.target.form?.requestSubmit();
  }

  function remove() {
    if (!initial) return;
    sessions.close(initial.id);
    store.removeServer(initial.id);
    onclose();
  }
</script>

<Modal title={initial ? t('connect.edit') : t('home.addServer')} {onclose} width={500}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <form id="connect" onsubmit={submit} onkeydown={enter}>
    {#if listed}
      <label for="c-host">{t('access.group.server')}</label>
      <select id="c-host" value={pick} onchange={e => choose(e.currentTarget.value)}>
        {#each listed as s (`${s.host}:${s.port}`)}<option value={`${s.host}:${s.port}`}>{s.label === s.host ? '' : `${s.label} - `}{s.host}{s.port !== 64738 ? `:${s.port}` : ''}</option>{/each}
      </select>
      <p class="note">{t('connect.proxyList')}</p>
    {:else}
      <label for="c-host">{t('common.address')}</label>
      <div class="row">
        <input id="c-host" bind:value={host} placeholder="mumble.example.com" autocomplete="off" required />
        <input class="port" type="number" bind:value={port} min="1" max="65535" aria-label={t('connect.port')} />
      </div>
    {/if}
    {#if isWeb && proxyInfo.error}<p class="err">{proxyInfo.error}</p>{/if}
    <label for="c-user">{t('connect.username')}</label>
    <input id="c-user" bind:value={username} autocomplete="username" required />
    <label for="c-pass">{t('common.password')} <span class="opt">{t('settings.optional')}</span></label>
    <input id="c-pass" type="password" bind:value={password} autocomplete="current-password" />
    <label class="check"><input type="checkbox" bind:checked={autoConnect} /> {t('connect.autoConnect')}</label>
    <label class="check"><input type="checkbox" bind:checked={autoReconnect} /> {t('connect.autoReconnect')}</label>
    <p class="note">{t('connect.reconnectHelp')}</p>
    {#if identities.list.length > 1}
      <label for="c-id">{t('connect.identity')}</label>
      <select id="c-id" bind:value={identityId} onchange={identityChanged}>
        <option value="">{t('connect.defaultIdentity', { name: identities.default?.name ?? '' })}</option>
        {#each identities.list as i (i.id)}<option value={i.id}>{i.name}</option>{/each}
      </select>
    {/if}
    <label for="c-label">{t('connect.label')} <span class="opt">{t('settings.optional')}</span></label>
    <input id="c-label" bind:value={label} placeholder={host || t('connect.myServer')} />
    <label for="c-icon">{t('roles.icon')} <span class="opt">{t('settings.optional')}</span></label>
    <div class="icon-row">
      <span class="preview" style={tileStyle(color)}>
        {#if icon}<img src={icon} alt="" />{:else}{(label || host || '?').trim().slice(0, 2).toUpperCase()}{/if}
      </span>
      <button id="c-icon" type="button" class="btn" onclick={() => iconPicker.click()}>{icon ? t('background.change') : t('background.choose')}</button>
      <button bind:this={emojiButton} type="button" class="btn" aria-haspopup="dialog" aria-expanded={emojiOpen} onclick={() => (emojiOpen = !emojiOpen)}>{t('composer.emoji')}</button>
      {#if icon}<button type="button" class="btn" onclick={() => (icon = '')}>{t('common.remove')}</button>{/if}
      <input bind:this={iconPicker} type="file" accept="image/*" hidden onchange={pickIcon} />
    </div>
    {#if iconError}<p class="err">{iconError}</p>{/if}
    <label for="c-color">{t('connect.color')} <span class="opt">{t('settings.optional')}</span></label>
    <div class="icon-row">
      <!-- The theme's grey while nothing is chosen -->
      <input id="c-color" type="color" value={color || '#222429'} oninput={e => (color = e.currentTarget.value)} />
      <PickColor label={t('connect.pickColor')} onpick={c => (color = c)} />
      {#if color}<button type="button" class="btn" onclick={() => (color = '')}>{t('connect.defaultColor')}</button>{/if}
    </div>
  </form>
  {#snippet footer()}
    {#if initial}<button class="btn danger" onclick={remove}>{t('common.remove')}</button><span style="flex:1"></span>{/if}
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    <button class="btn" class:primary={!!initial} type="submit" form="connect" value="save" disabled={!valid} title={live ? t('connect.saveHint') : undefined}>{t('common.save')}</button>
    <button class="btn go" type="submit" form="connect" value="connect" disabled={!valid} title={live ? t('connect.reconnectHint') : t('connect.connectHint')}>{t('home.connect')}</button>
  {/snippet}
</Modal>
{#if emojiOpen && emojiButton}
  <EmojiPicker anchor={emojiButton} onpick={emoji => { icon = makeEmojiIcon(emoji); iconError = ''; emojiOpen = false; }}
    onclose={refocus => { emojiOpen = false; if (refocus) emojiButton?.focus(); }} />
{/if}

<style>
  .row { display: flex; gap: 8px; }
  .port { width: 100px; flex: none; }
  .icon-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .preview { width: 44px; height: 44px; flex: none; display: flex; align-items: center; justify-content: center; background: var(--bg-3); font-weight: 700; overflow: hidden; }
  .preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
  input[type="color"] { width: 64px; padding: 4px; }
  .note { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .err { color: var(--danger); font-size: 13px; margin: 6px 0 0; }
  .opt { text-transform: none; font-weight: 400; letter-spacing: 0; color: var(--text-faint); }
</style>
