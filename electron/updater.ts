// Installs a newer build from the rolling "snapshot" release. Only on the two formats that can
// replace themselves (AppImage, Windows installer); the deb, the tar.gz and macOS keep the link to
// the release page. Nothing is contacted until the user asks: the renderer's check says a build
// is out, and "Download and restart" is the first request for the update files.
import { app, BrowserWindow, ipcMain } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { autoUpdater } from 'electron-updater';
import { IDLE_INSTALL, type InstallState } from '../src/core/update-check.ts';

// A feed to use instead of the baked-in one: only in an unpackaged app (the E2E), so nobody can
// redirect an installed build through its environment.
const devFeed = !app.isPackaged ? process.env.MUMH5_UPDATE_FEED : undefined;

export function installSupported(): boolean {
  if (devFeed) return true;
  if (!app.isPackaged) return false;
  return process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE);
}

let state: InstallState = IDLE_INSTALL;
let configured = false;

function set(next: Partial<InstallState>): void {
  state = { ...state, ...next };
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('update:state', state);
}

function configure(): void {
  if (configured) return;
  configured = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = !devFeed;   // a downloaded update is installed when the app is closed instead (never from the E2E)
  autoUpdater.allowDowngrade = false;
  // Release files keep stable names, so the old file a diff would need is never there
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.channel = 'latest';                // snapshot versions would otherwise ask for snapshot.yml
  autoUpdater.logger = null;
  if (devFeed) {
    autoUpdater.forceDevUpdateConfig = true;
    // An unpackaged app reads its feed from a file, not from the packaged app-update.yml
    const dir = path.join(app.getPath('userData'), 'update-dev');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'dev-app-update.yml');
    writeFileSync(file, `provider: generic\nurl: ${JSON.stringify(devFeed)}\nchannel: latest\n`);
    autoUpdater.updateConfigPath = file;
  }
  autoUpdater.on('download-progress', p => set({ phase: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', info => set({ phase: 'ready', percent: 100, version: info.version, error: '' }));
  autoUpdater.on('error', e => set({ phase: 'error', error: e instanceof Error ? e.message : String(e) }));
}

async function download(): Promise<void> {
  if (!installSupported() || state.phase === 'downloading' || state.phase === 'ready') return;
  configure();
  set({ ...IDLE_INSTALL, phase: 'downloading' });
  try {
    const found = await autoUpdater.checkForUpdates();
    // The renderer saw a newer commit; the feed may not carry it yet (still publishing) or may
    // not be newer by version (a local build)
    if (!found?.isUpdateAvailable) return set({ phase: 'error', error: 'No installable update is published yet' });
    set({ version: found.updateInfo.version });
    await autoUpdater.downloadUpdate();
  } catch (e) {
    set({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

export function setupUpdater(): void {
  ipcMain.handle('update:supported', () => installSupported());
  ipcMain.handle('update:state', () => state);
  ipcMain.handle('update:download', () => download());
  ipcMain.on('update:install', () => {
    if (state.phase !== 'ready') return;
    // silent, then start again; the tray's hide-on-close gives way because quitting is under way
    autoUpdater.quitAndInstall(true, true);
  });
}
