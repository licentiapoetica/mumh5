/**
 * Calls lost() if a window the app filled soon shows something else: its content gone, or its
 * page no longer the one it was built in. Reported from Firefox on Windows, where Settings
 * stayed an empty about:blank (cause unknown), so callers close the window and show their
 * content in the page instead. A closed window is left to its pagehide handler.
 */
export function watchPopup(w: Window, content: HTMLElement, lost: () => void, signal: AbortSignal): void {
  const check = () => {
    if (signal.aborted || w.closed) return;
    let intact = false;
    try { intact = w.document === content.ownerDocument && content.isConnected; } catch { /* another origin now */ }
    if (intact) return;
    for (const timer of timers) clearTimeout(timer);
    lost();
  };
  // Timers of this window: one that is still opening or in the background may hold its own back
  const timers = [100, 500, 1500, 4000].map(ms => setTimeout(check, ms));
  signal.addEventListener('abort', () => { for (const timer of timers) clearTimeout(timer); });
}
