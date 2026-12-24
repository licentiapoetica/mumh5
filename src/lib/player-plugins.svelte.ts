// The player plugins on this device, for Settings and for what they allow. Desktop only: main keeps
// the files and runs them in YouTube's frame (electron/player-plugins.ts).
import type { PlayerPlugin } from '../core/player-plugin.ts';
import { desktop } from './native.ts';
import { store } from './settings.svelte.ts';

class PlayerPlugins {
  list = $state<PlayerPlugin[]>([]);

  async load(): Promise<void> { if (desktop) this.list = await desktop.playerPlugins.list(); }
  async add(source: string): Promise<PlayerPlugin | null> {
    const added = await desktop!.playerPlugins.add(source);
    await this.load();
    return added;
  }
  async remove(id: string): Promise<void> {
    await desktop!.playerPlugins.remove(id);
    await this.load();
  }
  /** Whether YouTube's player may go on unseen. mumh5 by itself always shows it. */
  get unseen(): boolean { return store.settings.playerPlugins && this.list.some(p => p.unseen); }
}

export const playerPlugins = new PlayerPlugins();
playerPlugins.load().catch(() => {});
