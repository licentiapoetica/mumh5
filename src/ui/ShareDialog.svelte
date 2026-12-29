<script lang="ts">
  import { onDestroy } from 'svelte';
  import Modal from './Modal.svelte';
  import { uniqueBy } from '../core/unique.ts';
  import { share, QUALITY, RESOLUTIONS, CAPTURE_FPS, type ShareKind } from '../lib/share.svelte.ts';
  import { desktop, type ScreenSource } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { cameraError, openCamera } from '../lib/camera.ts';
  import { t } from '../lib/i18n.svelte.ts';

  // Everything is chosen here, with a preview, before anything is sent: what to show, which
  // sound goes with it and the quality. In a browser, and on Wayland, the system's own dialog
  // picks the screen or window. While a screen is shared, the same dialog changes that share.
  let { onclose }: { onclose: () => void } = $props();
  const target = share.dialog!;
  const changing = share.screenOn && share.host === target;

  let info = $state<{ portal: boolean; audio: 'pipewire' | 'loopback' | 'browser' | 'none'; micLabel: string }>({ portal: true, audio: desktop ? 'none' : 'browser', micLabel: '' });
  // What to show: the screen (or a window), or a camera
  // Phones have no screen capture in the browser; there the camera is the only choice
  const canScreen = !!navigator.mediaDevices?.getDisplayMedia;
  let kind = $state<ShareKind>(canScreen ? 'screen' : 'camera');
  let cameras = $state<MediaDeviceInfo[]>([]);
  let camera = $state('');
  let sources = $state<ScreenSource[]>([]);
  let selected = $state('');
  let preview = $state.raw<MediaStream | null>(null);
  let apps = $state<string[]>([]);
  // '' none, 'all' everything, 'app:<name>' one program
  const soundBefore = changing ? share.soundChoice : '';
  let audio = $state(soundBefore);
  // Saved only on Start or Apply, so Cancel leaves a running share as it is
  let quality = $state(store.settings.shareQuality);
  let resolution = $state(store.settings.shareResolution);
  let content = $state(store.settings.shareContent);
  // In a browser the sound comes with the picture, so a change starts from what is shared now
  let browserAudio = $state(changing && !!share.stream?.getAudioTracks().length);
  let busy = $state(false);
  let error = $state('');
  let handedOver = false;
  let video = $state<HTMLVideoElement>();
  const shown = $derived(preview ?? (changing ? share.stream : null));
  $effect(() => { if (video) video.srcObject = shown; });

  let listing = $state(false);
  async function loadSources() {
    if (!desktop) return;
    listing = true;
    try {
      sources = (await desktop.screenSources(false)).sources;
    } finally {
      listing = false;
    }
    // Pictures follow when they are ready
    const pictures = new Map((await desktop.screenSources(true)).sources.map(s => [s.id, s.thumbnail]));
    sources = sources.map(s => ({ ...s, thumbnail: pictures.get(s.id) ?? s.thumbnail }));
  }
  const loadApps = async () => { if (desktop && info.audio === 'pipewire') apps = await desktop.shareAudioApps(); };

  if (desktop) {
    desktop.shareInfo().then(async i => {
      info = i;
      loadApps();
      if (!i.portal) await loadSources();
    });
  }

  // Counts what was asked for: a capture can come up after the dialog closed or something else was
  // chosen, and must not stay on or be shared then
  let run = 0;
  function dropPreview() {
    run++;
    preview?.getTracks().forEach(t => t.stop());
    preview = null;
  }

  // The stream once it is the preview, or null when nobody wants it any more
  async function capture(open: () => Promise<MediaStream>): Promise<MediaStream | null> {
    dropPreview();
    const mine = run;
    try {
      const stream = await open();
      if (mine === run) return preview = stream;
      stream.getTracks().forEach(t => t.stop());
    } catch (e) {
      if (mine === run) throw e;
    }
    return null;
  }

  async function show(id: string) {
    error = '';
    selected = id;
    try {
      await capture(() => {
        desktop!.pickScreenSource(id);
        return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: CAPTURE_FPS }, audio: false });
      });
    } catch (e) {
      error = t('share.captureThisFailed', { error: (e as Error).message });
    }
  }

  async function showCamera(deviceId = camera || store.settings.cameraDevice) {
    error = '';
    try {
      // The saved camera may be unplugged; nothing is sent yet, so the default one is shown instead
      const stream = await capture(() => openCamera(deviceId).catch(e => {
        if (!camera && deviceId && (e as Error).name === 'OverconstrainedError') return openCamera('');
        throw e;
      }));
      if (!stream) return;
      // Names are only given out once a camera was allowed
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (preview !== stream) return;
      cameras = uniqueBy(devices.filter(d => d.kind === 'videoinput'), d => d.deviceId);
      camera = stream.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId;
    } catch (e) {
      error = cameraError(e);
    }
  }

  if (!canScreen) showCamera();

  function setKind(next: ShareKind) {
    if (kind === next) return;
    kind = next;
    selected = '';
    dropPreview();
    error = '';
    if (next === 'camera') showCamera();
  }

  // The system's or the browser's picker
  async function chooseElsewhere() {
    error = '';
    try {
      if (desktop) {
        const asked = run;
        const { sources: picked } = await desktop.screenSources(false);
        if (asked !== run || !picked.length) return;
        sources = picked;
        await show(picked[0].id);
      } else {
        await capture(() => navigator.mediaDevices.getDisplayMedia({ video: { frameRate: CAPTURE_FPS }, audio: browserAudio }));
      }
    } catch (e) {
      if ((e as Error).name !== 'NotAllowedError') error = t('share.captureScreenFailed', { error: (e as Error).message });
    }
  }

  // The virtual microphone shows up as a recording device a moment after it is created
  async function virtualMic(): Promise<MediaStreamTrack> {
    const find = async () => (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audioinput' && d.label.includes(info.micLabel));
    let device = await find();
    for (let i = 0; i < 20 && !device; i++) {
      await new Promise(r => setTimeout(r, 150));
      device = await find();
    }
    if (!device) throw new Error(t('share.noCaptureDevice'));
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: device.deviceId }, echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: 2 }
    });
    return s.getAudioTracks()[0];
  }

  function saveChoices() {
    Object.assign(store.settings, { shareQuality: quality, shareResolution: resolution, shareContent: content });
    store.saveSettings();
  }

  // System sound comes with a capture request; only its audio track is kept
  async function loopback(): Promise<MediaStreamTrack | undefined> {
    desktop!.pickScreenSource(selected || sources[0]?.id || '');
    const extra = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    extra.getVideoTracks().forEach(t => t.stop());
    return extra.getAudioTracks()[0];
  }

  const virtualTarget = () => audio === 'all' ? { kind: 'all' as const } : { kind: 'app' as const, name: audio.slice(4) };

  async function start() {
    if (!preview) return;
    if (kind === 'camera' && !(await share.confirmDirectShare())) return;
    if (!preview || share.dialog !== target) return;
    const stream = preview;
    busy = true;
    error = '';
    let usesVirtualMic = false;
    let sound: MediaStreamTrack | undefined;
    try {
      // A camera comes without extra sound: your voice already goes through the voice chat
      if (kind === 'camera') { /* nothing to add */ }
      else if (audio && info.audio === 'pipewire') {
        usesVirtualMic = true;
        await desktop!.shareAudioStart(virtualTarget());
        sound = await virtualMic();
      } else if (audio && info.audio === 'loopback') sound = await loopback();
    } catch (e) {
      if (usesVirtualMic) desktop!.shareAudioStop();
      error = t('share.soundFailed', { error: (e as Error).message });
      busy = false;
      return;
    }
    // Closed, or another source chosen, while the sound was starting
    if (preview !== stream || share.dialog !== target) {
      sound?.stop();
      if (usesVirtualMic) desktop!.shareAudioStop();
      busy = false;
      return;
    }
    if (sound) stream.addTrack(sound);
    handedOver = true;
    saveChoices();
    share.go(target, stream, usesVirtualMic, kind, kind === 'screen' ? audio : '');
    onclose();
  }

  async function apply() {
    busy = true;
    error = '';
    // undefined keeps the sound as it is, null ends it
    let sound: MediaStreamTrack | null | undefined;
    let usesVirtualMic = share.usesVirtualMic;
    try {
      if (!desktop) {
        // The browser's picker gives sound together with the picture
        if (preview) sound = preview.getAudioTracks()[0] ?? null;
      } else if (audio !== soundBefore) {
        if (!audio) { sound = null; usesVirtualMic = false; }
        else if (info.audio === 'pipewire') {
          // A running virtual microphone only gets other programs linked to it
          await desktop.shareAudioStart(virtualTarget());
          if (!soundBefore) { usesVirtualMic = true; sound = await virtualMic(); }
        } else if (info.audio === 'loopback') sound = await loopback() ?? null;
      }
    } catch (e) {
      if (!soundBefore && info.audio === 'pipewire') desktop!.shareAudioStop();
      error = t('share.soundFailed', { error: (e as Error).message });
      busy = false;
      return;
    }
    // Cancelled while waiting: change() lets go of what was captured and the settings stay
    if (share.dialog === target) saveChoices();
    handedOver = true;
    // The sound travels on its own; the picture's stream is only the picture
    const picture = preview ? new MediaStream(preview.getVideoTracks()) : null;
    if (preview && !desktop) preview.getAudioTracks().slice(1).forEach(t => t.stop());
    await share.change(target, picture, sound, usesVirtualMic, audio);
    onclose();
  }

  onDestroy(() => { run++; if (!handedOver) dropPreview(); });
