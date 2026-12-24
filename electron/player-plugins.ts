// Player plugins: scripts the user added for YouTube's player in a channel. They go in through the
// debugger interface, which puts them before the page's own scripts and into YouTube's frame only;
// the app's own page never runs them. mumh5 ships none. See docs/player-plugins.md.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import { PLAYER_FRAME } from '../src/core/youtube-embed.ts';
import { parsePlayerPlugin, type PlayerPlugin } from '../src/core/player-plugin.ts';

/** The plugin for the channel player's frame, not for YouTube videos in the chat; null when it does not compile. */
export function frameScript(source: string): string | null {
  // Compiled, never run here. It has to be complete by itself, so it cannot close the function
  // around it and reach another frame.
  try { new Function(source); } catch { return null; }
  return `(() => {
  if (!/(^|\\.)youtube(-nocookie)?\\.com$/.test(location.hostname) || window.name !== ${JSON.stringify(PLAYER_FRAME)}) return;
  (function () {
${source}
  })();
})()`;
}

/** The files, one for each plugin, in the app's data folder. */
export class PlayerPluginStore {
  private readonly dir: string;
  constructor(userData: string) { this.dir = path.join(userData, 'player-plugins'); }
  private file(id: string): string { return path.join(this.dir, `plugin-${id}.js`); }

  private async read(): Promise<{ plugin: PlayerPlugin; script: string }[]> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const found = await Promise.all(names.filter(n => /^plugin-.*\.js$/.test(n)).sort().map(async n => {
      const source = await fs.readFile(path.join(this.dir, n), 'utf8').catch(() => '');
      const plugin = parsePlayerPlugin(source), script = plugin && frameScript(source);
      return plugin && script ? { plugin, script } : null;
    }));
    return found.filter(x => x !== null);
  }
  async list(): Promise<PlayerPlugin[]> { return (await this.read()).map(x => x.plugin); }
  async scripts(): Promise<string[]> { return (await this.read()).map(x => x.script); }

  /** Also replaces an older version of the same plugin. null: not a usable plugin. */
  async add(source: string): Promise<PlayerPlugin | null> {
    const plugin = parsePlayerPlugin(source);
    if (!plugin || !frameScript(source)) return null;
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = this.file(plugin.id);
    await fs.writeFile(`${file}.new`, source, { mode: 0o600 });
    await fs.rename(`${file}.new`, file);
    return plugin;
  }
  async remove(id: string): Promise<void> {
    if (/^[a-z][a-z0-9-]*$/.test(id)) await fs.rm(this.file(id), { force: true });
  }
}

const AUTO = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe', exclude: false }, { exclude: true }] };

export class PlayerPluginRunner {
  private scripts: string[] = [];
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
      .then(() => Promise.all(this.scripts.map(source => dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true }, id))))
      .catch(() => {})
      .finally(() => { if (dbg.isAttached()) dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, id).catch(() => {}); });
  };
  private readonly contents: WebContents;
  private readonly load: () => Promise<string[]>;
  constructor(contents: WebContents, load: () => Promise<string[]>) { this.contents = contents; this.load = load; }

  /** Whether plugins are in place for the next frame. Without them the player works too. */
  set(on: boolean): Promise<boolean> {
    // One after another, and each brings about what was asked for last
    this.wanted = on;
    return this.work = this.work.then(() => this.apply(this.wanted));
  }

  private async apply(on: boolean): Promise<boolean> {
    if (on) {
      this.scripts = await this.load().catch(() => []);
      // Nothing to run, so no debugger either
      if (!this.scripts.length) on = false;
    }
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
