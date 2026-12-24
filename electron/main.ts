import { app, BaseWindow, BrowserWindow, WebContentsView, desktopCapturer, dialog, ipcMain, net, screen, shell, session, systemPreferences, type BrowserWindowConstructorOptions, type Rectangle, type WebContents } from 'electron';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IdentityStore } from './identity-store.ts';
import { SavedState, isSavedKey, isSavedValue } from './saved-state.ts';
import { SoundStore } from './sound-store.ts';
import { describeCert } from './certs.ts';
import * as tray from './tray.ts';
import { fetchLinkPreview } from './link-preview.ts';
import { fetchPublicListWith, pingServer } from './publist.ts';
import { openTls } from './tls-transport.ts';
import { MumpeerLink, loopbackLanes } from './mumpeer.ts';
import { isRelayToken, isRequestId, relayEndpoint } from '../src/core/mumpeer-signal.ts';
import { udpChannel } from './udp-voice.ts';
import { ShareAudio, pipewireAvailable, VIRTUAL_MIC_LABEL, type AudioTarget } from './pipewire.ts';
import { pickColor } from './portal-color.ts';
import { seedDevProfile } from './dev-profile.ts';
import { setupUpdater } from './updater.ts';
import type { DesktopFrame } from '../src/lib/theme-plugin.ts';
import type { WindowFrameState } from '../src/lib/native.ts';
import { watchKWinSnap } from './kwin-snap.ts';
import { watchX11Snap } from './x11-snap.ts';
import { PlayerPluginRunner, PlayerPluginStore } from './player-plugins.ts';

const devUrl = process.env.VITE_DEV_SERVER_URL;

// Two copies on one profile wait seconds for each other's storage lock before the page can draw,
// and the later one loses what it saves. Dev runs get their own profile, so they can stay open
// beside an installed build.
if (devUrl && !app.commandLine.hasSwitch('user-data-dir')) {
  const own = path.join(app.getPath('appData'), 'mumh5-dev');
  if (seedDevProfile(app.getPath('userData'), own)) app.setPath('userData', own);
}
// Closed to the tray, a dev copy would otherwise outlive `npm run dev` unnoticed
if (devUrl) {
  const parent = process.ppid;
  setInterval(() => { if (process.ppid !== parent) app.quit(); }, 1000).unref();
}

// The lock is per profile
if (app.isPackaged && !app.requestSingleInstanceLock()) app.exit(0);

const onWayland = () => process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') !== 'x11' &&
  (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);

// Screen sharing connects mumh5 users directly. Chromium would hide this computer's addresses
// behind names that only resolve on the local network, so two people on IPv6 could not reach
// each other without a helper server. Only this app's own page runs here.
// EyeDropper: on Wayland the pipette in color fields picks from the wrong place; mumh5 offers the
// desktop's picker beside them instead (portal-color.ts), so that one is hidden.
app.commandLine.appendSwitch('disable-features', ['WebRtcHideLocalIpsWithMdns', ...(onWayland() ? ['EyeDropper'] : [])].join(','));

let identityStore: IdentityStore | null = null;
const identities = () => (identityStore ??= new IdentityStore(app.getPath('userData')));

let savedStateStore: SavedState | null = null;
const savedState = () => (savedStateStore ??= new SavedState(app.getPath('userData')));

// Answers null or false on failure, and the renderer keeps using localStorage
ipcMain.on('state:sync', (e, key: unknown, local: unknown, merge: unknown) => {
  try {
    e.returnValue = isSavedKey(key) && (local === null || isSavedValue(local)) ? savedState().sync(key, local, merge === true) : null;
  } catch {
    e.returnValue = null;
  }
});
ipcMain.on('state:write', (e, key: unknown, raw: unknown) => {
  try {
    if (!isSavedKey(key) || !isSavedValue(raw)) throw new Error('Invalid saved state');
    savedState().write(key, raw);
    e.returnValue = true;
  } catch {
    e.returnValue = false;
  }
});

let soundStore: SoundStore | null = null;
const soundFiles = () => (soundStore ??= new SoundStore(app.getPath('userData')));
ipcMain.handle('sounds:load', () => soundFiles().load());
ipcMain.handle('sounds:save', (_e, settings: unknown) => soundFiles().save(settings));
ipcMain.handle('sounds:read', (_e, key: string) => soundFiles().read(key));
ipcMain.handle('sounds:write', (_e, key: string, bytes: Uint8Array) => soundFiles().write(key, bytes));
ipcMain.handle('sounds:remove', (_e, key: string) => soundFiles().remove(key));

// ─── Mumble TLS connections, one per renderer request ─────────────────────────

