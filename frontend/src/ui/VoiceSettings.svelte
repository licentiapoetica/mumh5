<script lang="ts">
  import { onDestroy } from 'svelte';
  import { voice, type NoiseEngine, type TransmitMode } from '../lib/audio/voice.svelte.ts';
  import { session, sessions } from '../lib/session.svelte.ts';
  import { inAndroidShell } from '../lib/android-shell.ts';
  import { t } from '../lib/i18n.svelte.ts';

  function setForceTcp(on: boolean) {
    voice.update({ forceTcp: on });
    for (const s of sessions.list) if (s.client) s.client.forceTcp = on;
  }

  const s = voice.settings;
  let capturing = $state(false);

  // Opening the settings starts audio so the meter and device names work before connecting
  voice.start();
  onDestroy(() => { if (voice.testing) voice.setTesting(false); if (session.status !== 'connected') voice.stop(); });

  const METER_MIN = -80;
  const pct = (db: number) => Math.max(0, Math.min(100, ((db - METER_MIN) / -METER_MIN) * 100));
  const open = $derived(voice.level > s.vadThreshold);

  const keyName = (code: string) => code
    .replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
    .replace('Backquote', t('voice.backtick')).replace(/([a-z])([A-Z])/g, '$1 $2');

  function captureKey(e: KeyboardEvent) {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code !== 'Escape') voice.update({ pttKey: e.code });
    capturing = false;
  }

  // The window these settings are in, which is not always the app's
  function keysHere(node: HTMLElement) {
    const view = node.ownerDocument.defaultView ?? window;
    const key = captureKey as EventListener;
    view.addEventListener('keydown', key, true);
    return { destroy: () => view.removeEventListener('keydown', key, true) };
  }

  const modes: { id: TransmitMode; label: string; help: string }[] = $derived([
    { id: 'vad', label: t('voice.mode.vad'), help: t('voice.mode.vadHelp') },
    { id: 'ptt', label: t('voice.mode.ptt'), help: t('voice.mode.pttHelp') },
    { id: 'continuous', label: t('voice.mode.continuous'), help: t('voice.mode.continuousHelp') }
  ]);
</script>

