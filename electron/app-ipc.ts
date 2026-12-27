// Who may use the main process: only the app's own page. Frames in it (add-ons, YouTube) and the
// app's pop-up windows have no business there; those windows run on the main page's state.
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';

type Page = () => WebContents | null | undefined;

// unloading: a page on its way out has no frame any more, and neither has a removed subframe, so
// that is only for channels it saves on for the last time
export const fromPage = (e: Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>, page: Page, unloading = false): boolean =>
  e.sender === page() && (e.senderFrame ? e.senderFrame === e.sender.mainFrame : unloading);

export type AppIpc = {
  handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown, unloading?: boolean): void;
  on(channel: string, fn: (e: IpcMainEvent, ...args: any[]) => void, unloading?: boolean): void;
};

/** ipcMain, for the app's page only. */
export function appIpc(ipc: Pick<IpcMain, 'handle' | 'on'>, page: Page): AppIpc {
  return {
    handle(channel, fn, unloading = false) {
      ipc.handle(channel, (e, ...args) => {
        if (!fromPage(e, page, unloading)) throw new Error('Not allowed');
        return fn(e, ...args);
      });
    },
    on(channel, fn, unloading = false) {
      ipc.on(channel, (e, ...args) => {
        if (fromPage(e, page, unloading)) fn(e, ...args);
        // Whoever asked synchronously would wait for ever
        else e.returnValue = null;
      });
    }
  };
}

const SOON = 1000;

/** Electron does not say which frame opens a window, so the app's page announces its own just
 *  before; one that was not announced is refused. An announcement counts once. */
export class PopupGate {
  private name: string | null = null;
  private at = 0;

  expect(name: string, now = Date.now()): void { this.name = name; this.at = now; }

  take(name: string, now = Date.now()): boolean {
    if (this.name !== name) return false;
    this.name = null;
    return now - this.at < SOON;
  }
}
