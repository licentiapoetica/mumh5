import { mount } from 'svelte';
import RolesWindow from '../ui/RolesWindow.svelte';
import { AppWindow, hasWindows, keptInline, type AppPage } from './app-window.ts';
import { promptPlace } from './prompt-place.svelte.ts';
import { ui } from './ui.svelte.ts';
import { t } from './i18n.svelte.ts';

type Request = NonNullable<typeof ui.rolesDialog>;

// Roles and members in a window of its own, like Settings, so a saved change shows in the app at once.
class RolesWindowStore {
  // What the window was opened on
  private request: Request = {};
  private props: { jump: Request | null } | null = null;
  private readonly window = new AppWindow({
    name: 'mumh5-roles', width: 980, height: 760,
    build: page => this.build(page),
    // The dialog in the page instead
    failed: () => { ui.rolesDialog = { ...this.request }; }
  });

  /**
   * Where every Roles and members item goes: the window, opened or brought forward. False leaves
   * it to the dialog: a phone has no windows, a pop-up blocker said no, the window failed before,
   * or the E2E keeps it inline.
   */
  present(request: Request): boolean {
    if (this.window.raise()) {
      // An open window keeps its unsaved changes; only a named tab or person moves it
      if (request.tab || request.userId != null) {
        this.request = request;
        this.props!.jump = { ...request };
      }
      return true;
    }
    if (keptInline() || this.window.broken || !hasWindows()) return false;
    this.request = request;
    return this.window.open() === 'open';
  }

  private build({ doc, content, signal }: AppPage) {
    doc.title = t('roles.title');
    promptPlace.follow('roles', doc, signal);
    const props = $state({ open: { ...this.request }, jump: null as Request | null, onclose: () => this.close() });
    this.props = props;
    return mount(RolesWindow, { target: content, props });
  }

  close(): void { this.window.close(); }
}

export const rolesWindow = new RolesWindowStore();