<div class="voice" use:keysHere>
  {#if voice.error}<p class="error">{voice.error}</p>{/if}

  <h3>{t('voice.devices')}</h3>
  <div class="grid">
    <div>
      <label for="v-in">{t('common.microphone')}</label>
      <select id="v-in" value={s.inputDevice} onchange={e => voice.update({ inputDevice: e.currentTarget.value })}>
        {#each voice.inputDevices as d (d.id)}<option value={d.id}>{d.label}</option>{:else}<option value="default">{t('common.systemDefault')}</option>{/each}
      </select>
    </div>
    <div>
      <label for="v-out">{t('voice.speakers')}</label>
      <select id="v-out" value={s.outputDevice} onchange={e => voice.update({ outputDevice: e.currentTarget.value })}>
        {#each voice.outputDevices as d (d.id)}<option value={d.id}>{d.label}</option>{:else}<option value="default">{t('common.systemDefault')}</option>{/each}
      </select>
    </div>
  </div>

  <h3>{t('voice.transmit')}</h3>
  <div class="modes" role="radiogroup" aria-label={t('voice.transmitMode')}>
    {#each modes as m (m.id)}
      <button role="radio" aria-checked={s.mode === m.id} class:active={s.mode === m.id} onclick={() => voice.update({ mode: m.id })}>
        <strong>{m.label}</strong><small>{m.help}</small>
      </button>
    {/each}
  </div>

  {#if s.mode === 'ptt'}
    <label for="v-ptt">{t('voice.pttKey')}</label>
    <div class="row">
      <button id="v-ptt" class="btn key" class:capturing onclick={() => (capturing = true)}>
        {capturing ? t('voice.pressKey') : keyName(s.pttKey)}
      </button>
      <span class="hint" class:on={voice.pttDown}>{voice.pttDown ? t('userBar.talking') : t('voice.holdKey')}</span>
    </div>
    <p class="help">{t('voice.pttHelpHotkeys')}</p>
  {/if}

  <label for="v-level">{s.mode === 'vad' ? t('voice.levelThreshold') : t('voice.level')}</label>
  <div class="meter" class:open={s.mode !== 'vad' || open} aria-hidden="true">
    <div class="fill" style:width="{pct(voice.level)}%"></div>
    {#if s.mode === 'vad'}<div class="mark" style:left="{pct(s.vadThreshold)}%"></div>{/if}
  </div>
  {#if s.mode === 'vad'}
    <input id="v-level" type="range" min={METER_MIN} max="0" step="1" value={s.vadThreshold}
      oninput={e => voice.update({ vadThreshold: Number(e.currentTarget.value) })} aria-label={t('voice.threshold')} />
    <p class="help">{t('voice.thresholdHelp', { db: s.vadThreshold })}</p>
    <label for="v-hold">{t('voice.hold', { ms: s.vadHoldMs })}</label>
    <input id="v-hold" type="range" min="100" max="1500" step="50" value={s.vadHoldMs}
      oninput={e => voice.update({ vadHoldMs: Number(e.currentTarget.value) })} />
  {/if}

  <div class="grid">
    <div>
      <label for="v-gain">{t('voice.micVolume', { percent: Math.round(s.inputGain * 100) })}</label>
      <input id="v-gain" type="range" min="0" max="3" step="0.05" value={s.inputGain}
        oninput={e => voice.update({ inputGain: Number(e.currentTarget.value) })} />
    </div>
    <div>
      <label for="v-vol">{t('voice.outputVolume', { percent: Math.round(s.outputVolume * 100) })}</label>
      <input id="v-vol" type="range" min="0" max="2" step="0.05" value={s.outputVolume}
        oninput={e => voice.update({ outputVolume: Number(e.currentTarget.value) })} />
    </div>
  </div>

  <div class="row test">
    <button class="btn" class:primary={voice.testing} onclick={() => voice.setTesting(!voice.testing)}>
      {voice.testing ? t('voice.stopTest') : t('voice.test')}
    </button>
    <span class="help">{voice.testing ? t('voice.testing') : t('voice.testHelp')}</span>
  </div>

  <h3>{t('voice.processing')}</h3>
  <label class="check"><input type="checkbox" checked={s.releaseMicMuted && !inAndroidShell()} disabled={inAndroidShell()} onchange={e => voice.update({ releaseMicMuted: e.currentTarget.checked })} /> {t('voice.releaseMic')}</label>
  {#if inAndroidShell()}
    <p class="help">{t('voice.releaseMicAndroid')}</p>
  {/if}
  <p class="help">{t('voice.releaseMicHelp')}{#if s.releaseMicMuted && voice.running} <strong>{voice.micOpen ? t('voice.micOpenNow') : t('voice.micReleasedNow')}</strong>{/if}</p>
  <label class="check"><input type="checkbox" checked={s.keepAwake} onchange={e => voice.update({ keepAwake: e.currentTarget.checked })} /> {t('voice.keepAwake')}</label>
  <p class="help">{t('voice.keepAwakeHelp')}</p>
  <label for="v-noise">{t('voice.noise')}</label>
  <select id="v-noise" value={s.noiseSuppression ? s.noiseEngine : 'off'}
    onchange={e => {
      const v = e.currentTarget.value;
      voice.update(v === 'off' ? { noiseSuppression: false } : { noiseSuppression: true, noiseEngine: v as NoiseEngine });
    }}>
    <option value="deepfilter">{t('voice.noiseStrong')}</option>
    <option value="browser">{t('voice.noiseBrowser')}</option>
    <option value="off">{t('common.off')}</option>
  </select>
  {#if s.noiseSuppression && s.noiseEngine === 'deepfilter'}
    <p class="help" class:warn={voice.denoise === 'failed' || voice.denoise === 'overloaded'} data-denoise={voice.denoise}>
      {#if voice.denoise === 'failed'}{t('voice.dfFailed')}
      {:else if voice.denoise === 'overloaded'}{t('voice.dfSlow')}
      {:else if voice.denoise === 'loading'}{t('voice.dfLoading')}
      {:else if voice.denoise === 'on'}{t('voice.dfOn')}
      {:else}{t('voice.dfIdle')}{/if}
    </p>
    <label for="v-dflimit">{t('voice.maxCut', { limit: s.denoiseLimit >= 100 ? t('voice.noLimit') : `${s.denoiseLimit} dB` })}</label>
    <input id="v-dflimit" type="range" min="10" max="100" step="5" value={s.denoiseLimit}
      onchange={e => voice.update({ denoiseLimit: Number(e.currentTarget.value) })} />
    <p class="help">{t('voice.maxCutHelp')}</p>
  {/if}
  <label class="check"><input type="checkbox" checked={s.echoCancellation} onchange={e => voice.update({ echoCancellation: e.currentTarget.checked })} /> {t('voice.echo')}</label>
  <label class="check"><input type="checkbox" checked={s.autoGainControl} onchange={e => voice.update({ autoGainControl: e.currentTarget.checked })} /> {t('voice.agc')}</label>

  <h3>{t('common.quality')}</h3>
  <div class="grid">
    <div>
      <label for="v-br">{t('voice.bitrate', { n: Math.round(s.bitrate / 1000) })}</label>
      <input id="v-br" type="range" min="8000" max="128000" step="4000" value={s.bitrate}
        oninput={e => voice.update({ bitrate: Number(e.currentTarget.value) })} />
      {#if voice.effectiveBitrate && voice.effectiveBitrate < s.bitrate && session.status === 'connected'}
        <p class="help warn">{t('voice.bitrateLimited', { n: Math.round(voice.effectiveBitrate / 1000) })}</p>
      {/if}
    </div>
    <div>
      <label for="v-frame">{t('voice.frame')}</label>
      <select id="v-frame" value={String(s.frameMs)} onchange={e => voice.update({ frameMs: Number(e.currentTarget.value) as 10 | 20 | 40 | 60 })}>
        <option value="10">{t('voice.frame10')}</option>
        <option value="20">{t('voice.frame20')}</option>
        <option value="40">40 ms</option>
        <option value="60">{t('voice.frame60')}</option>
      </select>
    </div>
  </div>
  <label class="check"><input type="checkbox" checked={s.forceTcp} onchange={e => setForceTcp(e.currentTarget.checked)} /> {t('voice.forceTcp')}</label>
  <label for="v-jit">{t('voice.jitter', { ms: s.jitterMs })}</label>
  <input id="v-jit" type="range" min="20" max="300" step="10" value={s.jitterMs}
    oninput={e => voice.update({ jitterMs: Number(e.currentTarget.value) })} />
  <p class="help">{t('voice.jitterHelp')}</p>

  {#if session.status === 'connected'}
    <h3>{t('voice.statistics')}</h3>
    {@const link = session.voiceTransport}
    <p class="help stats">{t('voice.stats', { sent: voice.stats.sent, received: voice.stats.received, decoded: voice.stats.decoded, lost: voice.stats.lost, transport: link.udp ? t('voice.udp', { ms: Math.round(link.rtt) }) : t('voice.tcpTunnel') })}</p>
  {/if}
</div>

<style>
  h3 { margin: 24px 0 0; font-size: 15px; font-weight: 650; }
  h3:first-of-type { margin-top: 8px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
  @media (max-width: 560px) { .grid { grid-template-columns: 1fr; } }
  .modes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 8px; }
  @media (max-width: 560px) { .modes { grid-template-columns: 1fr; } }
  .modes button { display: flex; flex-direction: column; gap: 2px; padding: 10px; text-align: left; background: var(--bg-0); border: 1px solid var(--line); }
  .modes button.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .modes small { color: var(--text-dim); font-size: 12px; }
  .row { display: flex; align-items: center; gap: 12px; }
  .key { min-width: 160px; }
  .key.capturing { border-color: var(--accent); color: var(--accent-hover); }
  .hint { font-size: 13px; color: var(--text-dim); }
  .hint.on { color: var(--speaking); font-weight: 600; }
  .meter { position: relative; height: 12px; background: var(--bg-0); border: 1px solid var(--line); overflow: hidden; }
  .fill { height: 100%; background: var(--text-faint); transition: width 50ms linear; }
  .meter.open .fill { background: var(--speaking); }
  .mark { position: absolute; top: -1px; bottom: -1px; width: 2px; background: var(--warn); }
  input[type=range] { padding: 0; border: 0; background: transparent; accent-color: var(--accent); }
  .test { margin-top: 14px; }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin-top: 10px; }
  .help { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .warn { color: var(--warn); }
  .error { color: var(--danger); margin: 8px 0 0; }
</style>
