import { mount, unmount, type ComponentProps } from 'svelte';
import ZoomView from '../ui/ZoomView.svelte';
import { popupContent, raiseWindow } from './popup-look.ts';
import { watchPopup } from './popup-watch.ts';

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
  private window: Window | null = null;
  private cleanup: (() => void)[] = [];
  private readonly options: Options;

  constructor(options: Options) { this.options = options; }

  show(stream: MediaStream | null): void {
    const { name, blocked, failed } = this.options;
    if (this.window && !this.window.closed) return raiseWindow(this.window, name);
    const w = window.open('', name, 'popup,width=960,height=600');
    if (!w) return blocked();
    this.window = w;
    this.set(true);
    const lost = () => {
      if (this.window !== w) return;
      this.close();
      failed();
    };
    try {
      const { content, dispose } = popupContent(w, name);
      this.cleanup.push(dispose);
      content.style.cssText += 'position:relative;display:flex;overflow:hidden;background:#000;user-select:none';
      this.props.stream = stream;
      this.props.ondblclick = () => { if (w.document.fullscreenElement) void w.document.exitFullscreen(); else content.requestFullscreen().catch(() => {}); };
      const view = mount(ZoomView, { target: content, props: this.props });
      this.cleanup.push(() => { void unmount(view); });
      const watching = new AbortController();
      this.cleanup.push(() => watching.abort());
      w.addEventListener('pagehide', () => { if (this.window === w) this.forget(); }, { signal: watching.signal });
      watchPopup(w, content, lost, watching.signal);
    } catch (e) {
      console.error('Picture window failed', e);
      lost();
    }
  }

  title(text: string): void { if (this.window) this.window.document.title = `${text} - mumh5`; }

  close(): void {
    const w = this.window;
    this.forget();
    w?.close();
  }

  private forget(): void {
    // The watch ends first, the picture goes before the page around it
    for (const done of this.cleanup.splice(0).reverse()) done();
    this.window = null;
    this.set(false);
  }

  private set(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.options.onchange?.(open);
  }
}
