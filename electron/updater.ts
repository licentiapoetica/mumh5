// Installs a newer build from the rolling "snapshot" release. Only on the formats that can
// replace themselves (AppImage, Windows installer, a .tar.gz installed for the user by its
// install.sh); the deb, the copy in /opt and macOS keep the link to the release page. Nothing is
// contacted until the user asks: the renderer's check says a build is out, and "Download and
// restart" is the first request for the update files.
import { app } from 'electron';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { autoUpdater as builtinUpdater, BaseUpdater, type AppUpdater } from 'electron-updater';
import type { InstallOptions } from 'electron-updater/out/BaseUpdater';
import type { DownloadExecutorResult, DownloadExecutorTask, DownloadUpdateOptions } from 'electron-updater/out/AppUpdater';
import { findFile } from 'electron-updater/out/providers/Provider';
import { IDLE_INSTALL, type InstallState } from '../src/core/update-check.ts';
import type { AppIpc } from './app-ipc.ts';
import { installTarGz, tarInstallDir } from './tar-install.ts';

// A feed to use instead of the baked-in one: only in an unpackaged app (the E2E), so nobody can
// redirect an installed build through its environment.
const devFeed = !app.isPackaged ? process.env.MUMH5_UPDATE_FEED : undefined;

// A .tar.gz install, by the folder it lives in. electron-updater has no updater for it: this one
// takes the .tar.gz entry that scripts/publish-snapshot.sh adds to latest-linux.yml, and installs
// it with the archive's own install.sh.
const tarDir = app.isPackaged && process.platform === 'linux' && !process.env.APPIMAGE
  ? tarInstallDir(process.execPath, process.env, process.getuid?.() ?? -1) : null;

type DownloadOptions = Parameters<DownloadExecutorTask['task']>[1];

class TarGzUpdater extends BaseUpdater {
  private readonly appDir: string;

  constructor(appDir: string) {
    super();
    this.appDir = appDir;
  }

  protected doDownloadUpdate(options: DownloadUpdateOptions): Promise<DownloadExecutorResult> {
    const { provider, info } = options.updateInfoAndProvider;
    const fileInfo = findFile(provider.resolveFiles(info), 'tar.gz', ['AppImage', 'deb', 'rpm', 'pacman', 'exe']);
    if (!fileInfo) return Promise.reject(new Error('The update has no .tar.gz'));
    // Not in the typings; executeDownload passes the expected sha512 in the options, and the
    // download fails if the file does not match it
    const http = (this as unknown as { httpExecutor: { download(url: URL, file: string, options: DownloadOptions): Promise<string> } }).httpExecutor;
    return this.executeDownload({
      fileExtension: 'tar.gz',
      fileInfo,
      downloadUpdateOptions: options,
      task: async (file, downloadOptions) => { await http.download(fileInfo.url, file, downloadOptions); }
    });
  }

  protected doInstall(options: InstallOptions): boolean {
    const archive = this.installerPath;
    if (!archive) return false;
    installTarGz(archive, this.appDir, `${archive}.unpacked`, { ...process.env, PATH: this.sanitizeEnvPath(process.env.PATH ?? '') });
    rmSync(archive, { force: true });
    if (options.isForceRunAfter) app.relaunch();
    return true;
  }
}

export function installSupported(): boolean {
  if (devFeed) return true;
  if (!app.isPackaged) return false;
  return process.platform === 'win32' || (process.platform === 'linux' && (!!process.env.APPIMAGE || !!tarDir));
}

let state: InstallState = IDLE_INSTALL;
let updater: AppUpdater | null = null;
let reportState: (state: InstallState) => void;

function set(next: Partial<InstallState>): void {
  state = { ...state, ...next };
  reportState(state);
}

// The version already downloaded while the feed is asked for a newer one, else empty
let held = '';

// A failed question to the feed leaves a downloaded build ready; only the reason is added
function fail(e: unknown): void {
  const error = e instanceof Error ? e.message : String(e);
  set(held ? { error } : { phase: 'error', error });
}

function configure(): AppUpdater {
  if (updater) return updater;
  // Reading builtinUpdater creates electron-updater's own (AppImage or Windows), so only if it is the one
  const autoUpdater = updater = tarDir ? new TarGzUpdater(tarDir) : builtinUpdater;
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
  autoUpdater.on('error', fail);
  return autoUpdater;
}

let asking = false;

// Always the newest build in the feed. Asked again with a build already downloaded, that one
// stays ready unless the feed has another.
async function download(changes: number): Promise<void> {
  if (!installSupported() || asking || state.phase === 'downloading') return;
  asking = true;
  const autoUpdater = configure();
  held = state.phase === 'ready' ? state.version : '';
  const downloading: InstallState = { ...IDLE_INSTALL, phase: 'downloading', changes };
  set(held ? { error: '' } : downloading);
  try {
    const found = await autoUpdater.checkForUpdates();
    if (held) {
      if (!found?.isUpdateAvailable || found.updateInfo.version === held) return set({ changes });
      // From here the older file is given up: electron-updater clears it for the new one
      held = '';
      set(downloading);
    }
    // The renderer saw a newer commit; the feed may not carry it yet (still publishing) or may
    // not be newer by version (a local build)
    if (!found?.isUpdateAvailable) return set({ phase: 'error', error: 'No installable update is published yet' });
    set({ version: found.updateInfo.version });
    await autoUpdater.downloadUpdate();
  } catch (e) {
    fail(e);
  } finally {
    held = '';
    asking = false;
  }
}

export function setupUpdater(ipc: AppIpc, report: (state: InstallState) => void): void {
  reportState = report;
  ipc.handle('update:supported', () => installSupported());
  ipc.handle('update:state', () => state);
  ipc.handle('update:download', (_e, changes: unknown) => download(Number(changes) || 0));
  ipc.on('update:install', () => {
    if (state.phase !== 'ready') return;
    // silent, then start again; the tray's hide-on-close gives way because quitting is under way
    updater?.quitAndInstall(true, true);
  });
}
