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
  // Nothing blank can be submitted
  required?: boolean;
  text?: string;
  onsubmit: (value: string) => void;
  // Closed without confirming
  oncancel?: () => void;
}

// What came of files sent to the chat `key`
export interface SentFiles { key: string; sent: number; all: boolean }

// Files on their way into a chat, waiting for a confirmation (SendFilesDialog.svelte)
export interface SendFilesRequest {
  files: File[];
  // The chat ("ch:<id>", "dm:<session>" or "tree:<id>", a channel with its subchannels) and the saved server it is on
  key: string;
  server: string | undefined;
  // After the files: where they went and how many of them did
  onsent?: (files: SentFiles) => void;
  onproblem?: (text: string) => boolean;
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

// index: the toolbar item that was clicked. spacers, you: whether this toolbar draws them.
// all: whether the player can show each of its buttons now. windowed: asked for in the player's own window
export type ToolbarEdit = { x: number; y: number; index: number | null; windowed?: boolean }
  & ({ bar: 'main'; spacers: boolean; you: boolean } | { bar: 'player'; all: boolean });

// App-wide dialogs that can be opened from anywhere (menus, panels)
class Ui {
  // Whether chats open as tabs above the log, so the channel tree need not mark the open text channel
  chatTabs = $state(false);
  prompt = $state<PromptRequest | null>(null);
  // Write to a voice channel you are not in (it has no chat of its own), or to one with its subchannels
  channelMessage = $state<{ id: number; server: string } | null>(null);
  sendFiles = $state.raw<SendFilesRequest | null>(null);
  cert = $state<CertRequest | null>(null);
  settingsOpen = $state(false);
  wizard = $state<'setup' | 'add' | null>(null);
  // Quick audio popover from right-clicking mute (input) or deafen (output); tools: opened from the toolbar
  quickAudio = $state<{ kind: 'input' | 'output'; anchor: HTMLElement; x: number; top: number; bottom: number; tools?: ToolbarEdit } | null>(null);
  // The editor of a toolbar, from right-clicking it
  toolbarEdit = $state<ToolbarEdit | null>(null);
  // The full list of color schemes in Appearance; kept while the dialog steps aside for the theme creator
  schemesOpen = $state(false);
  settingsTab = $state<'voice' | 'video' | 'sharing' | 'sounds' | 'appearance' | 'accessibility' | 'files' | 'plugins' | 'identities' | 'shortcuts' | 'about'>('voice');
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
  // Whose saved channel passwords and access keys are listed
  tokens = $state<SavedServer | null>(null);
  // The saved server whose icon is being picked from the emoji, from its context menu
  serverEmoji = $state.raw<{ id: string; anchor: HTMLElement } | null>(null);
  // Channel dialog: create a subchannel of `parent`, or edit channel `id`
  channelDialog = $state<{ mode: 'create'; parent: number } | { mode: 'edit'; id: number; tab?: 'general' | 'permissions' | 'groups' | 'media' } | null>(null);
  // Queue, library and playlists of a channel's media player
  mediaDialog = $state<number | null>(null);
  // The place the media player keeps free for an add-on's player, and that player itself
  addonSlot = $state.raw<HTMLElement | null>(null);
  addonBox = $state.raw<HTMLElement | null>(null);
  // Roles, members and access keys of the current server; userId: the person to open on
  rolesDialog = $state<{ tab?: 'roles' | 'members' | 'keys'; userId?: number | null } | null>(null);
  // The ban list of the current server
  bans = $state(false);
  // Session whose connection information is shown
  userInfo = $state<number | null>(null);
  // Profile card of a person, opened next to the area that was clicked
  // el: what was clicked, followed when the list scrolls; anchor: its box at the time (or a point)
  profile = $state<{ session: number; anchor: { left: number; top: number; right: number; bottom: number }; el?: Element; row?: Element } | null>(null);
  // Pokes not yet dismissed, oldest first
  pokes = $state<Poke[]>([]);
  // Width of the app (not the window: the docked theme creator takes part of it); size rules follow it
  appWidth = $state(window.innerWidth);
  // The channel whose description popup is pinned open (by its marker, Space or the menu)
  pinnedChannel = $state<number | null>(null);
  // The channel whose link mark the pointer is on; it and the channels it reaches are lit in the tree
  linkFocus = $state<number | null>(null);
}

export const ui = new Ui();
