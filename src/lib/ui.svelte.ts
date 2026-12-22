import type { CertDetails } from '../core/transport.ts';
import type { SavedServer } from './settings.svelte.ts';

export interface PromptRequest {
  title: string;
  label: string;
  confirm: string;
  danger?: boolean;
  input?: 'text' | 'password' | 'none';
  initial?: string;
  maxlength?: number;
  text?: string;
  onsubmit: (value: string) => void;
  // Closed without confirming
  oncancel?: () => void;
}

export interface CertRequest {
  title: string;
  chain: CertDetails[];
  status?: { ok: boolean; text: string };
}

export interface Poke {
  id: number;
  server: string;
  serverName: string;
  from: number;
  name: string;
  note: string;
  time: number;
}

// index: the toolbar item that was clicked. spacers, you: whether this toolbar draws them
export interface ToolbarEdit { x: number; y: number; index: number | null; spacers: boolean; you: boolean }

// App-wide dialogs that can be opened from anywhere (menus, panels)
class Ui {
  // Whether chats open as tabs above the log, so the channel tree need not mark the open text channel
  chatTabs = $state(false);
  prompt = $state<PromptRequest | null>(null);
  // Write to a voice channel you are not in (it has no chat of its own)
  channelMessage = $state<{ id: number; server: string } | null>(null);
  cert = $state<CertRequest | null>(null);
  settingsOpen = $state(false);
  wizard = $state<'setup' | 'add' | null>(null);
  // Quick audio popover from right-clicking mute (input) or deafen (output); tools: opened from the toolbar
  quickAudio = $state<{ kind: 'input' | 'output'; anchor: HTMLElement; x: number; top: number; bottom: number; tools?: ToolbarEdit } | null>(null);
  // The toolbar's editor, from right-clicking it
  toolbarEdit = $state<ToolbarEdit | null>(null);
  settingsTab = $state<'voice' | 'video' | 'sharing' | 'sounds' | 'appearance' | 'accessibility' | 'files' | 'identities' | 'shortcuts' | 'about'>('voice');
  shortcutHelp = $state(false);
  publicServers = $state(false);
  serverInfo = $state(false);
  // Image shown large (clicked in the chat or in a description)
  image = $state<string | null>(null);
  // The dialog for editing your own picture, name and description
  profileEdit = $state(false);
  // Add-server dialog, optionally prefilled (from the public list)
  addServer = $state<{ host?: string; port?: number; label?: string } | null>(null);
  // A saved server being edited, from its context menu
  editServer = $state<SavedServer | null>(null);
  // Channel dialog: create a subchannel of `parent`, or edit channel `id`
  channelDialog = $state<{ mode: 'create'; parent: number } | { mode: 'edit'; id: number; tab?: 'general' | 'permissions' | 'groups' } | null>(null);
  // Roles, members and access keys of the current server; userId: the person to open on
  rolesDialog = $state<{ tab?: 'roles' | 'members' | 'keys'; userId?: number | null } | null>(null);
  // Session whose connection information is shown
  userInfo = $state<number | null>(null);
  // Description preview of a channel in the tree, opened from its menu at that point
  channelPreview = $state<{ id: number; x: number; y: number } | null>(null);
  // Profile card of a person, opened next to the area that was clicked
  // el: what was clicked, followed when the list scrolls; anchor: its box at the time (or a point)
  profile = $state<{ session: number; anchor: { left: number; top: number; right: number; bottom: number }; el?: Element; row?: Element } | null>(null);
  // Pokes not yet dismissed, oldest first
  pokes = $state<Poke[]>([]);
  // Set when a panel was opened on a layout where it is an overlay
  panelOpen = $state(false);
  // The channel info was what opened the panel, so closing it closes the panel too (else the members list shows)
  channelInfoOpenedPanel = $state(false);
}

export const ui = new Ui();
