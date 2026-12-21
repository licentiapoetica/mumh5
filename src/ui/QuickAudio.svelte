<script lang="ts">
  import { voice, type TransmitMode } from '../lib/audio/voice.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';
  import { settingsWindow } from '../lib/settings-window.svelte.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { captionHeight } from '../lib/caption-height.ts';

  const q = $derived(ui.quickAudio!);
  const s = voice.settings;
  let el: HTMLDivElement | undefined = $state();
  let pos = $state({ x: 0, y: 0 });

  voice.refreshDevices();

  // Under the button it came from; above it when the button is near the bottom of the window
  $effect(() => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = q.bottom + 8;
    pos = {
      x: Math.max(8, Math.min(q.x - r.width / 2, window.innerWidth - r.width - 8)),
      y: Math.max(captionHeight() + 8, below + r.height <= window.innerHeight - 8 ? below : q.top - r.height - 8)
    };
  });

  // The button stays lit while its popup is open; the catcher takes its real hover away
  $effect(() => {
    const button = q.anchor;
    button.dataset.quickOpen = '';
    return () => { delete button.dataset.quickOpen; };
  });

  const close = () => (ui.quickAudio = null);
  const METER_MIN = -80;
  const pct = (db: number) => Math.max(0, Math.min(100, ((db - METER_MIN) / -METER_MIN) * 100));
  const modes: { id: TransmitMode; label: string }[] = $derived([
    { id: 'vad', label: t('voice.mode.activity') }, { id: 'ptt', label: t('voice.mode.ptt') }, { id: 'continuous', label: t('voice.mode.continuous') }
  ]);
</script>

<svelte:window onkeydown={e => { if (e.key === 'Escape') close(); }} onresize={close} />

<div class="catcher" role="presentation" onmousedown={close} oncontextmenu={e => { e.preventDefault(); close(); }}></div>
<div class="pop" role="dialog" aria-label={q.kind === 'input' ? t('common.microphone') : t('quickAudio.output')} bind:this={el} style:left="{pos.x}px" style:top="{pos.y}px">
  {#if q.kind === 'input'}
    <label for="qa-in">{t('common.microphone')}</label>
    <select id="qa-in" value={s.inputDevice} onchange={e => voice.update({ inputDevice: e.currentTarget.value })}>
      {#each voice.inputDevices as d (d.id)}<option value={d.id}>{d.label}</option>{:else}<option value="default">{t('common.systemDefault')}</option>{/each}
    </select>
    <label for="qa-gain">{t('quickAudio.inputVolume', { percent: Math.round(s.inputGain * 100) })}</label>
    <input id="qa-gain" type="range" min="0" max="3" step="0.05" value={s.inputGain}
      oninput={e => voice.update({ inputGain: Number(e.currentTarget.value) })} />
    <div class="meter" aria-hidden="true"><div class="fill" class:open={s.mode !== 'vad' || voice.level > s.vadThreshold} style:width="{pct(voice.level)}%"></div></div>
    <div class="modes" role="radiogroup" aria-label={t('voice.transmitMode')}>
      {#each modes as m (m.id)}
        <button role="radio" aria-checked={s.mode === m.id} class:active={s.mode === m.id} onclick={() => voice.update({ mode: m.id })}>{m.label}</button>
      {/each}
    </div>
    <label class="check"><input type="checkbox" checked={s.noiseSuppression} onchange={e => voice.update({ noiseSuppression: e.currentTarget.checked })} /> {t('voice.noise')}</label>
  {:else}
    <label for="qa-out">{t('quickAudio.outputDevice')}</label>
    <select id="qa-out" value={s.outputDevice} onchange={e => voice.update({ outputDevice: e.currentTarget.value })}>
      {#each voice.outputDevices as d (d.id)}<option value={d.id}>{d.label}</option>{:else}<option value="default">{t('common.systemDefault')}</option>{/each}
    </select>
    <label for="qa-vol">{t('voice.outputVolume', { percent: Math.round(s.outputVolume * 100) })}</label>
    <input id="qa-vol" type="range" min="0" max="2" step="0.05" value={s.outputVolume}
      oninput={e => voice.update({ outputVolume: Number(e.currentTarget.value) })} />
  {/if}
  <button class="more" onclick={() => { close(); settingsWindow.show('voice'); ui.settingsTab = 'voice'; ui.settingsOpen = true; }}>{t('quickAudio.voiceSettings')}</button>
  {#if q.tools}<button class="more" onclick={() => { const tools = q.tools!; close(); ui.toolbarEdit = tools; }}>{t('common.customizeToolbar')}</button>{/if}
</div>

<style>
  .catcher { position: fixed; inset: var(--caption-h, 0px) 0 0; z-index: 200; }
  .pop { position: fixed; z-index: 201; width: 260px; max-height: calc(100dvh - 16px - var(--caption-h, 0px)); overflow-y: auto; padding: 12px 14px 10px; background: var(--bg-1); border: 1px solid var(--line-strong); }
  label { margin-top: 10px; }
  label:first-child { margin-top: 0; }
  select { font-size: 13px; padding: 6px 8px; }
  input[type=range] { padding: 0; border: 0; background: transparent; accent-color: var(--accent); }
  .meter { height: 6px; background: var(--bg-3); margin-top: 4px; overflow: hidden; }
  .fill { height: 100%; background: var(--text-faint); transition: width 50ms linear; }
  .fill.open { background: var(--speaking); }
  .modes { display: flex; gap: 2px; margin-top: 10px; }
  .modes button { flex: 1; padding: 5px 4px; font-size: 12px; background: var(--bg-3); color: var(--text-dim); }
  .modes button.active { background: var(--accent); color: var(--accent-text); }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 13px; color: var(--text); margin-top: 10px; }
  .more { display: block; width: 100%; margin-top: 10px; padding: 6px 0 0; border-top: 1px solid var(--line); text-align: left; font-size: 13px; color: var(--link); }
</style>
