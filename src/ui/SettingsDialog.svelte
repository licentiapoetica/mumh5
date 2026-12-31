<script lang="ts">
  import { reasonText } from '../lib/error-text.ts';
  import { onDestroy, untrack } from 'svelte';
  import { historyHours } from '../core/chat-retention.ts';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import PluginSettings from './PluginSettings.svelte';
  import ShortcutSettings from './ShortcutSettings.svelte';
  import VoiceSettings from './VoiceSettings.svelte';
  import VideoSettings from './VideoSettings.svelte';
  import IdentityList from './IdentityList.svelte';
  import AppearanceSettings from './AppearanceSettings.svelte';
  import SoundSettings from './SoundSettings.svelte';
  import ResetButton from './ResetButton.svelte';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { sounds } from '../lib/audio/sounds.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { relayPorts } from '../core/mumpeer-signal.ts';
  import { native, desktop, isWeb, mumpeerSupported } from '../lib/native.ts';
  import { previewMode } from '../lib/preview.ts';
  import { files } from '../lib/files.svelte.ts';
  import { formatBytes } from '../lib/html.ts';
  import { updates, build } from '../lib/updates.svelte.ts';
  import { credits } from '../lib/credits.ts';
  import { connLog } from '../lib/conn-log.svelte.ts';
  import { formatTime } from '../core/conn-log.ts';
  const repoUrl = `https://github.com/${build.repo}`;
  import { t, tn } from '../lib/i18n.svelte.ts';
  import { LANGUAGES } from '../core/i18n.ts';
  import { share } from '../lib/share.svelte.ts';
  import { sessions } from '../lib/session.svelte.ts';

  type Tab = 'voice' | 'video' | 'sharing' | 'sounds' | 'appearance' | 'accessibility' | 'files' | 'plugins' | 'identities' | 'shortcuts' | 'about';
  // onpopout: moves Settings to a window of its own; false if it could not be opened
  // windowed: this is that window. jump: a section asked for while it is open
  let { onclose, tab: initialTab = 'voice', onpopout, windowed = false, jump = null }:
    { onclose: () => void; tab?: Tab; onpopout?: (tab: Tab) => boolean; windowed?: boolean; jump?: { tab: Tab } | null } = $props();

  // svelte-ignore state_referenced_locally
  let tab = $state<Tab>(initialTab);
  const s = store.settings;
  let embedHosts = $state(s.embedHosts.join('\n'));

  // Public STUN servers to pick from; anything else is typed in
  const STUN_PRESETS = [
    { name: 'Google', url: 'stun.l.google.com:19302' },
    { name: 'Cloudflare', url: 'stun.cloudflare.com:3478' }
  ];
  let stunCustom = $state(!!s.stunServer && !STUN_PRESETS.some(p => p.url === s.stunServer));
  const stunChoice = $derived(stunCustom ? 'custom' : s.stunServer);
  function chooseStun(value: string) {
    stunCustom = value === 'custom';
    // Keep what was typed when switching to "another server"
    if (!stunCustom) s.stunServer = value;
    else if (STUN_PRESETS.some(p => p.url === s.stunServer)) s.stunServer = '';
    store.saveSettings();
  }
  // Changes apply right away
  function saveFiles() {
    s.embedHosts = embedHosts.split(/[\s,]+/).map(h => h.trim()).filter(Boolean);
    store.saveSettings();
  }
  // Each section opens at its top, not at the scroll position of the previous one
  let body = $state<HTMLDivElement>();
  function open(id: Tab) {
    tab = id;
    body?.scrollTo(0, 0);
  }
  $effect(() => { const j = jump; if (j) untrack(() => open(j.tab)); });

  // Most settings apply as they change; a field being typed in applies when it loses focus
  function commit() {
    (body?.ownerDocument.activeElement as HTMLElement | null)?.blur?.();
    saveFiles();
  }
  let note = $state('');
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  function saveNow() {
    commit();
    note = t('settings.saved');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (note = ''), 2000);
  }
  function popOut() {
    commit();
    if (onpopout?.(tab)) onclose();
    else note = t('settings.popupBlocked');
  }
  onDestroy(() => {
    clearTimeout(noteTimer);
    // Closed by the system's button, with no Done to save what was typed
    if (windowed) saveFiles();
  });
  // How much the kept files take, once the tab is open
  $effect(() => { if (tab === 'files') files.measure(); });

  const tabs: { id: Tab; label: string }[] = $derived([
    { id: 'voice', label: t('settings.tab.voice') },
    { id: 'video', label: t('settings.tab.video') },
    { id: 'sharing', label: t('settings.tab.sharing') },
    { id: 'sounds', label: t('settings.tab.sounds') },
    { id: 'appearance', label: t('settings.tab.appearance') },
    { id: 'accessibility', label: t('settings.tab.accessibility') },
    { id: 'files', label: t('settings.tab.files') },
    { id: 'plugins', label: t('settings.tab.plugins') },
    ...(native ? [{ id: 'identities' as Tab, label: t('settings.tab.identities') }] : []),
    { id: 'shortcuts', label: t('settings.tab.shortcuts') },
    { id: 'about', label: t('settings.tab.about') }
  ]);
  // The reset at the bottom of each tab; Identities has none
  const reset = $derived.by((): { what: string; changed: boolean; note?: string; run: () => void } | null => {
    switch (tab) {
      case 'voice': return {
        what: t('reset.what.voice'), changed: !voice.isDefault(), run: () => voice.reset(),
        note: t('reset.note.voice')
      };
      case 'video': return {
        what: t('reset.what.video'), changed: !store.isDefault('video'),
        run: () => { store.resetSettings('video'); share.setCams(sessions.active, s.autoCameras); }
      };
      case 'sharing': return {
        what: t('reset.what.sharing'), changed: !store.isDefault('sharing'),
        run: () => { store.resetSettings('sharing'); stunCustom = false; }
      };
      case 'sounds': return {
        what: t('reset.what.sounds'), changed: !store.isDefault('sounds') || !sounds.choicesAtDefaults(),
        run: () => { store.resetSettings('sounds'); sounds.resetChoices(); },
        note: t('reset.note.sounds')
      };
      case 'appearance': return {
        what: t('reset.what.appearance'), changed: !store.isDefault('appearance'), run: () => store.resetSettings('appearance'),
        note: t('reset.note.appearance')
      };
      case 'shortcuts': return { what: t('reset.what.shortcuts'), changed: !store.isDefault('shortcuts'), run: () => store.resetSettings('shortcuts') };
      case 'accessibility': return { what: t('reset.what.accessibility'), changed: !store.isDefault('accessibility'), run: () => store.resetSettings('accessibility') };
      case 'files': return {
        what: t('reset.what.files'), changed: !store.isDefault('files'),
        run: () => {
          store.resetSettings('files');
          embedHosts = s.embedHosts.join('\n');
          for (const one of sessions.list) { one.media.settingChanged(); one.media.applyVolume(); }
        },
        note: s.saveChatHistory
          ? t('reset.note.filesHistory')
          : t('reset.note.files')
      };
      case 'plugins': return {
        what: t('reset.what.plugins'), changed: !store.isDefault('plugins'), run: () => store.resetSettings('plugins'),
        note: t('reset.note.plugins')
      };
      case 'about': return updates.possible ? { what: t('reset.what.updates'), changed: !store.isDefault('about'), run: () => store.resetSettings('about') } : null;
      default: return null;
    }
  });
  let logCopied = $state(false);
  function copyLog(button: HTMLElement): void {
    const view = button.ownerDocument.defaultView ?? window;
    const header = [`mumh5 ${build.version}${build.commit ? ` ${build.commit.slice(0, 7)}` : ''}`, view.navigator.userAgent, ''];
    view.navigator.clipboard.writeText(connLog.text(header)).then(() => {
      logCopied = true;
      view.setTimeout(() => { logCopied = false; }, 1500);
    }, () => {});
  }
  const checkFailed = $derived(updates.error ? t('about.checkFailed', { error: reasonText(updates.error) }) : '');
  const checkedAt = $derived(updates.lastCheck ? new Date(updates.lastCheck).toLocaleString() : '');

  // Narrow layout: the tab row has no scrollbar; the wheel and dragging move it sideways
  function dragScroll(node: HTMLElement) {
    let startX = 0, startLeft = 0, down = false, moved = false;
    const view = node.ownerDocument.defaultView ?? window;
    const wheel = (e: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      node.scrollLeft += e.deltaY;
    };
    const press = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = true; moved = false; startX = e.clientX; startLeft = node.scrollLeft;
    };
    const move = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 5) return;
      moved = true;
      node.scrollLeft = startLeft - dx;
    };
    const release = () => { down = false; };
    // A drag must not count as a click on the tab under the pointer
    const click = (e: MouseEvent) => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } };
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('pointerdown', press);
    view.addEventListener('pointermove', move as EventListener);
    view.addEventListener('pointerup', release);
    node.addEventListener('click', click, true);
    return { destroy() {
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('pointerdown', press);
      view.removeEventListener('pointermove', move as EventListener);
      view.removeEventListener('pointerup', release);
      node.removeEventListener('click', click, true);
    } };
  }
