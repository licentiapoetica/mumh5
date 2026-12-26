import { mount } from 'svelte';
import ThemeCreator from '../ui/ThemeCreator.svelte';
import { AppWindow, hasWindows } from './app-window.ts';
import { desktop } from './native.ts';
import { studio } from './theme-studio.svelte.ts';
import { t } from './i18n.svelte.ts';

// The creator in a window of its own, so the app behind it keeps its layout and shows every
// change at once.
class ThemeWindow {
  private readonly window = new AppWindow({
    name: 'mumh5-themes', width: 460, height: 820,
    build: ({ doc, content }) => {
      doc.title = t('creator.title');
      return mount(ThemeCreator, { target: content });
    },
    closed: byUser => { if (byUser) studio.windowClosed(); },
    // The creator in the page instead
    failed: () => { studio.place = 'inline'; }
  });

  /** from: the window of the button, which needs the click to be allowed to open another. */
  show(from: Window = window) {
    if (this.window.raise()) return;
    // The desktop app only allows this window from its main page
    const opened = !this.window.broken && hasWindows(from.innerWidth) && this.window.open(desktop ? window : from) === 'open';
    studio.place = opened ? 'window' : 'inline';
  }

  /** Starts something in the creator from a button; reads the button's window first, since
   *  starting closes a Settings dialog and with it the button. */
  openFrom(button: HTMLElement, start: () => void) {
    const from = button.ownerDocument.defaultView ?? window;
    start();
    this.show(from);
  }

  close(): void { this.window.close(); }
}

export const themeWindow = new ThemeWindow();
studio.onfinish = () => themeWindow.close();