type Conn = ReturnType<typeof openTls> & {
  owner: WebContents;
  udp?: ReturnType<typeof udpChannel>;
  relays: Map<string, { link: MumpeerLink; lowSide: boolean }>;
  openRelay(endpoint: NonNullable<ReturnType<typeof relayEndpoint>>, token: string, ended: (reason: string) => void): MumpeerLink;
};
const conns = new Map<string, Conn>();

// ─── Identities (client certificates) ─────────────────────────────────────────

ipcMain.handle('identities:list', () => identities().list());
ipcMain.handle('identities:create', (_e, name: string, email: string) => identities().create(String(name), String(email ?? '')));
ipcMain.handle('identities:import', (_e, bytes: Uint8Array, password: string, name: string) =>
  identities().importP12(new Uint8Array(bytes), String(password ?? ''), String(name ?? '')));
ipcMain.handle('identities:findMumble', () => identities().findMumbleCertificate().then(f => f && { name: f.name }));
ipcMain.handle('identities:importMumble', (_e, name: string) => identities().importFromMumble(String(name ?? '')));
ipcMain.handle('identities:setDefault', (_e, id: string) => identities().setDefault(String(id)));
ipcMain.handle('identities:rename', (_e, id: string, name: string) => identities().rename(String(id), String(name)));
ipcMain.handle('identities:remove', (_e, id: string) => identities().remove(String(id)));
ipcMain.handle('identities:finishSetup', () => identities().finishSetup());

// Saves a password-protected .p12 backup where the user chooses; returns the path or null
// words: the dialog in the app's language
ipcMain.handle('identities:export', async (e, id: string, password: string, words?: { title?: string; filter?: string }) => {
  const { bytes, name } = await identities().exportP12(String(id), String(password ?? ''));
  const win = windowFor(e.sender);
  const opts = {
    title: String(words?.title || 'Save identity backup'),
    defaultPath: path.join(app.getPath('documents'), `${name.replace(/[^\w.-]+/g, '_') || 'identity'}.p12`),
    filters: [{ name: String(words?.filter || 'PKCS#12 certificate'), extensions: ['p12', 'pfx'] }]
  };
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (res.canceled || !res.filePath) return null;
  await fs.writeFile(res.filePath, bytes, { mode: 0o600 });
  return res.filePath;
});

// The renderer picks the connection id and subscribes before calling open, so no event can be missed
ipcMain.handle('mumble:open', async (e, connId: string, host: string, port: number, identityId?: string) => {
  if (typeof connId !== 'string' || conns.has(connId)) throw new Error('Invalid connection id');
  const id = await identities().get(identityId);
  const owner = e.sender;
  const emit = (channel: string, ...args: unknown[]) => { if (!owner.isDestroyed()) owner.send(channel, connId, ...args); };
  const conn = openTls(String(host), Number(port) || 64738, id.certPem, id.keyPem, {
    onSecure: info => {
      // Encrypted UDP voice to the address the TLS connection actually reached
      const udp = udpChannel(info.address, info.port);
      udp.onVoice = p => emit('mumble:udpVoice', p);
      udp.onState = (ok, rtt) => emit('mumble:udpState', ok, rtt);
      udp.onResync = () => emit('mumble:udpResync');
      const c = conns.get(connId);
      if (c) c.udp = udp;
      else udp.close();
      emit('mumble:secure', info);
    },
    onData: chunk => emit('mumble:data', chunk),
    onClose: reason => {
      const current = conns.get(connId);
      conns.delete(connId);
      current?.udp?.close();
      for (const relay of current?.relays.values() ?? []) relay.link.close();
      emit('mumble:close', reason);
    }
  });
  conns.set(connId, Object.assign(conn, {
    owner, relays: new Map(),
    openRelay: (endpoint: NonNullable<ReturnType<typeof relayEndpoint>>, token: string, ended: (reason: string) => void) =>
      new MumpeerLink(endpoint, token, id.certPem, id.keyPem, ended, { lanes: loopbackLanes })
  }));
  owner.once('destroyed', () => conn.close());
});

ipcMain.on('mumble:send', (e, connId: string, bytes: Uint8Array) => {
  const conn = conns.get(connId);
  if (conn && conn.owner === e.sender) conn.send(bytes);
});

// UDP voice: keys from the server's CryptSetup, voice packets, nonce resync
const ownUdp = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, connId: string) => {
  const conn = conns.get(connId);
  return conn && conn.owner === e.sender ? conn.udp : undefined;
};
ipcMain.on('mumble:udpSetup', (e, connId: string, key: Uint8Array, cn: Uint8Array, sn: Uint8Array, protobuf: boolean) =>
  ownUdp(e, connId)?.setup(new Uint8Array(key), new Uint8Array(cn), new Uint8Array(sn), !!protobuf));
