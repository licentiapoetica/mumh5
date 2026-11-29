import { app, BrowserWindow, Menu, Tray, nativeImage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// State the renderer reports; the tray mirrors it
export interface TrayState {
  icon: string;             // PNG data URL drawn by the renderer
  alertIcon: string;        // shown in turns with icon while something waits for you
  tooltip: string;
  connected: boolean;
  server: string;
  muted: boolean;
  deafened: boolean;
  mode: 'vad' | 'ptt' | 'continuous';
  labels?: Partial<TrayLabels>; // the menu in the app's language; English without one
}

const ENGLISH = {
  show: 'Show mumh5', hide: 'Hide mumh5', connected: '', notConnected: 'Not connected', mute: 'Mute', deafen: 'Deafen',
  transmit: 'Transmit', vad: 'Voice activity', ptt: 'Push to talk', continuous: 'Always on', voiceSettings: 'Voice settings...',
  disconnect: 'Disconnect', closeToTray: 'Close to tray', quit: 'Quit mumh5'
};
type TrayLabels = typeof ENGLISH;

let tray: Tray | null = null;
let state: TrayState | null = null;
let closeToTray = true;
let quitting = false;
let blinkTimer: ReturnType<typeof setInterval> | null = null;
let lit = false;
const prefsFile = () => path.join(app.getPath('userData'), 'tray.json');

export async function setupTray(getWindow: () => BrowserWindow | null, send: (action: string) => void): Promise<void> {
  try { closeToTray = JSON.parse(await fs.readFile(prefsFile(), 'utf8')).closeToTray !== false; } catch { /* defaults */ }

  const show = () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  // A minimized window counts as hidden, so the click brings it back
  const toggle = () => {
    const win = getWindow();
    if (win?.isVisible() && !win.isMinimized()) win.hide();
    else show();
  };

  const rebuild = () => {
    if (!tray || !state) return;
    const win = getWindow();
    const s = state;
    const l: TrayLabels = { ...ENGLISH, ...s.labels };
    const menu = Menu.buildFromTemplate([
      { label: win?.isVisible() && !win.isMinimized() ? l.hide : l.show, click: toggle },
      { type: 'separator' },
      { label: s.connected ? l.connected || `Connected: ${s.server}` : l.notConnected, enabled: false },
      { label: l.mute, type: 'checkbox', checked: s.muted, enabled: s.connected, click: () => send('toggle-mute') },
      { label: l.deafen, type: 'checkbox', checked: s.deafened, enabled: s.connected, click: () => send('toggle-deafen') },
      {
        label: l.transmit, submenu: [
          { label: l.vad, type: 'radio', checked: s.mode === 'vad', click: () => send('mode:vad') },
          { label: l.ptt, type: 'radio', checked: s.mode === 'ptt', click: () => send('mode:ptt') },
          { label: l.continuous, type: 'radio', checked: s.mode === 'continuous', click: () => send('mode:continuous') }
        ]
      },
      { label: l.voiceSettings, click: () => { show(); send('settings'); } },
      { label: l.disconnect, enabled: s.connected, click: () => send('disconnect') },
      { type: 'separator' },
      {
        label: l.closeToTray, type: 'checkbox', checked: closeToTray, click: item => {
          closeToTray = item.checked;
          fs.writeFile(prefsFile(), JSON.stringify({ closeToTray })).catch(() => {});
        }
      },
      { label: l.quit, click: () => { quitting = true; app.quit(); } }
    ]);
    tray.setContextMenu(menu);
    // Inspection hook for the end-to-end tests (tray menus cannot be clicked by automation)
    (globalThis as any).__mumh5Tray = {
      state: { ...s, icon: s.icon.slice(0, 22) },
      tooltip: s.tooltip,
      fullIcon: s.icon,
      items: menu.items.map(i => ({ label: i.label, checked: i.checked, enabled: i.enabled })),
      get blinking() { return blinkTimer != null; },
      activate: () => tray?.emit('click'),
      click: (label: string) => { const item = menu.items.find(i => i.label === label); item?.click(undefined, getWindow() ?? undefined, getWindow()?.webContents); }
    };
  };

  app.on('before-quit', () => { quitting = true; });

  // Called for every state change from the renderer
  update = (next: TrayState) => {
    state = next;
    const image = nativeImage.createFromDataURL(next.icon);
    if (!tray) {
      tray = new Tray(image);
      tray.on('click', toggle);
    } else {
      tray.setImage(image);
    }
    tray.setToolTip(next.tooltip);
    if (lit) showIcon();
    rebuild();
  };

  // Keep the Show/Hide label right
  onWindowVisibility = rebuild;
}

export let update: (s: TrayState) => void = () => {};

function showIcon(): void {
  if (tray && state) tray.setImage(nativeImage.createFromDataURL(lit ? state.alertIcon : state.icon));
}

// The tray icon alternates with the alert look until stopped (when the window gets focus)
export function blink(on: boolean): void {
  if (!on) {
    if (blinkTimer) clearInterval(blinkTimer);
    blinkTimer = null;
    if (lit) { lit = false; showIcon(); }
    return;
  }
  if (blinkTimer || !tray) return;
  lit = true;
  showIcon();
  blinkTimer = setInterval(() => { lit = !lit; showIcon(); }, 600);
}
export let onWindowVisibility: () => void = () => {};

// Closing the window hides it while the tray is there, unless the user quits
export function shouldHideOnClose(): boolean {
  return !!tray && closeToTray && !quitting && process.platform !== 'darwin';
}
