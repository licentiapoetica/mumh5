import { mount, type ComponentProps } from 'svelte';
import ZoomView from '../ui/ZoomView.svelte';
import { AppWindow } from './app-window.ts';
import { fullscreenKey } from './fullscreen-key.ts';

interface Options {
  /** The window's name, as `electron/main.ts` knows it. */
  name: string;
  /** Called when it opens and closes. */
  onchange?: (open: boolean) => void;
  /** No window could open. */
  blocked: () => void;
  /** The window came up empty or failed, and is closed again. */
  failed: () => void;
}

/** A picture in a window of its own, to put on another screen. The window is an empty page that
 *  gets the same stream; sound keeps coming from the main window. */
export class PictureWindow {
  open = $state(false);
  /** Props of the picture in the window; it follows them like any component. */
  readonly props = $state<ComponentProps<typeof ZoomView>>({ stream: null });
  private doc: Document | null = null;
  private readonly window: AppWindow;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.window = new AppWindow({
      name: options.name, width: 960, height: 600, failed: options.failed,
      closed: () => { this.doc = null; this.set(false); },
      build: ({ doc, content, signal }) => {
        this.doc = doc;
        content.style.cssText += 'position:relative;display:flex;overflow:hidden;background:#000;user-select:none';
        const toggle = () => { if (doc.fullscreenElement) void doc.exitFullscreen(); else content.requestFullscreen().catch(() => {}); };
        this.props.ondblclick = toggle;
        const key = fullscreenKey(content, { toggle });
        signal.addEventListener('abort', key.destroy);
        return mount(ZoomView, { target: content, props: this.props });
      }
    });
  }

  show(stream: MediaStream | null): void {
    if (this.window.raise()) return;
    this.props.stream = stream;
    const opened = this.window.open();
    if (opened === 'blocked') this.options.blocked();
    if (opened === 'open') this.set(true);
  }

  title(text: string): void { if (this.doc) this.doc.title = `${text} - mumh5`; }

  close(): void { this.window.close(); }

  private set(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.options.onchange?.(open);
  }
}
