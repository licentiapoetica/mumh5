import { mount, type Snippet } from 'svelte';
import StreamWindow from '../ui/StreamWindow.svelte';
import { AppWindow } from './app-window.ts';

interface Options {
  /** Called when it opens and closes. */
  onchange: (open: boolean) => void;
  /** The window came up empty or failed, and is closed again. */
  failed: () => void;
}

/** A stream in a window of its own, to put on another screen: the stage's own view of it, with its
 *  controls, menu and statistics. The sound keeps coming from the main window. */
export class StreamWindowStore {
  private doc: Document | null = null;
  private view: Snippet | null = null;
  private readonly window: AppWindow;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.window = new AppWindow({
      name: 'mumh5-stream', width: 960, height: 600, failed: options.failed,
      closed: () => { this.doc = null; options.onchange(false); },
      build: ({ w, doc, content }) => {
        this.doc = doc;
        content.style.cssText += 'position:relative;display:flex;flex-direction:column;overflow:hidden;background:#000';
        return mount(StreamWindow, { target: content, props: { win: w, view: this.view! } });
      }
    });
  }

  /** Opens it or brings it forward. False when a pop-up blocker said no. */
  open(view: Snippet): boolean {
    this.view = view;
    const opened = this.window.open();
    if (opened === 'open') this.options.onchange(true);
    return opened !== 'blocked';
  }

  title(text: string): void { if (this.doc) this.doc.title = `${text} - mumh5`; }

  close(): void { this.window.close(); }
}