</script>

<Modal title={changing ? t('share.changeTitle') : t('share.title')} {onclose} width={760}>
  <p class="help">{changing ? t('share.changeHelp') : t('share.help')}</p>

  {#if !changing}
  <div class="kinds" role="tablist" aria-label={t('share.what')}>
    <button role="tab" aria-selected={kind === 'screen'} class:active={kind === 'screen'} disabled={!canScreen}
      title={canScreen ? undefined : t('share.noScreenCapture')} onclick={() => setKind('screen')}>{t('share.screenOrWindow')}</button>
    <button role="tab" aria-selected={kind === 'camera'} class:active={kind === 'camera'} onclick={() => setKind('camera')}>{t('common.camera')}</button>
  </div>
  {/if}

  {#if !canScreen}<p class="help">{t('share.cameraOnly')}</p>{/if}
  {#if kind === 'camera'}
    <label for="sh-cam">{t('common.camera')}</label>
    <select id="sh-cam" value={camera} onchange={e => showCamera(e.currentTarget.value)} disabled={!cameras.length}>
      {#each cameras as c, i (c.deviceId)}<option value={c.deviceId}>{c.label || t('video.cameraN', { n: i + 1 })}</option>{:else}<option value="">{error ? t('common.none') : t('share.askingCamera')}</option>{/each}
    </select>
  {:else if !desktop && info.audio === 'browser'}
    <label class="check"><input type="checkbox" bind:checked={browserAudio} disabled={!!preview} /> {t('share.includeSound')}</label>
    {#if changing}<p class="help">{t('share.soundChangeHelp')}</p>{/if}
  {/if}

  {#if kind === 'camera'}
    <!-- chosen above -->
  {:else if desktop && !info.portal}
    <div class="row head"><label for="sh-src">{t('share.screenOrWindow')}</label><button class="link" onclick={loadSources}>{t('common.refresh')}</button></div>
    <ul class="sources" id="sh-src">
      {#each sources as s (s.id)}
        <li>
          <button class:active={selected === s.id} aria-pressed={selected === s.id} onclick={() => show(s.id)}>
            {#if s.thumbnail}<img src={s.thumbnail} alt="" />{:else}<span class="blank"></span>{/if}
            <span class="name">{s.name}</span>
          </button>
        </li>
      {:else}
        <li class="dim">{listing ? t('share.looking') : t('share.nothingFound')}</li>
      {/each}
    </ul>
  {:else}
    <div class="row"><button class="btn" onclick={chooseElsewhere}>{shown ? t('share.chooseAnother') : t('share.choose')}</button></div>
  {/if}

  <span class="label">{t('common.preview')}</span>
  <div class="preview">
    <!-- svelte-ignore a11y_media_has_caption -->
    <video bind:this={video} class:mirror={kind === 'camera' && store.settings.cameraMirror && preview?.getVideoTracks()[0]?.getSettings().facingMode !== 'environment'} autoplay playsinline muted></video>
    {#if !shown}<p>{t('share.nothingChosen')}</p>{/if}
  </div>

  <div class="row two">
    {#if desktop && kind === 'screen'}
      <div>
        <label for="sh-audio">{t('share.sound')}</label>
        {#if info.audio === 'pipewire'}
          <select id="sh-audio" bind:value={audio} onfocus={loadApps}>
            <option value="">{t('share.noSound')}</option>
            <option value="all">{t('share.allButApp')}</option>
            {#each apps as a (a)}<option value={`app:${a}`}>{a}</option>{/each}
            <!-- The program being heard may be quiet right now -->
            {#if soundBefore.startsWith('app:') && !apps.includes(soundBefore.slice(4))}<option value={soundBefore}>{soundBefore.slice(4)}</option>{/if}
          </select>
        {:else if info.audio === 'loopback'}
          <select id="sh-audio" bind:value={audio}>
            <option value="">{t('share.noSound')}</option>
            <option value="all">{t('share.wholeSystem')}</option>
          </select>
        {:else}
          <select id="sh-audio" disabled><option>{t('share.soundUnavailable')}</option></select>
        {/if}
      </div>
    {/if}
    {#if kind === 'screen'}
      <div>
        <label for="sh-quality">{t('common.quality')}</label>
        <select id="sh-quality" bind:value={quality}>
          {#each Object.entries(QUALITY) as [id, q] (id)}<option value={id}>{q.label}</option>{/each}
        </select>
      </div>
      <div title={t('share.resolutionHint')}>
        <label for="sh-resolution">{t('common.resolution')}</label>
        <select id="sh-resolution" bind:value={resolution}>
          {#each ['full', '1440', '1080', '720'] as const as id (id)}<option value={id}>{RESOLUTIONS[id]}</option>{/each}
        </select>
      </div>
      <div title={t('share.optimizeHint')}>
        <label for="sh-content">{t('share.optimize')}</label>
        <select id="sh-content" bind:value={content}>
          <option value="detail">{t('share.sharpText')}</option>
          <option value="motion">{t('share.motion')}</option>
        </select>
      </div>
    {/if}
  </div>
  {#if kind === 'camera'}<p class="help">{t('share.cameraSettingsHelp')}</p>{/if}

  {#if error}<p class="err">{error}</p>{/if}
  {#if kind === 'camera' && error}<div class="row"><button class="btn" onclick={() => showCamera()}>{t('share.retryCamera')}</button></div>{/if}

  {#snippet footer()}
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    {#if changing}
      <button class="btn primary" disabled={busy} onclick={apply}>{busy ? t('share.applying') : t('common.apply')}</button>
    {:else}
      <button class="btn primary" disabled={!preview || busy} onclick={start}>{busy ? t('share.starting') : t('share.start')}</button>
    {/if}
  {/snippet}
</Modal>

<style>
  .help { margin: 8px 0 0; font-size: 13px; color: var(--text-dim); }
  .kinds { display: flex; gap: 2px; margin-top: 12px; border-bottom: 1px solid var(--line); }
  .kinds button { padding: 6px 14px; color: var(--text-dim); font-weight: 600; }
  .kinds button.active { color: var(--text); box-shadow: inset 0 -2px 0 var(--accent); }
  .row { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
  .row.head { justify-content: space-between; margin-top: 0; }
  .row.two { flex-wrap: wrap; align-items: flex-end; gap: 12px; }
  .row.two > div { flex: 1 1 150px; min-width: 0; }
  .label { display: block; font-size: 13px; font-weight: 600; color: var(--text-dim); margin: 16px 0 6px; }
  .link { color: var(--link); font-size: 13px; margin-top: 8px; }
  .sources { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; max-height: 190px; overflow-y: auto; }
  .sources button { width: 100%; display: flex; flex-direction: column; gap: 4px; padding: 6px; text-align: left; border: 1px solid var(--line); background: var(--bg-0); }
  .sources button:hover { border-color: var(--text-faint); }
  .sources button.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  img, .blank { width: 100%; aspect-ratio: 16 / 9; object-fit: contain; background: #000; display: block; }
  .name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .preview { position: relative; background: #000; aspect-ratio: 16 / 9; max-height: 240px; margin: 0 auto; width: 100%; }
  .preview video { width: 100%; height: 100%; object-fit: contain; display: block; }
  /* Your own camera as a mirror shows you; a camera facing away is left as it is */
  .preview video.mirror { transform: scaleX(-1); }
  .preview p { position: absolute; inset: 0; margin: 0; display: flex; align-items: center; justify-content: center; color: #aaa; font-size: 13px; }
  .check { display: flex; align-items: center; gap: 8px; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: 14px; color: var(--text); margin-top: 12px; }
  .dim { color: var(--text-dim); font-size: 13px; }
  .err { color: var(--danger); font-size: 13px; margin: 10px 0 0; }
</style>
