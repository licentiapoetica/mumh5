import { mount, unmount } from 'svelte';
import RolesWindow from '../ui/RolesWindow.svelte';
import { startHints } from './hints.ts';
import { popupContent, raiseWindow } from './popup-look.ts';
import { watchPopup } from './popup-watch.ts';
import { fixSelects } from './popup-select.ts';
import { desktop } from './native.ts';
import { ui } from './ui.svelte.ts';
import { t } from './i18n.svelte.ts';

type Request = NonNullable<typeof ui.rolesDialog>;

// Roles and members in a window of its own, like Settings: an empty page that runs on this
// page's state, so a saved change shows in the app at once.
class RolesWindowStore {
  private win: Window | null = null;
  private view: ReturnType<typeof mount> | null = null;
  private unfollow: (() => void) | null = null;
  private listeners: AbortController | null = null;
  private props: { jump: Request | null } | null = null;
  // Set once a window came up empty or failed: the dialog in the page from then on
  private inPage = false;

  /**
   * Where every Roles and members item goes: the window, opened or brought forward. False leaves
   * it to the dialog: a phone has no windows, a pop-up blocker said no, or the E2E keeps it
   * inline (localStorage mumh5.settingsInline, which covers this window too).
   */
  present(request: Request): boolean {
    if (this.win && !this.win.closed) {
      // An open window keeps its unsaved changes; only a named tab or person moves it
      if (request.tab || request.userId != null) this.props!.jump = { ...request };
      raiseWindow(this.win, 'mumh5-roles');
      return true;
    }
    let inline = false;
    try { inline = localStorage.getItem('mumh5.settingsInline') === '1'; } catch { /* storage blocked */ }
    if (inline || this.inPage || (!desktop && window.innerWidth < 760)) return false;

    const w = window.open('', 'mumh5-roles', 'popup,width=980,height=760');
    if (!w) return false;
    this.win = w;
    try {
      this.build(w, request);
    } catch (err) {
      console.error('Roles window failed', err);
      this.toPage(request);
      return false;
    }
    w.focus();
    return true;
  }

  private build(w: Window, request: Request) {
    const doc = w.document;
    doc.head.replaceChildren();
    doc.title = t('roles.title');
    const { content, dispose } = popupContent(w, 'mumh5-roles');
    this.unfollow = dispose;
    startHints(doc);

    const listeners = this.listeners = new AbortController();
    fixSelects(doc, listeners.signal);
    w.addEventListener('pagehide', () => { if (this.win === w) this.close(); }, { signal: listeners.signal });
    // Without this it would outlive the app, and keep it running with nothing behind it
    window.addEventListener('pagehide', () => this.close(), { signal: listeners.signal });

    const props = $state({ open: { ...request }, jump: null as Request | null, onclose: () => this.close() });
    this.props = props;
    this.view = mount(RolesWindow, { target: content, props });
    watchPopup(w, content, () => { if (this.win === w) this.toPage(props.jump ?? request); }, listeners.signal);
  }

  /** Closes a window that failed and shows the dialog in the page instead, now and from then on. */
  private toPage(request: Request) {
    this.close();
    this.inPage = true;
    ui.rolesDialog = { ...request };
  }

  close() {
    const w = this.win;
    if (!w) return;
    this.win = null;
    this.props = null;
    this.listeners?.abort();
    this.listeners = null;
    this.unfollow?.();
    this.unfollow = null;
    if (this.view) unmount(this.view);
    this.view = null;
    if (!w.closed) w.close();
  }
}

export const rolesWindow = new RolesWindowStore();