ipcMain.on('mumble:udpNonce', (e, connId: string, sn: Uint8Array) => ownUdp(e, connId)?.setServerNonce(new Uint8Array(sn)));
ipcMain.on('mumble:udpSend', (e, connId: string, bytes: Uint8Array) => ownUdp(e, connId)?.send(new Uint8Array(bytes)));
ipcMain.handle('mumble:udpClientNonce', (e, connId: string) => ownUdp(e, connId)?.clientNonce() ?? null);

ipcMain.on('mumble:close', (e, connId: string) => {
  const conn = conns.get(connId);
  if (conn && conn.owner === e.sender) conn.close();
});

// Mumpeer uses the exact client identity selected for this live Mumble connection.
function ownedConnection(owner: WebContents, connId: string): Conn | undefined {
  const conn = conns.get(connId);
  return conn?.owner === owner ? conn : undefined;
}

ipcMain.handle('mumpeer:open', async (e, connId: string, rid: unknown, address: unknown, token: unknown, lowSide: unknown) => {
  const conn = ownedConnection(e.sender, connId);
  const endpoint = relayEndpoint(address);
  if (!conn?.udp || !isRequestId(rid) || !endpoint || !isRelayToken(token) || typeof lowSide !== 'boolean') {
    throw new Error('Invalid mumpeer connection');
  }
  if (conn.relays.has(rid) || conn.relays.size >= 9) throw new Error('Too many mumpeer connections');
  const link = conn.openRelay(endpoint, token, reason => {
    conn.relays.delete(rid);
    if (!conn.owner.isDestroyed()) conn.owner.send('mumble:relayClose', connId, rid, reason);
  });
  conn.relays.set(rid, { link, lowSide });
  await link.ready;
});

ipcMain.handle('mumpeer:turn', (e, connId: string, rid: string, lane: number) => {
  const relay = ownedConnection(e.sender, connId)?.relays.get(rid);
  if (!relay || (lane !== 0 && lane !== 1)) throw new Error('The mumpeer allocation is unavailable');
  return relay.link.turn(lane, relay.lowSide);
});

ipcMain.on('mumpeer:closeLane', (e, connId: string, rid: string, lane: number) => {
  ownedConnection(e.sender, connId)?.relays.get(rid)?.link.closeLane(lane);
});

ipcMain.on('mumpeer:close', (e, connId: string, rid: string) => {
  ownedConnection(e.sender, connId)?.relays.get(rid)?.link.close();
});

// Parses DER certificates (e.g. a user's chain from UserStats) for the viewer
ipcMain.handle('certs:describe', (_e, ders: Uint8Array[]) =>
  (Array.isArray(ders) ? ders.slice(0, 8) : []).flatMap(d => { try { return [describeCert(Buffer.from(d))]; } catch { return []; } }));

// Edit commands for the renderer's context menu (clipboard access goes through the browser engine)
ipcMain.on('edit:action', (e, action: string, arg?: unknown) => {
  const wc = e.sender;
  switch (action) {
    case 'undo': return wc.undo();
    case 'redo': return wc.redo();
    case 'cut': return wc.cut();
    case 'copy': return wc.copy();
    case 'paste': return wc.paste();
    case 'selectAll': return wc.selectAll();
    case 'replaceMisspelling': return wc.replaceMisspelling(String(arg));
    case 'addWord': return wc.session.addWordToSpellCheckerDictionary(String(arg));
    case 'copyImageAt': { const p = arg as { x: number; y: number }; return wc.copyImageAt(p.x, p.y); }
    case 'saveImage': return wc.downloadURL(String(arg));
  }
});

ipcMain.handle('publist:fetch', (_e, url: string) => fetchPublicListWith(u => net.fetch(u), String(url)));
ipcMain.handle('publist:ping', (_e, host: string, port: number) => pingServer(String(host), Number(port)));

ipcMain.handle('preview:fetch', (_e, url: string) => fetchLinkPreview(String(url).slice(0, 2048)));

// ─── Screen sharing ───────────────────────────────────────────────────────────
// The renderer lists the sources, the user picks one, and the next getDisplayMedia call gets it.
// On Wayland, listing already opens the system's picker and returns the one chosen source;
// `chosen` tells the renderer not to ask a second time.
let screenSources: Electron.DesktopCapturerSource[] = [];
let pickedSource: string | null = null;

