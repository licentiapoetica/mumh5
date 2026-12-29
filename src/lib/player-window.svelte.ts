import { mount } from 'svelte';
import PlayerWindow from '../ui/PlayerWindow.svelte';
import { AppWindow, type AppPage } from './app-window.ts';
import { desktop } from './native.ts';
import { t } from './i18n.svelte.ts';
import type { Session } from './session.svelte.ts';

// The channel media player in a window of its own. It stays with the server it was opened on, also
// while the app shows another one. The sound of files and stations keeps coming from the main window.
class PlayerWindowStore {
  /** Whose player is in the window; null while there is none */
  source = $state.raw<Session | null>(null);
  /** Whether an add-on may play in the window: browsers refuse its sound until a click there, and
   *  the media server would hear that the title does not play */
  awake = $state(false);
  // Whose player the window was last opened for
  private wanted: Session | null = null;
  private readonly window = new AppWindow({
    name: 'mumh5-media', width: 960, height: 640,
    build: page => this.build(page, this.wanted!),
    closed: () => { this.source = null; },
    failed: () => { this.wanted!.media.error = t('cm.error.window'); }
  });

  /** Opens the window or brings it forward. False when a pop-up blocker said no. */
  open(source: Session): boolean {
    if (this.source !== source) this.close();
    this.wanted = source;
    const opened = this.window.open();
    if (opened === 'open') this.source = source;
    return opened !== 'blocked';
  }

  private build({ w, doc, content, signal }: AppPage, source: Session) {
    content.style.cssText += 'position:relative;display:flex;flex-direction:column;overflow:hidden;background:var(--bg-1)';
    // Add-ons need messages that come from this window (public/player-window.js)
    const script = doc.createElement('script');
    script.src = new URL('player-window.js', document.baseURI).href;
    doc.head.append(script);
    this.awake = !!desktop;
    const wake = () => { if (w.navigator.userActivation?.hasBeenActive ?? true) this.awake = true; };
    for (const type of ['click', 'keydown']) doc.addEventListener(type, wake, { capture: true, signal });
    // Asked for after an update, when another window may have taken this one's place
    const onclose = () => { if (!signal.aborted) this.close(); };
    return mount(PlayerWindow, { target: content, props: { source, onclose, ontitle: (title: string) => { doc.title = `${title} - mumh5`; } } });
  }

  /** Puts the player back above the chat. */
  close(): void { this.window.close(); }
}

export const playerWindow = new PlayerWindowStore();
