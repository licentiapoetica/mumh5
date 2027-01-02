# Changelog

All notable changes to mumh5. Versions follow the `version` in `package.json`.

## Unreleased

### Added

- Media player in channels, with a mumble-media-application-gateway beside the Mumble server: internet radio for everyone in a channel, and music and video at the same position when the media server takes files, without a bot. Stations play on each person's own device, which asks first since the station sees their IP address. Turned on per channel in its settings, with queue, library, playlists, uploads and rights by Mumble groups; nothing plays before you click Listen. Picture and controls are together above the chat; the picture or the whole player can be hidden while the sound goes on. The sound comes through mumpeer or directly, as set for screen sharing. Without a media server nothing of it shows; Settings > Chat and files turns it off. See docs/media-server.md.
- Player add-ons for that media player: programs that play titles the media server cannot send, in one queue with files and radio and in step with the others. Each runs in a page of its own without access to chats and identities, loads only from the hosts it names, and asks first; "Always" counts for that add-on or station only. The desktop app imports them under Settings > Chat and files; in the browser the operator offers them (`MUMH5_ADDONS`, `MUMH5_ADDONS_URL`). None are included. See docs/addons.md.
- Keyboard shortcuts: mute, deafen, disconnect, jump to the message box, open Settings, move to the previous or next chat tab (Ctrl+Alt+PageUp and PageDown, or Ctrl+Tab and Ctrl+Shift+Tab in the desktop app) and a list of the shortcuts (F1). All can be changed or removed in Settings > Shortcuts. They work only while the window is in front.
- Updating from inside the app (AppImage, Windows installer, and a `.tar.gz` installed for you only with its `install.sh`): the update bar and Settings > About have Download and restart, which fetches the build from the snapshot release, checks its hash and installs it on restart. Other formats keep the Download link. Snapshot builds now have versions like `0.2.0-snapshot.57`.
- Browser version: `MUMH5_DEFAULT_SERVER` (also in `docker-compose.yml`) puts one server into the saved servers of every visitor on their first visit. Removing it sticks; the first connect asks for a name.
- Browser version: the page asks the gateway for its settings on every connect, so turning mumpeer on or off reaches pages that are already open with their next connect, without a reload.
- Browser version: `MUMH5_TURN=mumpeer` lets browser users share screens and files through the server's mumpeer relay without the gateway offering a relay to everyone. It needs only port 3478 (UDP and TCP) open. See docs/mumpeer-relay.md.
- Emoji reactions on messages, in channels, text channels and direct messages: the button that appears on a message (or a tap on phones, or Add reaction in its right-click menu) opens the emoji picker, and a click on a reaction adds or takes back yours. They reach other mumh5 users as plugin data, so the Mumble desktop client does not show them, and they are not kept after leaving, in text channels either.
- A button in the chat that jumps to the newest message, shown while you are scrolled up.
- The channel list shows who listens to a channel from another one, with an ear and a paler name under the channel. They do not count as people in it.
- Roles and members shows when a registered person was last seen and in which channel, or that they are online. Unknown values say so, and a deleted channel is not named.
- Roles and members can rename a registration, online or not. The name shown afterwards is the server's, so a taken or invalid name is reported instead of looking successful.
- Roles and members opens for people who may register others but have no Write on the root channel: they see the members only, and can register, rename and remove people.
- Roles and members can show only people not seen for 30 days to 2 years, and remove several registrations at once after one question that lists the names. The list is read again first, so nobody who came back meanwhile is removed as inactive, and afterwards, to name whoever the server did not remove.
- When a server refuses the login over a password, mumh5 asks for the password and connects again. It is saved in the server entry only once the server has accepted it. Cancel leaves the notice, and nothing is tried again by itself.
- Passwords and keys, in a server's right-click menu: the channel passwords and access keys saved for that server, hidden until you show one, and each can be removed. Removing one applies at once, also while connected.
- Send message to channel can include the subchannels, which from the root reaches everyone on the server. Such messages, also from other clients, are marked with where they went.
- Ban list, in a channel's right-click menu and the menu of the current server: the server's bans with address and mask, certificate hash, reason, start and duration. You can add, edit and remove them if you may ban on the root channel. Each change is applied to a list read right before it, and nothing is written if that fails.
- Profile cards: a click on someone (in the channel list, the member list, the chat or a voice tile) opens their card next to them, like in Discord: picture, name, channel, description and Send message. On phones it is a sheet at the bottom. Your own card has Edit description, Change name and your picture.
- Profile pictures, as Mumble textures, so they go through the server like everything else and the desktop Mumble client has them too. Your picture is cut square, made small enough for the server's image limit, kept on this computer and sent to every server you connect to, since servers keep pictures only for registered users.
- A start screen while not connected: your saved servers with how many people are on them and their ping, a notice when you were kicked or the connection was lost, and your mute and deafen buttons. The counts come from a ping at start and once a minute; in the browser version the proxy pings the servers it allows.
- The interface font is Inter, shipped with the app (nothing is fetched from outside).

