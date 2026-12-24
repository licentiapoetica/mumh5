// Player plugins: scripts the user adds for YouTube's player in a channel's media player. The file
// starts with a manifest in a comment, like a theme plugin. See docs/player-plugins.md.
export const PLAYER_PLUGIN_SUFFIX = '.mumh5-player.js';
export const PLAYER_PLUGIN_LIMIT = 256 * 1024;

export interface PlayerPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  /** YouTube's player may go on while the picture or the media player is hidden */
  unseen: boolean;
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;

/** What the file says about itself; null when it is no player plugin of version 1. */
export function parsePlayerPlugin(source: string): PlayerPlugin | null {
  if (source.length > PLAYER_PLUGIN_LIMIT) return null;
  const header = /^\uFEFF?\s*\/\*\s*mumh5-player-plugin\s+([\s\S]*?)\*\//.exec(source);
  if (!header) return null;
  try {
    const m = JSON.parse(header[1]);
    if (m?.api !== 1 || typeof m.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(m.id)) return null;
    if (!text(m.name, 60) || !text(m.version, 20) || !(m.description === undefined || text(m.description, 200))) return null;
    if (m.unseen !== undefined && typeof m.unseen !== 'boolean') return null;
    return { id: m.id, name: m.name.trim(), version: m.version.trim(), description: m.description?.trim() ?? '', unseen: m.unseen === true };
  } catch { return null; }
}
