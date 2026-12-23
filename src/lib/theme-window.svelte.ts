import { mount, unmount } from 'svelte';
import ThemeCreator from '../ui/ThemeCreator.svelte';
import { startHints } from './hints.ts';
import { popupContent, raiseWindow } from './popup-look.ts';
import { watchPopup } from './popup-watch.ts';
import { desktop } from './native.ts';
import { studio } from './theme-studio.svelte.ts';
import { t } from './i18n.svelte.ts';

// The creator in a window of its own, an empty page that runs on this page's state, so the app
// behind it keeps its layout and shows every change at once.
class ThemeWindow {
  private win: Window | null = null;
  private view: ReturnType<typeof mount> | null = null;
  private unfollow: (() => void) | null = null;
  private listeners: AbortController | null = null;
  // Set once a window came up empty or failed: the creator in the page from then on
  private inPage = false;

  /** from: the window of the button, which needs the click to be allowed to open another. */
  show(from: Window = window) {
    if (this.win && !this.win.closed) {
      raiseWindow(this.win, 'mumh5-themes');
      return;
    }
    if (this.inPage) {
      studio.place = 'inline';
      return;
    }
    // The desktop app only allows this window from its main page. A phone has no windows.
    const w = desktop ? window.open('', 'mumh5-themes', 'popup,width=460,height=820')
      : from.innerWidth >= 760 ? from.open('', 'mumh5-themes', 'popup,width=460,height=820') : null;
    if (!w) {
      studio.place = 'inline';
      return;
    }
    this.win = w;
    try {
      this.build(w);
    } catch (err) {
      console.error('Theme creator window failed', err);
      this.toPage();
      return;
    }
    studio.place = 'window';
    w.focus();
  }

  private build(w: Window) {
    const doc = w.document;
    doc.head.replaceChildren();
    doc.title = t('creator.title');
    const { content, dispose } = popupContent(w, 'mumh5-themes');
    this.unfollow = dispose;
    startHints(doc);

    const listeners = this.listeners = new AbortController();
    w.addEventListener('pagehide', () => {
      if (this.win !== w) return;
      this.close();
      studio.windowClosed();
    }, { signal: listeners.signal });
    // Without this it would outlive the app, and keep it running with nothing behind it
    window.addEventListener('pagehide', () => this.close(), { signal: listeners.signal });

    this.view = mount(ThemeCreator, { target: content });
    watchPopup(w, content, () => { if (this.win === w) this.toPage(); }, listeners.signal);
  }

  /** Closes a window that failed and shows the creator in the page instead, now and from then on. */
  private toPage() {
    this.close();
    this.inPage = true;
    studio.place = 'inline';
  }

  /** Starts something in the creator from a button; reads the button's window first, since
   *  starting closes a Settings dialog and with it the button. */
  openFrom(button: HTMLElement, start: () => void) {
    const from = button.ownerDocument.defaultView ?? window;
    start();
    this.show(from);
  }

  close() {
    const w = this.win;
    if (!w) return;
    this.win = null;
    this.listeners?.abort();
    this.listeners = null;
    this.unfollow?.();
    this.unfollow = null;
    if (this.view) unmount(this.view);
    this.view = null;
    if (!w.closed) w.close();
  }
}

export const themeWindow = new ThemeWindow();
studio.onfinish = () => themeWindow.close();
