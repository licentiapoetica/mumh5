// Keeps advertising out of the YouTube player of a channel. Ads come from the same servers as the
// video, so blocking addresses does not help: the entries that schedule them are taken out of the
// player's data before the player reads it. The script goes in through the debugger interface,
// which puts it before the page's own scripts and into YouTube's frame only. Browser extensions
// and their limits play no part here. The entries are those uBlock Origin's lists take out of the
// embedded player (uAssets, filters.txt); when ads come back, look there first.
import type { WebContents } from 'electron';

/** Runs in YouTube's frame. Must not break anything when their data looks different. */
export const FILTER_SCRIPT = `(() => {
  if (!/(^|\\.)youtube(-nocookie)?\\.com$/.test(location.hostname)) return;
  const AD = ['adPlacements', 'playerAds', 'adSlots'];
  const clean = o => {
    try {
      if (o && typeof o === 'object') for (const part of [o, o.playerResponse, o.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse])
        if (part && typeof part === 'object') for (const key of AD) if (key in part) delete part[key];
    } catch {}
    return o;
  };
  // Data written into the page itself never passes JSON.parse
  for (const name of ['ytInitialPlayerResponse', 'playerResponse']) {
    let value;
    try { Object.defineProperty(window, name, { configurable: true, get: () => value, set: v => { value = clean(v); } }); } catch {}
  }
  const parse = JSON.parse;
  JSON.parse = function () { return clean(parse.apply(this, arguments)); };
  const json = Response.prototype.json;
  Response.prototype.json = function () { return json.apply(this, arguments).then(clean); };
})()`;

const AUTO = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe', exclude: false }, { exclude: true }] };

export class YouTubeFilter {
  private on = false;
  private wanted = false;
  private work: Promise<boolean> = Promise.resolve(false);
  private readonly ended = (): void => { this.on = false; this.contents.debugger.off('message', this.listener); };
  private readonly listener = (_e: unknown, method: string, params: any): void => {
    if (method !== 'Target.attachedToTarget') return;
    const id: string = params.sessionId;
    const { debugger: dbg } = this.contents;
    // Whatever goes wrong, the frame must not stay stopped
    dbg.sendCommand('Page.enable', {}, id)
      .then(() => dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: FILTER_SCRIPT, runImmediately: true }, id))
      .catch(() => {})
      .finally(() => { if (dbg.isAttached()) dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, id).catch(() => {}); });
  };
  private readonly contents: WebContents;
  constructor(contents: WebContents) { this.contents = contents; }

  /** Whether the filter is in place afterwards. Without it the player works too. */
  set(on: boolean): Promise<boolean> {
    // One after another, and each brings about what was asked for last
    this.wanted = on;
    return this.work = this.work.then(() => this.apply(this.wanted));
  }

  private async apply(on: boolean): Promise<boolean> {
    if (on === this.on || this.contents.isDestroyed()) return this.on;
    const { debugger: dbg } = this.contents;
    if (!on) {
      this.ended();
      dbg.off('detach', this.ended);
      try { dbg.detach(); } catch { /* already gone */ }
      return false;
    }
    try {
      dbg.attach('1.3');
      dbg.on('message', this.listener);
      await dbg.sendCommand('Target.setAutoAttach', AUTO);
      dbg.once('detach', this.ended);
      return this.on = true;
    } catch {
      dbg.off('message', this.listener);
      try { dbg.detach(); } catch { /* was never attached */ }
      return false;
    }
  }
}
