import { mount } from 'svelte';
import SettingsWindow from '../ui/SettingsWindow.svelte';
import { AppWindow, hasWindows, keptInline, type AppPage } from './app-window.ts';
import { ui } from './ui.svelte.ts';
import { t } from './i18n.svelte.ts';

type Tab = typeof ui.settingsTab;

// Settings in a window of its own, beside the app it changes, so every change shows there at once.
class SettingsWindowStore {
  isOpen = $state(false);
  // Whether the person last used that window: a question from Settings is asked where they are
  private usedLast = false;
  promptHere = $derived(!!ui.prompt && this.isOpen && this.usedLast);

  // The section last asked for
  private tab: Tab = 'voice';
  private props: { jump: { tab: Tab } | null } | null = null;
  private readonly window = new AppWindow({
    name: 'mumh5-settings', width: 920, height: 820,
    build: page => this.build(page),
    closed: () => {
      this.isOpen = false;
      ui.schemesOpen = false;
    },
    // The dialog in the page instead
    failed: () => {
      ui.settingsTab = this.tab;
      ui.settingsOpen = true;
    }
  });

  /**
   * Where every Settings button goes: the window, opened or brought forward. False leaves it to
   * the dialog: a phone has no windows, a pop-up blocker said no, the window failed before, or the
   * E2E keeps it inline. Voice is the tab every plain Settings button asks for, so it does not
   * move an open window off the section in use.
   */
  present(tab: Tab): boolean {
    if (this.show(tab === 'voice' ? undefined : tab)) return true;
    if (keptInline() || this.window.broken || !hasWindows()) return false;
    return this.open(tab);
  }

  /** False when the window could not be opened (a pop-up blocker). */
  open(tab: Tab): boolean {
    if (this.show(tab)) return true;
    this.tab = tab;
    if (this.window.open() !== 'open') return false;
    this.isOpen = true;
    return true;
  }

  private build({ doc, content, signal }: AppPage) {
    doc.title = t('settings.title');
    this.usedLast = true;
    for (const type of ['pointerdown', 'keydown']) {
      doc.addEventListener(type, () => { this.usedLast = true; }, { capture: true, signal });
      document.addEventListener(type, () => { this.usedLast = false; }, { capture: true, signal });
    }
    const props = $state({ tab: this.tab, jump: null as { tab: Tab } | null, onclose: () => this.close(), asking: () => this.promptHere });
    this.props = props;
    return mount(SettingsWindow, { target: content, props });
  }

  /** Brings the window forward, on a section if one is named. False while it is closed. */
  show(tab?: Tab): boolean {
    if (!this.window.raise()) return false;
    if (tab) {
      this.tab = tab;
      this.props!.jump = { tab };
    }
    return true;
  }

  close(): void { this.window.close(); }
}

export const settingsWindow = new SettingsWindowStore();
