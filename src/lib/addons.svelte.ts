// The player add-ons there are: in the desktop app the ones imported on this device, in the browser
// the ones its operator offers. Each runs in a page of its own (docs/addons.md); this finds the
// right one for a title or a link and talks to its page.
import { accepts, ADDON_API, ADDON_SCHEME, RADIO, readManifest, readMessage, titleAddress, type Addon, type AddonTitle, type FromAddon, type ToAddon } from '../core/addon.ts';
import type { MediaItem } from '../core/media-signal.ts';
import { t } from './i18n.svelte.ts';
import { desktop } from './native.ts';
import { proxyInfo } from './web.svelte.ts';

const FIND_TIME = 45000;

export class AddonError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

class Addons {
  private installed = $state.raw<Addon[]>([]);

  get list(): readonly Addon[] {
    return desktop ? this.installed : (proxyInfo.addons?.list ?? []).map(readManifest).filter(a => a !== null);
  }
  /** Also the player for stations, which is always there but no add-on of the list */
  get(id: string | undefined): Addon | undefined { return id === RADIO ? { id: RADIO, name: t('radio.name'), version: '', description: '', hosts: [], accepts: [], links: [], visible: false } : this.list.find(a => a.id === id); }
  forLink(address: string): Addon | undefined { return this.list.find(a => accepts(a, address.trim())); }

  /** What to copy for a title. The media server names addresses only to people who may add sources, since they can carry private keys. */
  addressOf(item: MediaItem): string | undefined { return item.url ?? (item.addon && titleAddress(this.get(item.addon.id), item.addon.key)); }

  async load(): Promise<void> { if (desktop) this.installed = await desktop.addons.list(); }
  /** Also replaces an older version. null: not a usable add-on. */
  async add(source: string): Promise<Addon | null> {
    const added = await desktop!.addons.add(source);
    await this.load();
    return added;
  }
  async remove(id: string): Promise<void> {
    await desktop!.addons.remove(id);
    await this.load();
  }

  /** A new version is another address, so that it is loaded again. */
  address(addon: Addon): string {
    const root = desktop ? `${ADDON_SCHEME}://${addon.id}/` : `${proxyInfo.addons!.url}/${addon.id}/`;
    return `${root}?v=${encodeURIComponent(addon.version)}`;
  }

  /** The titles behind a link, which the add-on looks up in a page of its own. */
  find(addon: Addon, url: string): Promise<AddonTitle[]> {
    const frame = document.createElement('iframe');
    setUpFrame(frame);
    frame.inert = true;
    frame.tabIndex = -1;
    // Not taken out of the layout: pages that are not rendered may stop
    frame.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:360px;border:0;opacity:0;z-index:-1;pointer-events:none';
    let page: AddonPage | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    return new Promise<AddonTitle[]>((resolve, reject) => {
      timer = setTimeout(() => reject(new AddonError('unreachable')), FIND_TIME);
      page = new AddonPage(frame, new URL(this.address(addon)), m => {
        if (m.type === 'ready') page!.send({ type: 'find', n: 1, url });
        if (m.type !== 'found' || m.n !== 1) return;
        if (m.titles.length) resolve(m.titles);
        else reject(new AddonError(m.error ?? 'unsupported'));
      });
      frame.src = this.address(addon);
      document.body.append(frame);
    }).finally(() => { clearTimeout(timer); page?.close(); frame.remove(); });
  }
}

export const addons = new Addons();
addons.load().catch(() => {});

/** What a page of an add-on may do: play, and nothing with the app around it. */
export function setUpFrame(frame: HTMLIFrameElement): void {
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
  frame.allow = 'autoplay *; encrypted-media *; picture-in-picture *; fullscreen *';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
}

/** The messages with the page in a frame. */
export class AddonPage {
  ready = false;
  private readonly frame: HTMLIFrameElement;
  private readonly origin: string;
  private readonly heard: (m: FromAddon) => void;
  /** Messages go to the window the frame is in, which can be the player's own */
  private readonly view: Window;
  private readonly hello: ReturnType<typeof setInterval>;

  constructor(frame: HTMLIFrameElement, address: URL, heard: (m: FromAddon) => void) {
    this.frame = frame;
    // Addresses of our own scheme have no `origin` in every browser version
    this.origin = `${address.protocol}//${address.host}`;
    this.heard = heard;
    this.view = frame.ownerDocument.defaultView ?? window;
    this.view.addEventListener('message', this.message);
    // Nobody knows when the page starts to listen
    this.hello = setInterval(() => { if (!this.ready) this.send({ type: 'hello', api: ADDON_API }); }, 200);
  }

  send(m: ToAddon): void {
    const target = this.frame.contentWindow;
    if (!target) return;
    // The player's own window sends with a script of its own; until that is there, `hello` repeats
    if (this.view === window) target.postMessage(m, this.origin);
    else (this.view as Window & { mumh5Post?: (target: Window, m: ToAddon, origin: string) => void }).mumh5Post?.(target, m, this.origin);
  }

  private readonly message = (e: MessageEvent): void => {
    if (e.source !== this.frame.contentWindow || e.origin !== this.origin) return;
    const m = readMessage(e.data);
    if (!m || (m.type === 'ready' && this.ready)) return;
    if (m.type === 'ready') this.ready = true;
    this.heard(m);
  };

  close(): void { clearInterval(this.hello); this.view.removeEventListener('message', this.message); }
}
