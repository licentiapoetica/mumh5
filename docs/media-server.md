# Media player in channels

With a [mumble-media-application-gateway](https://github.com/lokoamigo/mumble-media-application-gateway) beside the Mumble server, a channel can have a media player: internet radio, titles for [add-ons](addons.md) and, when the media server takes files, music and video, controlled together by everyone in the channel. The media server keeps queue, position and rights. It sends files itself; stations and titles for add-ons play on each person's own device. It is not one of the people in the channel, so the player goes on until the last person has left the channel; then it pauses and keeps its place. There is no bot in the channel and the Mumble server stays unmodified. Without a media server mumh5 shows nothing of this.

## Use

- **Turn it on**: right-click a channel > Media player, or Edit channel > Media player. Needs Mumble's Write permission in the channel. There you also choose whether audio, video and addresses are allowed, the volumes, and which groups may listen, control, queue, add sources and change these settings.
- **Listen**: the player of your channel is above the chat, picture on top and controls under it; without a picture only the controls. Nothing plays before you click Listen or Watch. Your volume, mute, and showing the picture are only yours.
- **Control**: play, pause, stop, previous, next, position, shuffle, repeat and the volume for everyone show only to people who may use them. The media server checks each command again.
- **Buttons**: right-click the row of buttons to reorder or hide them and to add spacers, like the toolbar with mute and deafen. Only for you, on this device.
- **Queue, library, playlists**: the list button. The plus button beside it adds an address to the queue right in the player. Add the address of a radio station or a list of stations. When the media server takes files (`MEDIA_FILES=on` there, off by default), also files, videos, HLS and uploads. Drag the handle beside a title to sort the queue or a playlist, or press the up and down arrow keys on it. The copy button, also in the player for the current title, copies a title's address. Uploads have none, addresses of files and stations show only to people who may add sources, and a title for an add-on has one when your copy of the add-on names it.
- **Play a title**: click it in the queue, the library or among the pinned ones. It plays at once, for everyone in the channel. Without the right to control playback a title is plain text. A playlist has a play button, since a click on its name opens it.
- **Order of the queue**: it plays from the bottom up, and a title added to the queue appears on top. What has played is dimmed, except with shuffle. **Play now** puts a title right after the current one, and the rest of the queue follows it. Playlists are listed in the order they play.
- **Pinned**: the star in the library pins a title above the queue, for everyone in the channel. Playing it puts a copy into the queue; the pin stays when the queue is emptied. Pinning needs the right to add sources.
- **Who added it**: beside the artist, for what plays now, and in the lists. A click on the name opens the person's profile while they are online (not in the separate window). The media server only keeps the account name, so items added before a rename show the old one.
- **Hide**: the eye hides the picture and leaves sound and controls; the X hides the whole player. The sound goes on either way, and a hidden picture is not sent to you. The line under your channel in the channel list, or the note in the chat's title bar, brings the player back.
- **Separate window**: the window button moves the whole player, picture, controls and lists, into a window of its own. It stays there while you look at another server and follows you between channels that have a player. Closing it, or **Bring back** above the chat, puts the player back; hiding the player closes it. An add-on's player starts anew when it changes windows and gets back in step; in a browser it waits there for a click on **Play here**, since browsers refuse its sound before.
- **Picture**: also full screen or picture in picture. Drag its lower edge for the height.

Other channels that play something show a line with its title. Voice is separate: media never goes through the voice engine or the microphone.

## Connection

1. After login mumh5 puts a random number into its plugin identity, a field that Murmur shows only to programs with access to its Ice interface. The media server answers with a message from the server, to you alone, with its address and a ticket for one use. The message is not shown.
2. mumh5 opens an HTTPS and WebSocket connection to that address for state and commands. The media server then sees your IP address, as the Mumble server does. Settings > Chat and files > Media player turns this off.
3. After a click on Listen, sound and picture of files come over WebRTC by the way chosen in Settings > Screen sharing: through [mumpeer](mumpeer-relay.md) when the media server offers it, otherwise directly, and with **Mumpeer only** never directly. In that mode mumh5 also leaves a media server alone that is on another host than the Mumble server; Server information says so. A change of that setting applies at once, also to a player that is running.

The relay link is the one of screen sharing (`RelayTransport`), with the media server as the high side of the pair and a token from it instead of from mumbot. Neither mumpeer nor mumbot needed a change. The gateway's rules for relays apply: the relay on the Mumble server's host, its port in `MUMH5_MUMPEER_PORTS`.

## Code

`src/core/media-signal.ts` (ticket, routes, position; tested), `src/lib/media-server.svelte.ts` (`MediaSession`, one per server, at `session.media`), `ChannelPlayer.svelte` (picture and controls above the chat), `src/lib/player-window.svelte.ts` with `PlayerWindow.svelte` (the separate window), `ChannelMedia.svelte` (the line in the channel list), `MediaDialog.svelte` (lists), `MediaSettings.svelte` (tab in the channel dialog), `src/lib/radio.ts` (stations). For add-ons see [addons.md](addons.md). The protocol is described in the media server's `docs/protocol.md`.

## Test

Two built apps with a real Mumble server (Ice on) and a media server from a checkout; needs ffmpeg:

```bash
npm run build
MUMBLE_TEST_HOST=127.0.0.1:64739 MUMBLE_SUPERUSER_PASSWORD=testsuper MUMBLE_ICE=127.0.0.1:6502 MUMBLE_ICE_SECRET=... \
MEDIA_SERVER_DIR=../mumble-media-application-gateway npm run test:e2e:media
```

The test turns files on and off itself. With `MUMPEER_API` and `MUMPEER_API_SECRET` as well, the media goes through mumpeer. `E2E_WEB=1` puts the second person into the browser build behind the gateway (after `npm run build:web`; `MUMPEER_TLS_PORT` names the relay's port, 7443 if unset). `ADDON` and `ADDON_LINK` add a title of a real add-on.

## Internet radio

Your own device plays the stations, not the media server. It is built in and works like a [player add-on](#titles-for-add-ons), but needs none installed.

- **The station sees your IP address**, so mumh5 asks after each click on Listen and names the station. **Always** counts for that station only. A station may pass you on to another host.
- **Start, stop and a change of station** happen for everyone at once. The sound itself can be some seconds apart, since stations send no common time.
- **In the browser** only stations with HTTPS play, and in Firefox none that use HLS. The desktop app plays both; HLS needs a station that allows other sites (CORS).
- When the connection breaks, mumh5 tries again. Your volume and output device apply.

## Titles for add-ons

A [player add-on](addons.md) plays titles that the media server cannot send. They sit in the same queue as files and stations, with the same buttons and rights: the media server keeps queue and position, and the add-on in your mumh5 plays the title, in the place of the picture, or small in the corner while you look at another server or the start screen. mumh5 ships no add-ons.

- **Without the add-on** you see the title, its position and which add-on you lack. The queue goes on for everyone. A title whose length nobody knows is skipped after a minute when nobody plays it.
- **mumh5 asks** after each click on Listen before an add-on plays, and names the hosts it connects to, since they see your IP address. **Always** counts for this add-on with these hosts; Settings > Plugins lists what you chose it for, and can allow every station and add-on. With **Mumpeer only** mumh5 asks every time.
- **In step**: usually within 0.2 seconds of each other, up to about a second in the first moments after a start, a pause or a jump. A player's own controls work for you alone, and mumh5 brings you back to where the channel is.
- **Push to talk and shortcuts** do nothing after a click in an add-on's picture until the pointer leaves it. A held push-to-talk key is released.
- The sound goes to the system's default output, not to the device chosen in mumh5: a page cannot redirect what another site's page plays.
- The media server skips a title when most listeners cannot play it.

Whether a channel takes such titles is a box in its media player settings.
