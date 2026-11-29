<script lang="ts">
  import { soundGroup, soundName } from '../lib/sound-labels.ts';
  import { onDestroy, onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { sounds, SOUND_EVENTS, type PackReport, type SoundEvent } from '../lib/audio/sounds.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { notifyPermission, askNotifyPermission } from '../lib/notify.ts';
  import { t, tn } from '../lib/i18n.svelte.ts';

  const s = sounds.settings;
  // Split where the file name goes, so a translation can place it anywhere
  const tsHelp = $derived(t('sounds.teamSpeak', { file: '\0' }).split('\0'));
  let picker: HTMLInputElement;
  let packPicker: HTMLInputElement;
  let folderPicker: HTMLInputElement;
  let zipPicker: HTMLInputElement;
  const groups = [...new Set(SOUND_EVENTS.map(e => e.group))];
  let target: SoundEvent | null = null;
  let report = $state<PackReport | null>(null);
  let error = $state('');
  let permission = $state(notifyPermission());
  const parked = $derived(SOUND_EVENTS.filter(e => s.custom[e.id]?.parked).length);

  // The clip lists need the packs, which nothing else loads until a sound plays
  onMount(() => { void sounds.prepare(); });
  onDestroy(() => sounds.flush());

  async function pokeNotify(on: boolean) {
    store.settings.pokeNotify = on;
    store.saveSettings();
    if (on) permission = await askNotifyPermission();
  }

  function choose(ev: SoundEvent) {
    target = ev;
    picker.click();
  }

  async function picked() {
    const f = picker.files?.[0];
    picker.value = '';
    if (!f || !target) return;
    await working(async () => {
      error = (await sounds.setCustom(target!, f)) ?? '';
      if (!error) void sounds.play(target!, true);
    });
  }

  async function working(action: () => Promise<void>) {
    sounds.busy = true;
    error = '';
    try { await action(); }
    catch (e) { error = (e as Error).message; }
    finally { sounds.busy = false; }
  }

  async function pack(input: HTMLInputElement) {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) await working(async () => { report = await sounds.loadPack(files); });
  }

  async function zip() {
    const files = [...(zipPicker.files ?? [])];
    zipPicker.value = '';
    if (files.length) await working(async () => {
      for (const file of files) report = await sounds.importZip(file);
    });
  }
</script>