// Sound: PipeWire on Linux (one program or everything but this app), system loopback on Windows
const shareAudio = new ShareAudio(() => app.getAppMetrics().map(m => m.pid));
ipcMain.handle('share:info', async () => ({
  portal: onWayland(),
  audio: process.platform === 'win32' ? 'loopback' : (await pipewireAvailable()) ? 'pipewire' : 'none',
  micLabel: VIRTUAL_MIC_LABEL
}));
// Colors: Chromium's pipette cannot read the screen on Wayland, so there the desktop's own picker is offered
ipcMain.handle('color:canPick', () => onWayland());
let picking: Promise<string | null> | null = null;
ipcMain.handle('color:pick', () => (picking ??= pickColor().finally(() => { picking = null; })));
ipcMain.handle('share:audioApps', () => shareAudio.apps().catch(() => []));
ipcMain.handle('share:audioStart', (_e, target: AudioTarget) =>
  shareAudio.start(target?.kind === 'app' ? { kind: 'app', name: String(target.name) } : { kind: 'all' }));
ipcMain.handle('share:audioStop', () => shareAudio.stop());
// Chromium fetches spellcheck dictionaries from Google (redirector.gvt1.com) as soon as a session
// exists, even with spellcheck off; only an empty language list stops it
// Windows shows notifications only for an app with this id; the installer's shortcut carries the same
if (process.platform === 'win32') app.setAppUserModelId('dev.f0ck.mumh5');

app.on('session-created', s => {
  s.setSpellCheckerEnabled(false);
  s.setSpellCheckerLanguages([]);
});
// The virtual microphone outlives the process otherwise
app.on('will-quit', () => { shareAudio.stop(); });

// Names first (fast and dependable), thumbnails in a second call: grabbing the pictures can be
// slow and, under X11, can come back with nothing.
ipcMain.handle('share:sources', async (_e, thumbnails: boolean) => {
  const wayland = onWayland();
  const size = thumbnails ? { width: 320, height: 180 } : { width: 0, height: 0 };
  const list = () => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: size });
  let found = await list();
  // Not on Wayland, where empty means the user cancelled the system's picker and asking again would reopen it
  for (let i = 0; i < 3 && !found.length && !wayland; i++) {
    await new Promise(r => setTimeout(r, 250));
    found = await list();
  }
  if (found.length || !thumbnails) screenSources = found;
  return {
    chosen: wayland && found.length === 1,
    sources: found.map(s => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }))
  };
});
ipcMain.on('share:pick', (_e, id: string) => { pickedSource = String(id); });

ipcMain.on('tray:update', (_e, state: tray.TrayState) => tray.update(state));
// A poke while the window is in the background: flash its taskbar entry and blink the tray icon until it is focused
let wantsAttention = false;
ipcMain.on('window:attention', e => {
  const win = windowFor(e.sender);
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  tray.blink(true);
  if (wantsAttention) return;
  wantsAttention = true;
  const clear = () => {
    win.removeListener('focus', clear);
    win.removeListener('closed', clear);
    wantsAttention = false;
    if (!win.isDestroyed()) win.flashFrame(false);
    tray.blink(false);
  };
  win.once('focus', clear);
  win.once('closed', clear);
});