### Changed

- Registering yourself or someone else asks first and names the account, since registering fixes its account name.
- Browser version: the Node proxy is replaced by the Rust gateway from the Rust branch (`crates/web`), with the same settings, port and Docker setup. Like the proxy it sends the DeepFilterNet engine brotli-compressed (it takes any `.br` or `.gz` copy beside a file, but the build writes only that one), and `MUMH5_THREADS` sets how many threads serve connections (default 1). Building the browser version from source now needs Rust; `npm run proxy` and `dist-proxy/` are gone.
- New look throughout, still with square corners: one type scale, fields and buttons of one height with a visible focus ring, calmer spacing in the chat, the message box set in from the edges, softer shadows on menus and dialogs, sentence-case labels.
- New app icon: a lowercase m that is also a speech bubble, white on near black; the tray icon uses the same black while idle.
- Stacked is the default layout for new installations; saved settings keep their layout.
- Settings lists its sections on the left and keeps one size between them.
- Message times: just the time for today, "Yesterday" and the date before that; the full date stays on hover.
- The buttons under your name fit one row at the default sidebar width.
- A single click on a channel only selects it (a double click joins). The description opens from the marker next to the channel or from its menu, next to the channel instead of in the side panel.
- A stream opened in a separate window leaves only its bar in the main window, and the chat gets the room.
- Resized panels return to their size when a window that was made smaller grows again.

### Fixed

- "Voice not working" no longer shows between sentences when a headset, its driver or the system gives exact silence while nobody talks (a noise gate, a mute button). Voice settings say so instead. A microphone that really got lost is opened again by itself, and one that gives no audio at all is still an error.
- Desktop: only the app's own page can use the app's native functions and open its windows. Player add-ons can no longer open windows, so links inside an add-on's page that open a new one do nothing.
- Strong noise suppression (DeepFilterNet) no longer takes a quiet microphone's voice for noise. With automatic gain off, or before it had settled, words went missing.
- Desktop: identities are saved so that a crash cannot leave a half-written file, and a damaged file is kept beside the new one instead of being written over. When they cannot be read, the start screen says so and offers to try again.
- Browser version: identities sent to the gateway are limited in size and in the time they may take, so one visitor cannot hold up the others.
- The desktop app no longer downloads spellchecker dictionaries from Google (redirector.gvt1.com); the spellchecker is off.
- Dependencies with security advisories updated: DOMPurify 3.4.17 (it cleans the HTML of messages and descriptions), and for development and building Vite 8.3.5, markdown-it 14.3.3 and http-cache-semantics 4.3.0. node-forge has an advisory without a fixed version; it is about RSA signature verification, which mumh5 does not use (it only creates and reads certificates and .p12 files).
- The stacked layout keeps the message box and the picture of a stream visible however small the window or the chat is made, and the channel list can no longer be dragged over them.
- Connecting while muted, or voice coming back to a server, no longer plays the mute or undeafen sound; unmuting plays the unmute sound instead of undeafen.
- Settings tabs no longer run off the edge, and the identity setup no longer ends in an empty bar.
- Times of an hour or more read as hours in the player for audio and video in the chat and on YouTube cards (1:15:00 instead of 75:00).
- Mumpeer stays usable when someone else on the server announces a relay too: the relay bot you already trust is used, whoever else announces. Before, a second one turned mumpeer off for everyone.