<h3>{t('sounds.system')}</h3>
<label class="check" title={t('sounds.pokeHint')}><input type="checkbox" checked={store.settings.pokeNotify} onchange={e => pokeNotify(e.currentTarget.checked)} /> {t('sounds.poke')}</label>
{#if store.settings.pokeNotify && permission === 'denied'}<p class="help">{t('sounds.blocked')}</p>
{:else if store.settings.pokeNotify && permission === 'unsupported'}<p class="help">{t('common.notAvailable')}</p>{/if}

<h3 class="gap">{t('sounds.title')}</h3>
<fieldset disabled={!sounds.loaded || !sounds.clipsReady || sounds.busy}>
<label class="check"><input type="checkbox" checked={s.enabled} onchange={e => sounds.update({ enabled: e.currentTarget.checked })} /> {t('sounds.enable')}</label>
<label for="snd-vol">{t('sounds.volume', { percent: Math.round(s.volume * 100) })}</label>
<input id="snd-vol" type="range" min="0" max="1" step="0.05" value={s.volume} oninput={e => sounds.update({ volume: Number(e.currentTarget.value) })} />

<label for="snd-pack">{t('sounds.pack')}</label>
<div class="packselect">
  <select id="snd-pack" value={s.pack?.id ?? ''} onchange={e => working(async () => { await sounds.selectPack(e.currentTarget.value); report = null; })}>
    <option value="">{t('sounds.standardPack')}</option>
    {#each s.packs as pack (pack.id)}<option value={pack.id}>{pack.name}</option>{/each}
  </select>
  {#if s.pack?.id}<button class="btn" onclick={() => working(async () => { await sounds.removePack(s.pack!.id!); report = null; })}>{t('sounds.removePack')}</button>{/if}
</div>
<div class="packrow">
  <button class="btn" onclick={() => zipPicker.click()}>{t('sounds.importZip')}</button>
  <button class="btn" onclick={() => folderPicker.click()}>{t('sounds.loadFolder')}</button>
  <button class="btn" onclick={() => packPicker.click()}>{t('sounds.loadPack')}</button>
  <button class="btn" onclick={() => working(async () => { await sounds.resetAll(); report = null; })}>{t('sounds.resetAll')}</button>
  <button class="btn" onclick={() => sounds.quietDefaults()}>{t('sounds.quiet')}</button>
  {#if parked}<button class="btn" title={t('sounds.useFilesHint')} onclick={() => sounds.useCustom()}>{t('sounds.useFiles', { n: parked })}</button>{/if}
  <button class="btn" onclick={() => sounds.stop()}>{t('video.stopPreview')}</button>
  <input bind:this={zipPicker} type="file" accept=".zip,application/zip" multiple hidden onchange={zip} />
  <input bind:this={folderPicker} type="file" webkitdirectory multiple hidden onchange={() => pack(folderPicker)} />
  <input bind:this={packPicker} type="file" accept="audio/*,.wav,.mp3,.ogg,.opus,.flac,.m4a,.ini" multiple hidden onchange={() => pack(packPicker)} />
</div>
<p class="help">{t('sounds.pack')}: <strong>{s.pack?.name ?? t('sounds.standardPack')}</strong>. {tn('sounds.clips', sounds.packClips.length)}</p>
<p class="help">{t('sounds.libraryHelp')}</p>
<p class="help">{t('sounds.zipHelp')} <code>AudioNotification/SelfMute.wav</code>. {t('sounds.zipHelpMore')} {tsHelp[0]}<code>settings.ini</code>{tsHelp[1]}</p>
<p class="help">{t('sounds.quietHelp')}</p>
{#if !sounds.loaded || !sounds.clipsReady}<p class="help" role="status">{t('sounds.loading')}</p>{/if}
{#if sounds.busy}<p class="help" role="status">{t('sounds.saving')}</p>{/if}
{#if report}
  <div class="report">
    {#if report.assigned.length}<p>{t('sounds.assigned', { list: report.assigned.join('; ') })}</p>{/if}
    {#if report.unmatched.length}<p class="warn">{t('sounds.unmatched', { list: report.unmatched.join(', ') })}</p>{/if}
    {#if report.failed.length}<p class="warn">{t('sounds.skipped', { list: report.failed.join('; ') })}</p>{/if}
  </div>
{/if}
{#if error}<p class="error">{error}</p>{/if}
{#each sounds.errors as err (err)}<p class="error">{err}</p>{/each}

<input bind:this={picker} type="file" accept="audio/*,.wav,.mp3,.ogg,.opus,.flac,.m4a" hidden onchange={picked} />
{#each groups as g (g)}
<h4>{soundGroup(g)}</h4>
<ul class="events" class:disabled={!s.enabled}>
  {#each SOUND_EVENTS.filter(e => e.group === g) as e (e.id)}
    {@const custom = s.custom[e.id]}
    <li>
      <label class="check ev"><input type="checkbox" checked={sounds.isOn(e.id)} onchange={x => sounds.setOn(e.id, x.currentTarget.checked)} /> {soundName(e.id)}</label>
      {#if custom && !custom.parked}
        <span class="file" title={custom.name}>{custom.name}</span>
      {:else}
        <select class="clip" aria-label={t('sounds.clipFor', { name: soundName(e.id) })} title={sounds.clipFor(e.id) ?? t('sounds.shortTone')} value={sounds.selectedClip(e.id)}
          onchange={x => sounds.selectClip(e.id, x.currentTarget.value)}>
          <option value="">{t('sounds.automaticClip', { clip: sounds.automaticClip(e.id)?.split('/').at(-1) ?? t('sounds.shortToneLower') })}</option>
          {#each sounds.packClips as clip (clip)}<option value={clip}>{clip}</option>{/each}
        </select>
      {/if}
      <button class="icon-btn" title={t('common.play')} aria-label={t('sounds.playNamed', { name: soundName(e.id) })} onclick={() => sounds.play(e.id, true)}><Icon name="channel" size={16} /></button>
      {#if custom?.parked}<button class="link" title={t('sounds.useAgain', { name: custom.name })} onclick={() => sounds.useCustom(e.id)}>{t('sounds.useFile')}</button>{/if}
      <button class="link" onclick={() => choose(e.id)}>{t('common.chooseFile')}</button>
      {#if custom || s.clips?.[e.id]}<button class="link" onclick={() => working(() => sounds.reset(e.id))}>{t('common.reset')}</button>{/if}
    </li>
  {/each}
</ul>
{/each}
</fieldset>

<style>
  h3 { margin: 8px 0 0; font-size: 15px; font-weight: 650; }
  h3.gap { margin-top: 22px; }
  fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin-top: 10px; }
  input[type=range] { padding: 0; border: 0; background: transparent; accent-color: var(--accent); }
  .packrow { display: flex; align-items: center; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
  .packselect { display: flex; align-items: center; gap: 8px; }
  .packselect select { flex: 1; min-width: 0; }
  .packrow .btn { flex: none; }
  h4 { margin: 16px 0 0; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-dim); }
  .help { font-size: 12px; color: var(--text-dim); }
  code { font: 12px var(--mono); }
  .report { margin-top: 8px; font-size: 13px; color: var(--text-dim); }
  .report p { margin: 4px 0 0; }
  .warn { color: var(--warn); }
  .error { color: var(--danger); font-size: 13px; }
  .events { list-style: none; margin: 6px 0 0; padding: 0; border-top: 1px solid var(--line); }
  .events.disabled { opacity: 0.5; }
  .events li { display: flex; align-items: center; gap: 8px; padding: 4px 0; border-bottom: 1px solid var(--line); }
  .ev { flex: 1; margin: 0; min-width: 0; }
  .file { max-width: 160px; font-size: 12px; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .clip { width: 180px; min-width: 0; font-size: 12px; padding: 4px; }
  .link { color: var(--link); font-size: 13px; white-space: nowrap; }
  @media (max-width: 650px) {
    .events li { flex-wrap: wrap; }
    .ev { flex-basis: 100%; }
    .clip { flex: 1; }
  }
</style>
