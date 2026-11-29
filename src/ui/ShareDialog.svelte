<script lang="ts">
  import { onDestroy } from 'svelte';
  import Modal from './Modal.svelte';
  import { share, QUALITY, RESOLUTIONS, CAPTURE_FPS, type ShareKind } from '../lib/share.svelte.ts';
  import { desktop, type ScreenSource } from '../lib/native.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { cameraError, openCamera } from '../lib/camera.ts';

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

  function dropPreview() {
    preview?.getTracks().forEach(t => t.stop());
    preview = null;
  }

  async function show(id: string) {
    error = '';
    dropPreview();
    selected = id;
    try {
      desktop!.pickScreenSource(id);
      preview = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: CAPTURE_FPS }, audio: false });
    } catch (e) {
      error = `Could not capture this: ${(e as Error).message}`;
    }
  }

  async function showCamera(deviceId = camera || store.settings.cameraDevice) {
    error = '';
    dropPreview();
    try {
      // The saved camera may be unplugged; nothing is sent yet, so the default one is shown instead
      preview = await openCamera(deviceId).catch(e => {
        if (!camera && deviceId && (e as Error).name === 'OverconstrainedError') return openCamera('');
        throw e;
      });
      // Names are only given out once a camera was allowed
      cameras = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      camera = preview.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId;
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
        const { sources: picked } = await desktop.screenSources(false);
        if (!picked.length) return;
        sources = picked;
        await show(picked[0].id);
      } else {
        dropPreview();
        preview = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: CAPTURE_FPS }, audio: browserAudio });
      }
    } catch (e) {
      if ((e as Error).name !== 'NotAllowedError') error = `Could not capture the screen: ${(e as Error).message}`;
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
    if (!device) throw new Error('The audio capture device did not appear.');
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
    busy = true;
    error = '';
    let usesVirtualMic = false;
    try {
      // A camera comes without extra sound: your voice already goes through the voice chat
      if (kind === 'camera') { /* nothing to add */ }
      else if (audio && info.audio === 'pipewire') {
        usesVirtualMic = true;
        await desktop!.shareAudioStart(virtualTarget());
        preview.addTrack(await virtualMic());
      } else if (audio && info.audio === 'loopback') {
        const track = await loopback();
        if (track) preview.addTrack(track);
      }
    } catch (e) {
      if (usesVirtualMic) desktop!.shareAudioStop();
      error = `Could not capture the sound: ${(e as Error).message}`;
      busy = false;
      return;
    }
    handedOver = true;
    saveChoices();
    share.go(target, preview, usesVirtualMic, kind, kind === 'screen' ? audio : '');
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
      error = `Could not capture the sound: ${(e as Error).message}`;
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

  onDestroy(() => { if (!handedOver) dropPreview(); });
</script>

<Modal title={changing ? 'Change your screen share' : 'Share your screen'} {onclose} width={760}>
  <p class="help">{changing ? 'Viewers keep watching. Nothing changes until you press Apply.' : 'mumh5 users in your channel can watch. Nothing is sent until you press Start sharing.'}</p>

  {#if !changing}
  <div class="kinds" role="tablist" aria-label="What to share">
    <button role="tab" aria-selected={kind === 'screen'} class:active={kind === 'screen'} disabled={!canScreen}
      title={canScreen ? undefined : 'This browser cannot capture the screen'} onclick={() => setKind('screen')}>Screen or window</button>
    <button role="tab" aria-selected={kind === 'camera'} class:active={kind === 'camera'} onclick={() => setKind('camera')}>Camera</button>
  </div>
  {/if}

  {#if !canScreen}<p class="help">This browser cannot capture the screen (no browser on Android or iOS can), so only a camera can be shared from here. Watching other people's screens works.</p>{/if}
  {#if kind === 'camera'}
    <label for="sh-cam">Camera</label>
    <select id="sh-cam" value={camera} onchange={e => showCamera(e.currentTarget.value)} disabled={!cameras.length}>
      {#each cameras as c, i (c.deviceId)}<option value={c.deviceId}>{c.label || `Camera ${i + 1}`}</option>{:else}<option value="">{error ? 'None' : 'Asking for the camera...'}</option>{/each}
    </select>
  {:else if !desktop && info.audio === 'browser'}
    <label class="check"><input type="checkbox" bind:checked={browserAudio} disabled={!!preview} /> Include sound (the browser offers what it can share, usually a tab's sound)</label>
    {#if changing}<p class="help">Changing the sound takes effect when you choose a screen or window again.</p>{/if}
  {/if}

  {#if kind === 'camera'}
    <!-- chosen above -->
  {:else if desktop && !info.portal}
    <div class="row head"><label for="sh-src">Screen or window</label><button class="link" onclick={loadSources}>Refresh</button></div>
    <ul class="sources" id="sh-src">
      {#each sources as s (s.id)}
        <li>
          <button class:active={selected === s.id} aria-pressed={selected === s.id} onclick={() => show(s.id)}>
            {#if s.thumbnail}<img src={s.thumbnail} alt="" />{:else}<span class="blank"></span>{/if}
            <span class="name">{s.name}</span>
          </button>
        </li>
      {:else}
        <li class="dim">{listing ? 'Looking for screens and windows...' : 'Nothing found. Try Refresh.'}</li>
      {/each}
    </ul>
  {:else}
    <div class="row"><button class="btn" onclick={chooseElsewhere}>{shown ? 'Choose another screen or window...' : 'Choose a screen or window...'}</button></div>
  {/if}

  <span class="label">Preview</span>
  <div class="preview">
    <!-- svelte-ignore a11y_media_has_caption -->
    <video bind:this={video} class:mirror={kind === 'camera' && store.settings.cameraMirror && preview?.getVideoTracks()[0]?.getSettings().facingMode !== 'environment'} autoplay playsinline muted></video>
    {#if !shown}<p>Nothing chosen yet</p>{/if}
  </div>

  <div class="row two">
    {#if desktop && kind === 'screen'}
      <div>
        <label for="sh-audio">Sound</label>
        {#if info.audio === 'pipewire'}
          <select id="sh-audio" bind:value={audio} onfocus={loadApps}>
            <option value="">No sound</option>
            <option value="all">Everything except mumh5</option>
            {#each apps as a (a)}<option value={`app:${a}`}>{a}</option>{/each}
            <!-- The program being heard may be quiet right now -->
            {#if soundBefore.startsWith('app:') && !apps.includes(soundBefore.slice(4))}<option value={soundBefore}>{soundBefore.slice(4)}</option>{/if}
          </select>
        {:else if info.audio === 'loopback'}
          <select id="sh-audio" bind:value={audio}>
            <option value="">No sound</option>
            <option value="all">Whole system (viewers also hear the voice chat again)</option>
          </select>
        {:else}
          <select id="sh-audio" disabled><option>Not available on this system</option></select>
        {/if}
      </div>
    {/if}
    {#if kind === 'screen'}
      <div>
        <label for="sh-quality">Quality</label>
        <select id="sh-quality" bind:value={quality}>
          {#each Object.entries(QUALITY) as [id, q] (id)}<option value={id}>{q.label}</option>{/each}
        </select>
      </div>
      <div title="The largest height viewers get. A smaller picture needs less processing and upload. A smaller screen or window is not enlarged.">
        <label for="sh-resolution">Resolution</label>
        <select id="sh-resolution" bind:value={resolution}>
          {#each ['full', '1440', '1080', '720'] as const as id (id)}<option value={id}>{RESOLUTIONS[id]}</option>{/each}
        </select>
      </div>
      <div title="What to keep when the computer or connection cannot manage both: sharp text, or a smooth frame rate for games and video.">
        <label for="sh-content">Optimize for</label>
        <select id="sh-content" bind:value={content}>
          <option value="detail">Sharp text</option>
          <option value="motion">Games and motion</option>
        </select>
      </div>
    {/if}
  </div>
  {#if kind === 'camera'}<p class="help">Resolution and frame rate are in Settings, Video.</p>{/if}

  {#if error}<p class="err">{error}</p>{/if}
  {#if kind === 'camera' && error}<div class="row"><button class="btn" onclick={() => showCamera()}>Try the camera again</button></div>{/if}

  {#snippet footer()}
    <button class="btn" onclick={onclose}>Cancel</button>
    {#if changing}
      <button class="btn primary" disabled={busy} onclick={apply}>{busy ? 'Applying...' : 'Apply'}</button>
    {:else}
      <button class="btn primary" disabled={!preview || busy} onclick={start}>{busy ? 'Starting...' : 'Start sharing'}</button>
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
