// Player add-ons on this device (docs/addons.md): the files, and the pages they run in. Each has an
// address of its own under mumh5-addon://, so it is a stranger to the app's page and to the others.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ADDON_PAGE, addonPolicy, parseAddon, type Addon } from '../src/core/addon.ts';

const isId = (id: string) => /^[a-z][a-z0-9-]*$/.test(id);

function compiles(source: string): boolean {
  // Compiled, never run here
  try { new Function(source); return true; } catch { return false; }
}

export class AddonStore {
  private readonly dir: string;
  constructor(userData: string) { this.dir = path.join(userData, 'addons'); }
  private file(id: string): string { return path.join(this.dir, `addon-${id}.js`); }

  private async read(id: string): Promise<{ addon: Addon; source: string } | null> {
    const source = await fs.readFile(this.file(id), 'utf8').catch(() => '');
    const addon = parseAddon(source);
    return addon?.id === id ? { addon, source } : null;
  }

  async list(): Promise<Addon[]> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const ids = names.map(n => /^addon-([a-z][a-z0-9-]*)\.js$/.exec(n)?.[1]).filter(id => id != null).sort();
    return (await Promise.all(ids.map(id => this.read(id)))).filter(x => x !== null).map(x => x.addon);
  }

  /** Also replaces an older version of the same add-on. null: not a usable one. */
  async add(source: string): Promise<Addon | null> {
    const addon = parseAddon(source);
    if (!addon || !compiles(source)) return null;
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = this.file(addon.id), next = `${file}.${randomUUID()}.new`;
    await fs.writeFile(next, source, { mode: 0o600 });
    await fs.rename(next, file);
    return addon;
  }
  async remove(id: string): Promise<void> { if (isId(id)) await fs.rm(this.file(id), { force: true }); }

  /** Answers for mumh5-addon://<id>/ */
  async serve(url: string): Promise<Response> {
    const u = new URL(url), found = isId(u.hostname) ? await this.read(u.hostname) : null;
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (found && u.pathname === '/') return new Response(ADDON_PAGE, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': addonPolicy(found.addon) } });
    if (found && u.pathname === '/addon.js') return new Response(found.source, { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } });
    return new Response('', { status: 404, headers });
  }
}
