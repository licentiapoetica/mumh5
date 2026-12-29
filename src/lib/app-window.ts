import { unmount, type mount } from 'svelte';
import { startHints } from './hints.ts';
import { desktop } from './native.ts';
import { popupContent, raiseWindow } from './popup-look.ts';
import { fixSelects } from './popup-select.ts';
import { watchPopup } from './popup-watch.ts';

export interface AppPage {
  w: Window;
  doc: Document;
  content: HTMLElement;
  /** Ends when the window closes, for listeners */
  signal: AbortSignal;
}

interface Options {
  /** The window's name, as `electron/main.ts` knows it. */
  name: string;
  width: number;
  height: number;
  /** Fills the empty page: sets the title and mounts what it shows. */
  build: (page: AppPage) => ReturnType<typeof mount>;
  /** It closed, by whichever way; `byUser` when that was the window's own close button. */
  closed?: (byUser: boolean) => void;
  /** It came up empty or broken, and is closed again. */
  failed: () => void;
}

/** Whether there is room for windows of our own: a phone has none. */
export const hasWindows = (width = window.innerWidth): boolean => !!desktop || width >= 760;

/** The E2E keeps Settings and Roles in the page (localStorage mumh5.settingsInline). */
export function keptInline(): boolean {
  try { return localStorage.getItem('mumh5.settingsInline') === '1'; } catch { return false; /* storage blocked */ }
}

/** A window of the app's own: an empty page in the app's look that runs on the main page's state,
 *  so nothing needs syncing. This opens it and takes it down again; what it shows is the caller's. */
export class AppWindow {
  /** Set once it came up empty or failed. Whoever can show the same in the page does so from then on */
  broken = false;
  private win: Window | null = null;
  private view: ReturnType<typeof mount> | null = null;
  private unfollow: (() => void) | null = null;
  private listeners: AbortController | null = null;
  private readonly options: Options;

  constructor(options: Options) { this.options = options; }

  /** Brings it forward. False while there is none. */
  raise(): boolean {
    if (!this.win || this.win.closed) return false;
    raiseWindow(this.win, this.options.name);
    return true;
  }

  /** `blocked` is a pop-up blocker's no; after `failed` the callback of that name has run.
   *  from: the window of the button, which needs the click to be allowed to open another. */
  open(from: Window = window): 'open' | 'blocked' | 'failed' {
    if (this.raise()) return 'open';
    // One that went away without telling
    this.close();
    const { name, width, height, build } = this.options;
    desktop?.expectWindow(name);
    const w = from.open('', name, `popup,width=${width},height=${height}`);
    if (!w) return 'blocked';
    this.win = w;
    try {
      const doc = w.document;
      doc.head.replaceChildren();
      const { content, dispose } = popupContent(w, name);
      this.unfollow = dispose;
      startHints(doc);
      const { signal } = this.listeners = new AbortController();
      fixSelects(doc, signal);
      w.addEventListener('pagehide', () => { if (this.win === w) this.end(true); }, { signal });
      // Without this it would outlive the app, and keep it running with nothing behind it
      window.addEventListener('pagehide', () => this.close(), { signal });
      this.view = build({ w, doc, content, signal });
      watchPopup(w, content, () => { if (this.win === w) this.fail(); }, signal);
      w.focus();
      return 'open';
    } catch (e) {
      console.error(`Window ${name} failed`, e);
      this.fail();
      return 'failed';
    }
  }

  close(): void { this.end(false); }

  private fail(): void {
    this.close();
    this.broken = true;
    this.options.failed();
  }

  private end(byUser: boolean): void {
    const w = this.win;
    if (!w) return;
    this.win = null;
    this.listeners?.abort();
    this.listeners = null;
    // The content goes before the look of the page around it
    if (this.view) void unmount(this.view);
    this.view = null;
    this.unfollow?.();
    this.unfollow = null;
    this.options.closed?.(byUser);
    if (!w.closed) w.close();
  }
}
