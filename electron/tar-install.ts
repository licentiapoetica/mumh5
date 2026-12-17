// Updating a .tar.gz install in place. Only a copy that build/linux/install.sh put into the user's
// data folder qualifies: the new archive's own install.sh then replaces it exactly as running it by
// hand would (app folder, "mumh5" command and menu entry). The copy for everyone in /opt needs root
// and keeps the Download link, as does a .tar.gz that was only unpacked somewhere.
import { accessSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

// The folder install.sh --user installs to, as it computes it
function userAppDir(env: NodeJS.ProcessEnv): string | null {
  const data = env.XDG_DATA_HOME || (env.HOME ? path.join(env.HOME, '.local', 'share') : '');
  return data ? path.join(data, 'mumh5') : null;
}

function real(p: string): string {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

// The app folder when this program runs from a user install made by install.sh that install.sh
// --user would replace, and that this user may replace; null otherwise.
export function tarInstallDir(execPath: string, env: NodeJS.ProcessEnv, uid: number): string | null {
  if (uid === 0) return null;
  const dir = path.dirname(execPath);
  const target = userAppDir(env);
  if (!target || real(dir) !== real(target)) return null;
  try {
    if (readFileSync(path.join(dir, '.mumh5-install'), 'utf8').trim() !== 'user') return null;
    // install.sh removes the folder and moves the new copy beside it into its place
    accessSync(dir, constants.W_OK);
    accessSync(path.dirname(dir), constants.W_OK);
  } catch {
    return null;
  }
  return dir;
}

function sha256(file: string): string {
  const hash = createHash('sha256');
  const buf = Buffer.alloc(1 << 20);
  const fd = openSync(file, 'r');
  try {
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

// Synchronous, because electron-updater installs from the quit handler. The archive's hash was
// checked by the download. A running copy keeps its open files; the new one starts next time.
export function installTarGz(archive: string, appDir: string, work: string, env: NodeJS.ProcessEnv): void {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    execFileSync('tar', ['-xzf', archive, '-C', work], { env, stdio: 'pipe' });
    const top = readdirSync(work, { withFileTypes: true }).filter(e => e.isDirectory());
    const installer = top.length === 1 ? path.join(work, top[0].name, 'install.sh') : '';
    if (!installer || !existsSync(installer)) throw new Error('The archive has no install.sh');
    execFileSync('sh', [installer, '--user'], { env, stdio: 'pipe' });
    // scripts/install-snapshot.sh tells by this whether a newer build is out
    writeFileSync(path.join(appDir, '.snapshot-sha256'), `${sha256(archive)}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
