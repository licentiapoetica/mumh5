import { mount, unmount } from 'svelte';
import PlayerWindow from '../ui/PlayerWindow.svelte';
import { startHints } from './hints.ts';
import { popupContent, raiseWindow } from './popup-look.ts';
import { watchPopup } from './popup-watch.ts';
import { fixSelects } from './popup-select.ts';
import { desktop } from './native.ts';
import { t } from './i18n.svelte.ts';
import type { Session } from './session.svelte.ts';

const NAME = 'mumh5-media';

// The channel media player in a window of its own: an empty page that runs on this page's state.
// It stays with the server it was opened on, also while the app shows another one. The sound of
// files and stations keeps coming from the main window.
class PlayerWindowStore {
  /** Whose player is in the window; null while there is none */
  source = $state.raw<Session | null>(null);
  /** Whether an add-on may play in the window: browsers refuse its sound until a click there, and
   *  the media server would hear that the title does not play */
  awake = $state(false);
  private win: Window | null = null;
  private cleanup: (() => void)[] = [];

  /** Opens the window or brings it forward. False when a pop-up blocker said no. */
  open(source: Session): boolean {
    if (this.win && !this.win.closed && this.source === source) {
      raiseWindow(this.win, NAME);
      return true;
    }
    this.close();
    const w = window.open('', NAME, 'popup,width=960,height=640');
    if (!w) return false;
    this.win = w;
    const lost = () => {
      if (this.win !== w) return;
      this.close();
      source.media.error = t('cm.error.window');
    };
    try {
      this.build(w, source, lost);
      w.focus();
    } catch (e) {
      console.error('Player window failed', e);
      lost();
    }
    return true;
  }

  private build(w: Window, source: Session, lost: () => void): void {
    const doc = w.document;
    const { content, dispose } = popupContent(w, NAME);
    this.cleanup.push(dispose);
    content.style.cssText += 'position:relative;display:flex;flex-direction:column;overflow:hidden;background:var(--bg-1)';
    startHints(doc);
    // Add-ons need messages that come from this window (public/player-window.js)
    const script = doc.createElement('script');
    script.src = new URL('player-window.js', document.baseURI).href;
    doc.head.append(script);
    const listeners = new AbortController(), { signal } = listeners;
    this.cleanup.push(() => listeners.abort());
    fixSelects(doc, signal);
    this.awake = !!desktop;
    const wake = () => { if (w.navigator.userActivation?.hasBeenActive ?? true) this.awake = true; };
    for (const type of ['click', 'keydown']) doc.addEventListener(type, wake, { capture: true, signal });
    w.addEventListener('pagehide', () => { if (this.win === w) this.close(); }, { signal });
    // Without this it would outlive the app, with nothing behind it
    window.addEventListener('pagehide', () => this.close(), { signal });
    const view = mount(PlayerWindow, { target: content, props: { source, onclose: () => { if (this.win === w) this.close(); }, ontitle: (title: string) => { doc.title = `${title} - mumh5`; } } });
    this.cleanup.push(() => { void unmount(view); });
    this.source = source;
    watchPopup(w, content, lost, signal);
  }

  /** Puts the player back above the chat. */
  close(): void {
    const w = this.win;
    if (!w) return;
    this.win = null;
    // The player goes before the page around it
    for (const done of this.cleanup.splice(0).reverse()) done();
    this.source = null;
    if (!w.closed) w.close();
  }
}

export const playerWindow = new PlayerWindowStore();
