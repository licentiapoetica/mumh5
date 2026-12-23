# Media player in channels

With a [mumble-media-server](https://github.com/lokoamigo/mumble-media) beside the Mumble server, a channel can have a media player: music, radio and video that everyone in the channel hears or sees at the same position. The media server is the source, not one of the people, so it goes on when whoever started it leaves. There is no bot in the channel and the Mumble server stays unmodified. Without a media server mumh5 shows nothing of this.

## Use

- **Turn it on**: right-click a channel > Media player, or Edit channel > Media player. Needs Mumble's Write permission in the channel. There you also choose whether audio, video and addresses are allowed, the volumes, and which groups may listen, control, queue, add sources and change these settings.
- **Listen**: the player is under the channel's row. Nothing plays before you click Listen or Watch. Your volume, mute, and showing the picture are only yours.
- **Control**: play, pause, stop, previous, next, position, shuffle, repeat and the volume for everyone show only to people who may use them. The media server checks each command again.
- **Queue, library, playlists**: the list button. Add an address (a file, a radio station, an M3U or PLS playlist, HLS) or upload files.
- **Picture**: above the chat, in a window of its own, full screen or picture in picture.

Other channels that play something show a line with its title. Voice is separate: media never goes through the voice engine or the microphone.

## Connection

1. After login mumh5 puts a random number into its plugin identity, a field that Murmur shows only to programs with access to its Ice interface. The media server answers with a message from the server, to you alone, with its address and a ticket for one use. The message is not shown.
2. mumh5 opens an HTTPS and WebSocket connection to that address for state and commands. The media server then sees your IP address, as the Mumble server does. Settings > Chat and files > Media player turns this off.
3. After a click on Listen, sound and picture come over WebRTC by the way chosen in Settings > Screen sharing: through [mumpeer](mumpeer-relay.md) when the media server offers it, otherwise directly, and with **Mumpeer only** never directly. In that mode mumh5 also leaves a media server alone that is on another host than the Mumble server; Server information says so.

The relay link is the one of screen sharing (`RelayTransport`), with the media server as the high side of the pair and a token from it instead of from mumbot. Neither mumpeer, mumbot nor the browser gateway needed a change. The gateway's rules for relays apply: the relay on the Mumble server's host, its port in `MUMH5_MUMPEER_PORTS`.

## Code

`src/core/media-signal.ts` (ticket, routes, position; tested), `src/lib/media-server.svelte.ts` (`MediaSession`, one per server, at `session.media`), `ChannelMedia.svelte` (in the channel list), `MediaStage.svelte` (picture), `MediaDialog.svelte` (lists), `MediaSettings.svelte` (tab in the channel dialog). The protocol is described in the media server's `docs/protocol.md`.

## Test

Two built apps with a real Mumble server (Ice on) and a media server from a checkout; needs ffmpeg:

```bash
npm run build
MUMBLE_TEST_HOST=127.0.0.1:64739 MUMBLE_SUPERUSER_PASSWORD=testsuper MUMBLE_ICE=127.0.0.1:6502 MUMBLE_ICE_SECRET=... \
MEDIA_SERVER_DIR=../mumble-media npm run test:e2e:media
```

With `MUMPEER_API` and `MUMPEER_API_SECRET` as well, the media goes through mumpeer. `E2E_WEB=1` puts the second person into the browser build behind the gateway (after `npm run build:web`; `MUMPEER_TLS_PORT` names the relay's port, 7443 if unset).
