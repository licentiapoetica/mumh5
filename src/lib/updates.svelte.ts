import { checkDeployed, checkForUpdate, IDLE_INSTALL, WEB_VERSION_FILE, type InstallState, type UpdateInfo } from '../core/update-check.ts';
import { desktop, isWeb } from './native.ts';
import { store } from './settings.svelte.ts';
import { load, save } from './storage.ts';

export const build = __MUMH5_BUILD__;

// The build this page runs (web build only; written into index.html by vite.config.ts)
const webBuild = isWeb ? document.querySelector<HTMLMetaElement>('meta[name="mumh5-build"]')?.content ?? '' : '';

// Desktop asks GitHub, so rarely; the browser build asks its own site, which costs nothing
const EVERY = isWeb ? 10 * 60 * 1000 : 6 * 3600 * 1000;
const KEY = 'mumh5.updateCheck';

interface Saved {
  at: number;         // when GitHub last answered
  commit: string;     // the build that asked; a new build asks again
  info: UpdateInfo | null;
  dismissed: number;  // the bar stays away until the release has more changes than this
}

// Desktop: whether GitHub has a newer release (Download). Browser: whether the site now serves
// another build than this page runs (Reload). Asks at start (after a short wait), now and then
// and when the window comes back, unless turned off in Settings > About.
// The browser state lives only as long as the page: a reload loads what the site serves.
class Updates {
  info = $state<UpdateInfo | null>(null);
  checking = $state(false);
  error = $state('');
  lastCheck = $state(0);
  // Whether this install can fetch and install a newer build itself, and how that is going
  canInstall = $state(false);
  install = $state<InstallState>(IDLE_INSTALL);
  private dismissed = $state(0);
  private dismissedBuild = $state('');
  private readyHidden = $state(false);
  // The rail's update button brought the bar back, past a dismissal or a turned off check
  private revealed = $state(false);
  private started = false;
  private running: Promise<void> | null = null;

  readonly web = isWeb;
  readonly possible = desktop ? !!build.commit : /^[0-9a-f]{6,64}$/.test(webBuild);
  // The server list's update button and its markers: desktop only. The browser build shows its
  // bar by itself and a reload is the update, so a button there would only repeat it.
  readonly inRail = this.possible && !isWeb;

  // Something to act on: a newer build, or one downloading or downloaded
  get available(): boolean {
    return !!this.info?.newer || this.install.phase === 'downloading' || this.install.phase === 'ready';
  }

  // The build waiting for a restart is no longer the newest
  get outdated(): boolean {
    return this.install.phase === 'ready' && !!this.info?.newer && this.info.changes > this.install.changes;
  }

  // The marker on the update button, and where that button is out of sight
  get marked(): boolean {
    return this.inRail && this.available;
  }

  get showBar(): boolean {
    if (this.revealed && this.available) return true;
    // A download in progress stays on screen; a finished one can be put aside (Settings > About still has the restart)
    if (this.install.phase === 'downloading') return true;
    if (this.install.phase === 'ready' && !(this.readyHidden && this.outdated)) return !this.readyHidden;
    if (!this.info?.newer || !store.settings.updateCheck) return false;
    return this.web ? this.info.build !== this.dismissedBuild : this.info.changes > this.dismissed;
  }

  start(): void {
    if (this.started || !this.possible) return;
    this.started = true;
    const d = desktop;
    if (d) {
      void d.updater.supported().then(ok => {
        this.canInstall = ok;
        if (ok) void d.updater.state().then(s => { this.install = s; });
      });
      d.updater.onState(s => { this.install = s; });
    }
    if (!this.web) {
      const saved = load<Saved>(KEY, { at: 0, commit: '', info: null, dismissed: 0 });
      if (saved.commit === build.commit) {
        this.info = saved.info;
        this.lastCheck = saved.at;
        this.dismissed = saved.dismissed;
      }
    }
    const tick = () => { if (store.settings.updateCheck && Date.now() - this.lastCheck >= EVERY) void this.check(); };
    setTimeout(tick, 5000);
    setInterval(tick, 15 * 60 * 1000);
    // Timers are held back in background tabs and on sleeping phones
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }

  // Asked again during a check, it waits for that one
  check(): Promise<void> {
    if (!this.possible) return Promise.resolve();
    return this.running ??= this.ask().finally(() => { this.running = null; });
  }

  private async ask(): Promise<void> {
    this.checking = true;
    this.error = '';
    try {
      const get = (url: string, init?: RequestInit) => fetch(url, { ...init, cache: 'no-store' });
      const signal = AbortSignal.timeout(15000);
      this.info = this.web
        ? await checkDeployed(new URL(WEB_VERSION_FILE, document.baseURI).href, webBuild, get, signal)
        : await checkForUpdate(build.repo, build.commit, get, signal);
      this.lastCheck = Date.now();
      this.persist();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.checking = false;
    }
  }

  dismiss(): void {
    if (this.web) this.dismissedBuild = this.info?.build ?? '';
    else this.dismissed = this.info?.changes ?? 0;
    // Only a finished download is put aside here: a later one still has to offer its restart
    if (this.install.phase === 'ready') this.readyHidden = true;
    this.revealed = false;
    this.persist();
  }

  // The rail's update button: a known update shows at once, and a check runs behind it, since
  // more may have been published. Without one, the check brings the bar if it finds something.
  async reveal(): Promise<void> {
    const known = this.available;
    if (known) this.revealed = true;
    await this.check();
    // A bar put aside during the check comes back only if there is more than it showed (showBar)
    if (!known || !this.available) this.revealed = this.available;
  }

  // Desktop: fetch the build and verify it, then offer the restart (install.phase 'ready')
  download(): void {
    this.readyHidden = false;
    if (desktop) void desktop.updater.download(this.info?.changes ?? 0);
  }

  restart(): void {
    desktop?.updater.install();
  }

  // Browser: the page loads again, from the site (the service worker goes to the network first)
  reload(): void {
    location.reload();
  }

  private persist(): void {
    if (this.web) return;
    save(KEY, { at: this.lastCheck, commit: build.commit, info: $state.snapshot(this.info), dismissed: this.dismissed } satisfies Saved);
  }
}

export const updates = new Updates();