## 0.2.0 - 2026-10-17

### Added

- Linux: `install.sh` and `uninstall.sh` in the `.tar.gz`. They install for one user (`~/.local`) or for everyone (`/opt`, with sudo), with a `mumh5` command and a menu entry; running the installer again updates. Uninstalling keeps settings and identities unless `--purge` is given.
- File sharing through the Mumble server itself, with no file host: any file up to 2 GB, announced in the chat with a preview picture (all that regular Mumble clients see) and sent in pieces to the mumh5 users who fetch it. Small files are fetched by themselves (up to 20 MB, Settings, Chat and files). About 12 MB a minute per sender on a server with default limits; anyone who has the file can send it, and a download shares the pieces out between up to four of them. Files sent and received are kept on the computer, up to 2 GB.
- 95 more color schemes, 100 in all: six made by hand (Forest, Ember, Ocean, Plum, Paper, High contrast) and 89 generated from a hue and an accent (`npm run themes`), 64 dark and 25 light. The picker can be narrowed by name and by dark or light.
- Voice setting "Give the microphone back while muted", on by default on phones and tablets: a Bluetooth headset then stays out of its telephone mode while you are muted, so what you hear keeps its full quality.
- Text channels (mumh5 only): a channel marked as a text channel in its dialog is read and written without joining it, from any voice channel. Messages travel between mumh5 clients; other Mumble clients see an ordinary channel and none of the messages. The server keeps nothing: each client keeps the last 200 messages per channel and hands the last 50 to people who connect later. Everyone on the server who uses mumh5 can read them.
- Channels can be dragged in front of or behind another channel, not only into one. A line shows where the channel will land, the dragged channel is dimmed, the people under a channel count as part of its drop target, and resting on a closed channel opens it.
- Voice in browsers without an audio codec of their own (Firefox on Android): a built-in Opus codec takes over there.
- Cameras of people in your channel show by themselves, like in a video call; each one can be hidden from its right-click menu, and all of them switched off with one button.
- Camera sharing, as a second source in the screen sharing dialog, and camera rounds: several people's cameras at once in the voice tiles.
- A relay for streams in the web proxy, used automatically by the browser version and, with its address entered in Settings, by the desktop app, for networks and browsers that allow no direct connection.
- Screen sharing between mumh5 users in a channel: a dialog to choose the screen or window (with preview), the sound and the quality; sound from one program or the whole system on Linux through PipeWire. Viewers watch in the voice tiles, enlarge a stream like in a meeting and set its volume. Streams go directly between clients; a STUN server can be set in Settings, Voice.
- Browser version: `npm run build:web` builds the web app and a small self-hosted proxy that bridges browsers to Mumble servers on an allowlist. Identities are kept in the browser, voice goes through the TCP tunnel. See "Browser version" in the README.
- Link previews in chat: title, description and image for web links (up to two per message), fetched by this computer when turned on in Settings, Chat and files (off by default).
- Voice tiles on small windows: when the window is too narrow for the member list, the people in your voice channel appear as tiles above the chat, light up while they talk, and keep mute and deafen at hand. The tiles can be collapsed.
- Per-person volume slider (0 to 300%) directly in the user context menu. Double-click resets it to 100%.

### Changed

- Profile panel: the current channel sits on its own line under the name, and the badge row wraps on narrow panels.
- Profile panel: guests no longer get a "Guest" badge; registered users keep the "Registered" badge.
- Profile panel: volume, "mute for me" and nickname moved to the user context menu, which has them for every place a user appears.
- User context menu: "Information" moved to the end of the menu.
- User information dialog updates every second, so online and idle times tick live.
- Channel tree: channels no longer show an icon in front of the name; only channels you cannot enter show a lock.
- Channel details header without the channel icon.

### Removed

- Uploads to a f0ckm instance, its settings (upload host, key, expiry) and link previews fetched through it. Files now go through the Mumble server.

### Fixed

- A description preview could open after dropping a channel and stay on screen.
- Messages sent in quick, irregular bursts could still be dropped by the server's rate limit. The client now mirrors Murmur's bucket exactly (it only leaks whole seconds and restarts its timer on every message) and queues instead of losing messages.

## 0.1.0

- Initial version.