ipcMain.on('window:show', e => {
  const win = windowFor(e.sender);
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

// The app's own pop-up windows by frame name. A page's focus() does not bring one forward on
// Wayland (seen on KDE), asking from here does.
// Each is a native window around the page's view, like the main window, so a frame change can move
// the page into a new window without reloading it.
interface Popup { name: string; win: BaseWindow; view: WebContentsView; mode: DesktopFrame; options: BrowserWindowConstructorOptions }
const popups = new Map<string, Popup>();
ipcMain.on('window:raise', (_e, name: string) => {
  const win = popups.get(String(name))?.win;
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

const isShown = (win: BaseWindow) => win.isVisible() && !win.isMinimized();
ipcMain.handle('window:isShown', e => {
  const win = windowFor(e.sender);
  return !!win && isShown(win);
});

setupUpdater(state => mainView?.webContents.send('update:state', state));
ipcMain.handle('platform:info', () => ({ os: process.platform, osVersion: os.release() }));

// ─── Window ────────────────────────────────────────────────────────────────────

let mainWindow: BaseWindow | null = null;
let mainView: WebContentsView | null = null;
let frameMode: DesktopFrame = 'system';
let requestedFrameMode: DesktopFrame = 'system';
let maximizeOnShow = false;
let quitting = false;
let readyToQuit = false;
const closingPages = new WeakSet<WebContents>();
let snappedTitles: ReadonlySet<string> = new Set();
let snappedXids: ReadonlySet<number> = new Set();
let kwinSnapMonitor: Promise<(() => void) | void> | undefined;
let x11SnapMonitor: Promise<(() => void) | void> | undefined;

function xid(win: BaseWindow) {
  const handle = win.getNativeWindowHandle();
  return os.endianness() === 'LE' ? handle.readUInt32LE() : handle.readUInt32BE(handle.length - 4);
}

function reportWindowSnap() {
  reportFrame();
  for (const popup of popups.values()) reportPopup(popup);
}

function watchWindowSnap(mode: DesktopFrame) {
  if (mode === 'system' || process.platform !== 'linux') return;
  if (process.env.DISPLAY && !onWayland()) {
    x11SnapMonitor ??= watchX11Snap(() => {
      const ids = [...popups.values()].filter(popup => popup.mode !== 'system').map(popup => xid(popup.win));
      if (mainWindow && frameMode !== 'system') ids.push(xid(mainWindow));
      return ids;
    }, ids => {
      snappedXids = ids;
      reportWindowSnap();
    }).catch(() => {});
  }
  kwinSnapMonitor ??= watchKWinSnap(titles => {
    snappedTitles = titles;
    reportWindowSnap();
  }).catch(() => {});
}

app.on('will-quit', () => {
  void kwinSnapMonitor?.then(stop => stop?.());
  void x11SnapMonitor?.then(stop => stop?.());
});

// The page says which frame its theme wants only after it loaded; the last answer opens the first
// window, so a frameless theme does not start in a framed window that is then replaced
const frameFile = () => path.join(app.getPath('userData'), 'window-frame.json');
function savedFrameMode(): DesktopFrame {
  try {
    const mode: unknown = JSON.parse(readFileSync(frameFile(), 'utf8')).mode;
    return mode === 'custom' || mode === 'transparent' ? mode : 'system';
  } catch {
    return 'system';
  }
}

// Electron emulates maximizing for transparent windows on Windows and macOS, where isMaximized() can
// say no while the window fills the work area. Not checked on those systems.
const emulatedMaximize = (mode: DesktopFrame) => mode === 'transparent' && process.platform !== 'linux';
function isMaximized(win: BaseWindow, mode: DesktopFrame) {
  if (win.isMaximized()) return true;
  if (!emulatedMaximize(mode)) return false;
  const b = win.getBounds(), a = screen.getDisplayMatching(b).workArea;
  return b.x === a.x && b.y === a.y && b.width === a.width && b.height === a.height;
}

const popupOptions = new Map<string, BrowserWindowConstructorOptions>([
  ['mumh5-stream', { width: 960, height: 600, minWidth: 320, minHeight: 200, backgroundColor: '#000000', title: 'mumh5' }],
  ['mumh5-media', { width: 960, height: 600, minWidth: 320, minHeight: 200, backgroundColor: '#000000', title: 'mumh5' }],
  ['mumh5-settings', { width: 920, height: 820, minWidth: 360, minHeight: 420, backgroundColor: '#141518', title: 'Settings' }],
  ['mumh5-themes', { width: 460, height: 820, minWidth: 360, minHeight: 420, backgroundColor: '#141518', title: 'Theme creator' }],
  ['mumh5-roles', { width: 980, height: 760, minWidth: 360, minHeight: 420, backgroundColor: '#141518', title: 'Roles and members' }]
]);

function windowFor(contents: WebContents): BaseWindow | null {
  if (mainView?.webContents === contents) return mainWindow;
  for (const popup of popups.values()) if (popup.view.webContents === contents) return popup.win;
  return BrowserWindow.fromWebContents(contents);
}

function windowFrameState(win: BaseWindow, mode: DesktopFrame): WindowFrameState {
  return {
    mode, maximized: isMaximized(win, mode), fullscreen: win.isFullScreen(),
    snapped: mode !== 'system' && (snappedTitles.has(win.getTitle()) || (snappedXids.size > 0 && snappedXids.has(xid(win))))
  };
}

function reportFrame() {
  const contents = mainView?.webContents;
  if (!mainWindow || !contents || mainWindow.isDestroyed() || contents.isDestroyed()) return;
  contents.send('window:frame', windowFrameState(mainWindow, frameMode));
}

ipcMain.on('window:setFrameMode', (e, mode: unknown) => {
  if (e.sender !== mainView?.webContents || e.senderFrame !== e.sender.mainFrame) return;
  if (mode !== 'system' && mode !== 'custom' && mode !== 'transparent') return;
  if (mode !== requestedFrameMode) fs.writeFile(frameFile(), JSON.stringify({ mode })).catch(() => {});
  requestedFrameMode = mode;
  switchFrame();
  reportFrame();
  switchPopups();
});

ipcMain.handle('window:popupFrame', (e, name: unknown) => {
  if (e.sender !== mainView?.webContents || e.senderFrame !== e.sender.mainFrame || typeof name !== 'string') return null;
  const popup = popups.get(name);
  return popup ? windowFrameState(popup.win, popup.mode) : null;
});

ipcMain.on('window:frameControl', (e, action: unknown, name: unknown) => {
  if (e.sender !== mainView?.webContents || e.senderFrame !== e.sender.mainFrame) return;
  const target = typeof name === 'string' ? popups.get(name) : name === undefined ? { win: mainWindow, mode: frameMode } : null;
  if (!target?.win || target.mode === 'system') return;
  const { win, mode } = target;
  if (action === 'minimize') win.minimize();
  if (action === 'maximize') {
    if (isMaximized(win, mode)) win.unmaximize();
    else win.maximize();
  }
  if (action === 'close') win.close();
});

// Keys go to the page once its window is active. Only while it still is: on Wayland a focus event can
// arrive after another of the app's windows took over, and focusing the page then activates this
// window again, so the two windows hand focus back and forth without end.
function focusPage(win: BaseWindow, view: WebContentsView) {
  if (win.isFocused() && !view.webContents.isFocused()) view.webContents.focus();
}

// Let the page finish its unload handlers before destroying the native window.
function closePage(event: Electron.Event, win: BaseWindow, contents: WebContents) {
  if (contents.isDestroyed()) return;
  event.preventDefault();
  if (closingPages.has(contents)) return;
  closingPages.add(contents);
  contents.once('destroyed', () => setImmediate(() => { if (!win.isDestroyed()) win.destroy(); }));
  setImmediate(() => { if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: true }); });
}

app.on('before-quit', event => {
  if (readyToQuit) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  const windows = [mainWindow, ...Array.from(popups.values(), popup => popup.win)]
    .filter((win): win is BaseWindow => !!win && !win.isDestroyed());
  setImmediate(async () => {
    await Promise.all(windows.map(win => new Promise<void>(resolve => {
      if (win.isDestroyed()) return resolve();
      win.once('closed', resolve);
      win.close();
    })));
    await soundStore?.whenIdle();
    readyToQuit = true;
    app.quit();
  });
});

function createFrame(view: WebContentsView, mode: DesktopFrame, bounds?: Rectangle) {
  watchWindowSnap(mode);
  const contents = view.webContents;
  const transparent = mode === 'transparent';
  const background = transparent ? '#00000000' : '#111214';
  const win = new BaseWindow({
    width: 1280, height: 800, ...bounds,
    minWidth: 360,
    minHeight: 480,
    backgroundColor: background,
    title: 'mumh5',
    frame: mode === 'system',
    transparent,
    show: false,
    // Window and taskbar icon on Linux (Windows and macOS take it from the package)
    icon: path.join(__dirname, '../dist/icon.png'),
    autoHideMenuBar: true
  });
  const fit = () => {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  view.setBackgroundColor(background);
  win.contentView.addChildView(view);
  fit();
  win.on('resize', fit);
  win.on('focus', () => focusPage(win, view));
  win.on('close', e => {
    if (!quitting && tray.shouldHideOnClose()) {
      e.preventDefault();
      win.hide();
    } else closePage(e, win, contents);
  });
  win.on('closed', () => {
    if (mainWindow !== win) return;
    mainWindow = null;
    mainView = null;
    maximizeOnShow = false;
    if (!contents.isDestroyed()) contents.close();
  });
  // With background throttling off the page cannot tell by itself
  const visibility = () => {
    if (mainWindow !== win) return;
    tray.onWindowVisibility();
    if (!contents.isDestroyed()) contents.send('window:shown', isShown(win));
  };
  win.on('show', () => {
    visibility();
    if (mainWindow !== win || !maximizeOnShow) return;
    maximizeOnShow = false;
    win.maximize();
  });
  win.on('hide', visibility);
  win.on('minimize', visibility);
  win.on('restore', visibility);
  // A frame change waits while the window is minimized (switchFrame). Focus too, in case a Wayland
  // compositor brings it back without a restore. Not from inside the window's own event.
  const resume = () => { if (frameMode !== requestedFrameMode) setImmediate(switchFrame); };
  win.on('restore', resume);
  win.on('focus', resume);
  win.on('maximize', reportFrame);
  win.on('unmaximize', reportFrame);
  if (emulatedMaximize(mode)) win.on('resize', reportFrame);
  win.on('enter-full-screen', reportFrame);
  win.on('leave-full-screen', () => {
    reportFrame();
    setImmediate(switchFrame);
  });
  return win;
}

function switchFrame() {
  const win = mainWindow, view = mainView;
  if (!win || !view || quitting || closingPages.has(view.webContents) || frameMode === requestedFrameMode || win.isFullScreen()) return;
  // A new window cannot be put into the taskbar minimized: a window never shown does not minimize on
  // Linux, and a Wayland compositor may ignore minimize() on a window it has not set up yet, without
  // Electron being able to tell. So a minimized window keeps its frame until it comes back (restore
  // or focus in createFrame).
  if (win.isMinimized() && !win.isFocused()) return;
  const bounds = win.getNormalBounds();
  // A focused window is on screen even where Electron still counts it as minimized, so not visible
  const focused = win.isFocused(), shown = win.isVisible() || focused;
  const maximized = maximizeOnShow || isMaximized(win, frameMode);
  // The frame is a constructor option. Move the view so live connections, popups and drafts stay.
  win.contentView.removeChildView(view);
  const next = createFrame(view, requestedFrameMode, bounds);
  mainWindow = next;
  frameMode = requestedFrameMode;
  // maximize() shows a hidden window: in the tray it stays hidden and maximizes once shown
  maximizeOnShow = !shown && maximized;
  if (shown) {
    if (maximized) next.maximize();
    if (focused) next.show();
    else next.showInactive();
  }
  win.destroy();
  reportFrame();
}

function reportPopup(popup: Popup) {
  const { win, mode, name } = popup;
  const contents = mainView?.webContents;
  if (win.isDestroyed() || !contents || contents.isDestroyed()) return;
  contents.send('window:popupFrameState', name, windowFrameState(win, mode));
}

function popupFrame(popup: Popup, bounds?: Rectangle): BaseWindow {
  const { view, mode, options } = popup;
  const contents = view.webContents;
  watchWindowSnap(mode);
  const transparent = mode === 'transparent';
  const background = transparent ? '#00000000' : options.backgroundColor ?? '#141518';
  const win = new BaseWindow({
    width: options.width, height: options.height, minWidth: options.minWidth, minHeight: options.minHeight, ...bounds,
    title: options.title, backgroundColor: background,
    frame: mode === 'system', transparent, show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, '../dist/icon.png')
  });
  const fit = () => {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  view.setBackgroundColor(background);
  win.contentView.addChildView(view);
  fit();
  win.on('resize', fit);
  win.on('focus', () => focusPage(win, view));
  const report = () => reportPopup(popup);
  win.on('maximize', report);
  win.on('unmaximize', report);
  if (emulatedMaximize(mode)) win.on('resize', report);
  win.on('enter-full-screen', report);
  win.on('leave-full-screen', () => {
    report();
    setImmediate(switchPopups);
  });
  // Like the main window, a minimized one changes its frame when it comes back
  const resume = () => { if (popup.mode !== requestedFrameMode) setImmediate(switchPopups); };
  win.on('restore', resume);
  win.on('focus', resume);
  win.on('close', event => closePage(event, win, contents));
  win.on('closed', () => {
    if (popup.win !== win) return;
    if (popups.get(popup.name) === popup) popups.delete(popup.name);
    if (!contents.isDestroyed()) contents.close();
  });
  return win;
}

// window.open of the app's own windows: the page Chromium made for it goes into a view of ours
function openPopup(name: string, options: BrowserWindowConstructorOptions, created: BrowserWindowConstructorOptions): WebContents {
  const guest = (created as { webContents?: WebContents }).webContents;
  const view = new WebContentsView(guest ? { webContents: guest } : { webPreferences: created.webPreferences });
  const popup: Popup = {
    name, view, mode: requestedFrameMode,
    options: { ...options, width: created.width ?? options.width, height: created.height ?? options.height },
    win: null as unknown as BaseWindow
  };
  popup.win = popupFrame(popup);
  popups.set(name, popup);
  const contents = view.webContents;
  contents.on('page-title-updated', (_e, title) => {
    popup.options.title = title;
    if (!popup.win.isDestroyed()) popup.win.setTitle(title);
    reportPopup(popup);
  });
  // window.close() from the page destroys the contents; their native shell closes afterwards.
  (contents as unknown as NodeJS.EventEmitter).on('close', () => setImmediate(() => {
    if (!popup.win.isDestroyed() && !contents.isDestroyed() && !closingPages.has(contents)) popup.win.close();
  }));
  contents.on('destroyed', () => setImmediate(() => { if (!popup.win.isDestroyed()) popup.win.destroy(); }));
  // Links in those windows (the update download) go to the browser, like those in the app
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  popup.win.show();
  reportPopup(popup);
  return contents;
}

// Open popups move into windows with the new frame, as the main window does (switchFrame)
function switchPopups() {
  if (quitting) return;
  for (const popup of popups.values()) {
    const win = popup.win;
    if (win.isDestroyed() || closingPages.has(popup.view.webContents) || popup.mode === requestedFrameMode || win.isFullScreen()) continue;
    if (win.isMinimized() && !win.isFocused()) continue;
    const bounds = win.getNormalBounds();
    const focused = win.isFocused(), shown = win.isVisible() || focused;
    const maximized = isMaximized(win, popup.mode);
    win.contentView.removeChildView(popup.view);
    popup.mode = requestedFrameMode;
    popup.win = popupFrame(popup, bounds);
    if (shown) {
      if (maximized) popup.win.maximize();
      if (focused) popup.win.show();
      else popup.win.showInactive();
    }
    win.destroy();
    reportPopup(popup);
  }
}

let playerPluginStore: PlayerPluginStore | undefined;
const playerPlugins = () => (playerPluginStore ??= new PlayerPluginStore(app.getPath('userData')));
let playerPluginRunner: PlayerPluginRunner | null = null;
const fromApp = (e: Electron.IpcMainInvokeEvent) => e.sender === mainView?.webContents && e.senderFrame === e.sender.mainFrame;
ipcMain.handle('player-plugins:use', (e, on: unknown) => (fromApp(e) ? playerPluginRunner?.set(on === true) ?? false : false));
ipcMain.handle('player-plugins:list', e => (fromApp(e) ? playerPlugins().list() : []));
ipcMain.handle('player-plugins:add', (e, source: unknown) => (fromApp(e) && typeof source === 'string' ? playerPlugins().add(source) : null));
ipcMain.handle('player-plugins:remove', (e, id: unknown) => (fromApp(e) && typeof id === 'string' ? playerPlugins().remove(id) : undefined));

function createWindow() {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Voice must play without a click first
      autoplayPolicy: 'no-user-gesture-required',
      // Keep audio and timers running at full speed when the window is in the background
      backgroundThrottling: false,
      // Off until it can work without fetching dictionaries (see session-created)
      spellcheck: false
    }
  });
  const contents = view.webContents;
  playerPluginRunner = new PlayerPluginRunner(contents, () => playerPlugins().scripts());
  mainView = view;
  requestedFrameMode = savedFrameMode();
  frameMode = requestedFrameMode;
  mainWindow = createFrame(view, frameMode);

  // Links from chat open in the system browser, never inside the app
  contents.setWindowOpenHandler(({ url, frameName }) => {
    const options = popupOptions.get(frameName);
    if (options && (url === 'about:blank' || url === '')) {
      return { action: 'allow', createWindow: created => openPopup(frameName, options, created) };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    if (devUrl && url.startsWith(devUrl)) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // No default menu in Electron: report what was right-clicked, the renderer shows its own menu
  // (custom menus call preventDefault, which suppresses this event)
  contents.on('context-menu', (_e, p) => {
    contents.send('context-menu', {
      x: p.x, y: p.y, isEditable: p.isEditable, selectionText: p.selectionText, linkURL: p.linkURL,
      mediaType: p.mediaType, srcURL: p.srcURL, misspelledWord: p.misspelledWord,
      suggestions: p.dictionarySuggestions.slice(0, 5), editFlags: p.editFlags
    });
  });
  mainWindow.show();
  if (devUrl) contents.loadURL(devUrl);
  else contents.loadFile(path.join(__dirname, '../dist/index.html'));
}

app.on('second-instance', () => {
  if (!app.isReady()) return;
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  // macOS asks once per app for microphone access
  if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  // YouTube refuses embeds without a referrer (error 153); a file:// app sends none
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*'] }, (details, cb) => {
    if (!details.requestHeaders.Referer) details.requestHeaders.Referer = 'https://mumh5.app/';
    cb({ requestHeaders: details.requestHeaders });
  });

  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const source = screenSources.find(s => s.id === pickedSource);
    pickedSource = null;
    // Without a picked source the request is refused
    try {
      if (!source) callback({});
      else if (request.audioRequested && process.platform === 'win32') callback({ video: source, audio: 'loopback' });
      else callback({ video: source });
    } catch { /* refused */ }
  });

  // Microphone, camera and screen capture for voice and video, full screen for videos and
  // streams; nothing else
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['media', 'display-capture', 'clipboard-sanitized-write', 'notifications', 'fullscreen'].includes(permission));
  });
  createWindow();
  await tray.setupTray(() => mainWindow, action => mainView?.webContents.send('tray:action', action));
  app.on('activate', () => { if (!mainWindow) createWindow(); });
});

app.on('window-all-closed', () => {
  if (!quitting && process.platform !== 'darwin') app.quit();
});
