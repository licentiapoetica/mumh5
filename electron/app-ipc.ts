// Who may use the main process: only the app's own page. Frames in it (add-ons, YouTube) and the
// app's pop-up windows have no business there; those windows run on the main page's state.
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';

type Page = () => WebContents | null | undefined;

// Without a frame the page is just unloading, which is when it saves for the last time
export const fromPage = (e: Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>, page: Page): boolean =>
  e.sender === page() && (!e.senderFrame || e.senderFrame === e.sender.mainFrame);

export type AppIpc = Pick<IpcMain, 'handle'> & { on(channel: string, fn: (e: IpcMainEvent, ...args: any[]) => void): void };

/** ipcMain, for the app's page only. */
export function appIpc(ipc: Pick<IpcMain, 'handle' | 'on'>, page: Page): AppIpc {
  return {
    handle(channel, fn) {
      ipc.handle(channel, (e, ...args) => {
        if (!fromPage(e, page)) throw new Error('Not allowed');
        return fn(e, ...args);
      });
    },
    on(channel, fn) {
      ipc.on(channel, (e, ...args) => {
        if (fromPage(e, page)) fn(e, ...args);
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