</script>

<Modal title={t('settings.title')} onclose={() => { saveFiles(); onclose(); }} width={880} height={760} {windowed} bind:body>
  {#snippet actions()}
    {#if onpopout}
      <button class="icon-btn pop-settings" title={t('settings.popOut')} aria-label={t('settings.popOut')} onclick={popOut}><Icon name="popout" /></button>
    {/if}
  {/snippet}
  <div class="layout">
  <div class="tabs" role="tablist" use:dragScroll>
    {#each tabs as item (item.id)}
      <button role="tab" aria-selected={tab === item.id} class:active={tab === item.id} onclick={() => open(item.id)}>{item.label}</button>
    {/each}
  </div>

  <div class="pane" role="tabpanel">
  <!-- A section that fails says so, instead of taking all of Settings with it -->
  {#key tab}<svelte:boundary onerror={e => console.error('Settings section failed', e)}>
  {#if tab === 'voice'}
    <VoiceSettings />
  {:else if tab === 'video'}
    <VideoSettings />
  {:else if tab === 'shortcuts'}
    <ShortcutSettings />
  {:else if tab === 'sharing'}
    {#if mumpeerSupported()}
      <label for="s-share-route">{t('settings.shareRoute')}</label>
      <select id="s-share-route" bind:value={s.screenShareRoute} onchange={() => store.saveSettings()}>
        <option value="automatic">{t('settings.route.automatic')}</option>
        <option value="standard">{t('settings.route.standard')}</option>
        <option value="fallback">{t('settings.route.fallback')}</option>
        <option value="relay-only">{t('settings.route.relayOnly')}</option>
        <option value="direct-only">{t('settings.route.directOnly')}</option>
        <option value="off">{t('common.off')}</option>
      </select>
      <p class="help">{isWeb ? t('settings.shareRouteHelpWeb') : t('settings.shareRouteHelp')}</p>
    {/if}
    {#if desktop}
      <label for="s-relay-ports">{t('settings.relayPorts')} <span class="opt">{t('settings.optional')}</span></label>
      <input id="s-relay-ports" value={s.relayPorts} placeholder="8443" autocomplete="off"
        onchange={e => { e.currentTarget.value = s.relayPorts = relayPorts(e.currentTarget.value).filter(p => p !== 443).join(', '); store.saveSettings(); }} />
      <p class="help">{t('settings.relayPortsHelp')}</p>
    {/if}
    <label for="s-stun">{t('settings.stun')}</label>
    <select id="s-stun" value={stunChoice} onchange={e => chooseStun(e.currentTarget.value)}>
      <option value="">{isWeb ? t('settings.stunSite') : t('settings.stunNone')}</option>
      {#each STUN_PRESETS as p (p.url)}<option value={p.url}>{p.name} ({p.url})</option>{/each}
      <option value="custom">{t('settings.stunOther')}</option>
    </select>
    {#if stunChoice === 'custom'}
      <input class="stun-custom" bind:value={s.stunServer} onchange={() => store.saveSettings()} placeholder="stun.example.com:3478" autocomplete="off" aria-label={t('settings.stunAddress')} />
    {/if}
    <label for="s-relay">{t('settings.relay')} <span class="opt">{t('settings.optional')}</span></label>
    <input id="s-relay" bind:value={s.relayServer} onchange={() => { s.relayServer = s.relayServer.trim(); store.saveSettings(); }}
      placeholder={isWeb ? t('settings.relayThisSite') : 'https://voice.example.com'} autocomplete="off" />
    <p class="help">{t('settings.relayHelp')} {isWeb ? t('settings.relayHelpWeb') : t('settings.relayHelpDesktop')}</p>
    <p class="help">{t('settings.stunHelp')} {isWeb ? t('settings.stunHelpWeb') : t('settings.stunHelpDesktop')} {t('settings.stunHelpBlocked')}</p>
  {:else if tab === 'sounds'}
    <SoundSettings />
  {:else if tab === 'appearance'}
    <AppearanceSettings />
  {:else if tab === 'accessibility'}
    <label for="s-lang">{t('settings.language')}</label>
    <select id="s-lang" bind:value={s.language} onchange={() => store.saveSettings()}>
      <option value="auto">{t('settings.languageAuto')}</option>
      {#each LANGUAGES as l (l.id)}<option value={l.id}>{l.name}</option>{/each}
    </select>
    <p class="help">{t('settings.languageHelp')}</p>
    <label class="check"><input type="checkbox" bind:checked={s.lastChannel} onchange={() => store.saveSettings()} /> {t('settings.lastChannel')}</label>
    <p class="help">{t('settings.lastChannelHelp')}</p>
    <label class="check"><input type="checkbox" bind:checked={s.hints} onchange={() => store.saveSettings()} /> {t('settings.hints')}</label>
    <p class="help">{t('settings.hintsHelp')}</p>
  {:else if tab === 'files'}
    <h3>{t('settings.history')}</h3>
    <label class="check"><input type="checkbox" bind:checked={s.saveChatHistory} onchange={() => store.saveSettings()} /> {t('settings.saveHistory')}</label>
    <p class="help">{t('settings.historyHelp')}</p>
    <label for="s-history-hours">{t('settings.historyHours')}</label>
    <input id="s-history-hours" type="number" min="1" max="8760" step="1" disabled={!s.saveChatHistory} bind:value={s.chatHistoryHours}
      onchange={() => { s.chatHistoryHours = historyHours(s.chatHistoryHours); store.saveSettings(); }} />
    <p class="help">{t('settings.historyHoursHelp')}</p>
    <h3>{t('settings.files')}</h3>
    <p class="help">{t('settings.filesHelp')}</p>
    <label for="s-auto">{t('settings.autoDownload')}</label>
    <select id="s-auto" value={String(s.autoDownload)} onchange={e => { s.autoDownload = Number(e.currentTarget.value); saveFiles(); }}>
      <option value="0">{t('settings.autoDownloadNever')}</option>
      <option value="5">5 MB</option>
      <option value="20">20 MB</option>
      <option value="100">100 MB</option>
      <option value="500">500 MB</option>
    </select>
    <label class="check"><input type="checkbox" bind:checked={s.sendThumbnails} onchange={saveFiles} /> {t('settings.thumbnails')}</label>
    <label for="s-file-link">{t('settings.fileLink')}</label>
    <select id="s-file-link" bind:value={s.fileLink} onchange={saveFiles}>
      <option value="off">{t('settings.fileLinkOff')}</option>
      <option value="relay">{t('settings.fileLinkRelay')}</option>
      <option value="direct">{t('settings.fileLinkDirect')}</option>
    </select>
    <p class="help">{t('settings.fileLinkHelp')}</p>
    <div class="row kept">
      <p class="help">{t('settings.keptHelp')} {files.usage != null ? t('settings.keptUsage', { size: formatBytes(files.usage) }) : ''}</p>
      <button class="btn" disabled={!files.usage} onclick={() => files.clear()}>{t('settings.deleteKept')}</button>
    </div>

    <h3>{t('cm.title')}</h3>
    <label class="check"><input type="checkbox" bind:checked={s.mediaServer} onchange={() => { store.saveSettings(); for (const one of sessions.list) one.media.settingChanged(); }} /> {t('cm.use')}</label>
    <p class="help">{t('cm.useHelp')}</p>
    <h3>{t('settings.embeds')}</h3>
    <label for="s-media">{t('settings.mediaLinks')}</label>
    <select id="s-media" bind:value={s.mediaLinks} onchange={saveFiles}>
      <option value="click">{t('settings.mediaClick')}</option>
      <option value="off">{t('settings.plainLinks')}</option>
    </select>
    <label for="s-embed">{t('settings.embedHosts')}</label>
    <textarea id="s-embed" bind:value={embedHosts} onchange={saveFiles} rows="3" placeholder={t('settings.embedHostsPlaceholder')}></textarea>
    <p class="help">{t('settings.embedHostsHelp')}</p>
    <label for="s-lp">{t('settings.linkPreviews')}</label>
    <select id="s-lp" value={previewMode()} onchange={e => { s.linkPreviews = e.currentTarget.value as typeof s.linkPreviews; saveFiles(); }}>
      <option value="direct" disabled={!desktop}>{desktop ? t('settings.previewDirect') : t('settings.previewDirectWeb')}</option>
      <option value="off">{t('common.off')}</option>
    </select>
    <label for="s-yt">{t('settings.youtube')}</label>
    <select id="s-yt" bind:value={s.youtube} onchange={saveFiles}>
      <option value="off">{t('settings.plainLinks')}</option>
      <option value="click">{t('settings.youtubeClick')}</option>
      <option value="thumbnail">{t('settings.youtubeThumb')}</option>
    </select>
  {:else if tab === 'plugins'}
    <PluginSettings />
  {:else if tab === 'about'}
    <p class="about">mumh5 {build.version}{#if build.commit}, {t('about.build')} <code>{build.commit.slice(0, 7)}</code>{/if}</p>
    <p class="help">{t('about.intro')}</p>
    <p class="links">
      <a href={repoUrl} target="_blank" rel="noopener noreferrer">{t('about.repository')}</a>
      <a href="{repoUrl}/graphs/contributors" target="_blank" rel="noopener noreferrer">{t('about.contributors')}</a>
      <a href="{repoUrl}/issues" target="_blank" rel="noopener noreferrer">{t('about.report')}</a>
      <a href="{repoUrl}/blob/main/THIRD_PARTY_NOTICES.md" target="_blank" rel="noopener noreferrer">{t('about.licenses')}</a>
    </p>
    {#if updates.possible}
      <label class="check"><input type="checkbox" bind:checked={s.updateCheck} onchange={() => store.saveSettings()} /> {t('about.updateCheck')}</label>
      <p class="help">{updates.web
        ? t('about.updateHelpWeb')
        : t('about.updateHelp')}</p>
      <div class="row kept">
        <p class="help" role="status">
          {#if updates.install.phase === 'downloading'}{t('update.downloading', { percent: updates.install.percent })}
          {:else if updates.install.phase === 'ready'}{#if updates.outdated}{t('update.outdated')} <button class="link" onclick={() => updates.download()}>{t('update.install')}</button>{:else}{t('update.ready')}{/if} <button class="link" onclick={() => updates.restart()}>{t('update.restart')}</button>{#if updates.install.error} {t('update.failed', { error: updates.install.error })}{/if} {checkFailed}
          {:else if updates.checking}{t('about.checking')}
          {:else if updates.info?.newer && updates.web}{t('about.siteNewer')} <button class="link" onclick={() => updates.reload()}>{t('common.reload')}</button> {checkFailed}
          {:else if updates.info?.newer && updates.canInstall}{tn('about.newer', updates.info.changes)} <button class="link" onclick={() => updates.download()}>{t('update.install')}</button> <a href={updates.info.url} target="_blank" rel="noreferrer">{t('common.download')}</a>{#if updates.install.phase === 'error'} {t('update.failed', { error: updates.install.error })}{/if} {checkFailed}
          {:else if updates.info?.newer}{tn('about.newer', updates.info.changes)} <a href={updates.info.url} target="_blank" rel="noreferrer">{t('common.download')}</a> {checkFailed}
          {:else if checkFailed}{checkFailed}
          {:else if updates.info}{checkedAt ? t('about.upToDateAt', { time: checkedAt }) : t('about.upToDate')}
          {:else}{t('about.notChecked')}{/if}
        </p>
        <button class="btn" disabled={updates.checking} onclick={() => updates.check()}>{t('about.checkNow')}</button>
      </div>
      {#if updates.canInstall}<p class="help">{t('about.installNote')}</p>{/if}
    {:else}
      <p class="help">{isWeb ? t('about.siteUpdated') : t('about.noCommit')}</p>
    {/if}
    <h3>{t('about.log')}</h3>
    <p class="help">{t('about.logHelp')}</p>
    <div class="row kept">
      <button class="btn" disabled={!connLog.entries.length} onclick={e => copyLog(e.currentTarget)}>{logCopied ? t('common.copied') : t('common.copy')}</button>
      <button class="btn" disabled={!connLog.entries.length} onclick={() => connLog.clear()}>{t('common.clear')}</button>
    </div>
    <ol class="log" aria-label={t('about.log')}>
      {#each [...connLog.entries].reverse() as e}
        <li><time>{formatTime(e.at)}</time> {e.text}</li>
      {:else}
        <li class="none">{t('about.logEmpty')}</li>
      {/each}
    </ol>
    <h3>{t('about.credits')}</h3>
    <p class="help">{t('about.creditsHelp')}</p>
    <ul class="credits">
      {#each credits as c (c.name)}
        <li><a href={c.url} target="_blank" rel="noopener noreferrer">{c.name}</a> <span class="lic">{c.license}</span><br /><span class="what">{c.what}</span></li>
      {/each}
    </ul>
  {:else}
    <p class="help">{t('settings.identitiesHelp')}{isWeb ? ` ${t('settings.identitiesHelpWeb')}` : ''}</p>
    <IdentityList />
  {/if}
  {#snippet failed(error, retry)}
    <p class="failed">{t('settings.failed', { error: error instanceof Error ? error.message : String(error) })}</p>
    <button class="btn" onclick={retry}>{t('common.tryAgain')}</button>
  {/snippet}
  </svelte:boundary>{/key}
  {#if reset}
    <div class="reset"><ResetButton what={reset.what} changed={reset.changed} note={reset.note} onreset={reset.run} /></div>
  {/if}
  </div>
  </div>

  {#snippet footer()}
    <span class="foot-note" role="status">{note}</span>
    <button class="btn" onclick={saveNow}>{t('common.save')}</button>
    <button class="btn primary" onclick={() => { commit(); onclose(); }}>{t('common.done')}</button>
  {/snippet}
</Modal>

<style>
  .foot-note { align-self: center; margin-right: 4px; font-size: 13px; color: var(--text-dim); }
  /* Touch devices open a new window as a tab, which hides the app instead of showing it */
  @media (hover: none) { .pop-settings { display: none; } }
  /* Sections listed on the left, the open one beside them; a row of tabs on narrow windows */
  /* The dialog has a fixed height (Modal height), so it does not jump between sections */
  .layout { display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 28px; align-items: start; }
  .tabs { position: sticky; top: 0; display: flex; flex-direction: column; gap: 2px; padding-top: 6px; }
  .tabs button { padding: 7px 10px; text-align: left; color: var(--text-dim); font-weight: 500; white-space: nowrap; transition: background 120ms var(--ease), color 120ms var(--ease); }
  .tabs button:hover { background: var(--bg-hover); color: var(--text); }
  .tabs button.active { background: var(--bg-active); color: var(--text); font-weight: 600; box-shadow: inset 2px 0 0 var(--accent); }
  .pane { min-width: 0; }
  .reset { margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--line); }
  @media (max-width: 760px) {
    .layout { grid-template-columns: minmax(0, 1fr); gap: 0; }
    /* Stays at the top while the section scrolls under it; the body's 8px top padding is covered */
    .tabs { position: sticky; top: -8px; z-index: 1; flex-direction: row; overflow-x: auto; scrollbar-width: none; user-select: none;
      margin: -8px -24px 12px; padding: 8px 24px 0; background: var(--bg-1); border-bottom: 1px solid var(--line); }
    .tabs::-webkit-scrollbar { display: none; }
    .tabs button { padding: 8px 12px; }
    /* Slightly dimmer than --text-dim so the active tab stands out; 90% keeps every scheme above 4.5:1 on --bg-1 */
    .tabs button:not(.active) { color: color-mix(in srgb, var(--text-dim) 90%, var(--bg-1)); }
    .tabs button:not(.active):hover { color: var(--text); }
    .tabs button:hover { background: none; }
    /* Same weight as the others: a bolder active tab is wider and shifts the row on click */
    .tabs button.active { background: none; font-weight: 500; box-shadow: inset 0 -2px 0 var(--accent); }
  }
  h3 { margin: 24px 0 0; font-size: 15px; font-weight: 650; }
  .stun-custom { margin-top: 6px; }
  .opt { text-transform: none; font-weight: 400; letter-spacing: 0; color: var(--text-faint); }
  .help { margin: 10px 0 0; font-size: 13px; color: var(--text-dim); }
  .failed { margin: 10px 0; color: var(--danger); overflow-wrap: anywhere; }
  .row { display: flex; align-items: flex-end; gap: 8px; }
  .row.kept { align-items: center; margin-top: 10px; }
  .row.kept .help { flex: 1; margin: 0; }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin-top: 14px; }
  select:disabled, input:disabled { opacity: 0.5; }
  textarea { resize: vertical; }
  .about { margin: 6px 0 0; font-size: 14px; }
  .links { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 10px 0 0; font-size: 14px; }
  .log { list-style: none; margin: 10px 0 0; padding: 8px 10px; max-height: 240px; overflow: auto; border: 1px solid var(--line-strong); background: var(--bg-1); font: 12px/1.5 ui-monospace, monospace; display: flex; flex-direction: column; gap: 2px; }
  .log time { color: var(--text-faint); margin-right: 6px; }
  .log .none { color: var(--text-dim); }
  .credits { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
  .credits .lic { margin-left: 6px; font-size: 12px; color: var(--text-faint); }
  .credits .what { color: var(--text-dim); }
  .link { color: var(--link); font-size: inherit; }
</style>
