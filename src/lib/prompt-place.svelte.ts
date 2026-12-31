import { ui } from './ui.svelte.ts';

type Place = 'settings' | 'roles';

// Where ui.prompt is shown: in the window the person used last, which may be one of the app's own.
class PromptPlace {
  // Not reactive on purpose: a question stays where it came up when another window is clicked
  private last: Place | null = null;
  private open = $state.raw<Place[]>([]);
  /** Null is the main window, which also takes over the question of a window that closes. */
  readonly current = $derived(ui.prompt && this.last && this.open.includes(this.last) ? this.last : null);

  /** A window of the app's own that shows questions, until `signal` ends. */
  follow(place: Place, doc: Document, signal: AbortSignal): void {
    this.last = place;
    this.open = [...this.open, place];
    for (const type of ['pointerdown', 'keydown']) {
      doc.addEventListener(type, () => { this.last = place; }, { capture: true, signal });
      document.addEventListener(type, () => { this.last = null; }, { capture: true, signal });
    }
    signal.addEventListener('abort', () => { this.open = this.open.filter(p => p !== place); });
  }
}

export const promptPlace = new PromptPlace();
