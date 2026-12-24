# Media player in channels

With a [mumble-media-application-gateway](https://github.com/lokoamigo/mumble-media-application-gateway) beside the Mumble server, a channel can have a media player: music, radio and video that everyone in the channel hears or sees at the same position. The media server is the source, not one of the people, so it plays until the last person has left the channel; then it pauses and keeps its place. There is no bot in the channel and the Mumble server stays unmodified. Without a media server mumh5 shows nothing of this.

## Use

- **Turn it on**: right-click a channel > Media player, or Edit channel > Media player. Needs Mumble's Write permission in the channel. There you also choose whether audio, video and addresses are allowed, the volumes, and which groups may listen, control, queue, add sources and change these settings.
- **Listen**: the player of your channel is above the chat, picture on top and controls under it; without a picture only the controls. Nothing plays before you click Listen or Watch. Your volume, mute, and showing the picture are only yours.
- **Control**: play, pause, stop, previous, next, position, shuffle, repeat and the volume for everyone show only to people who may use them. The media server checks each command again.
- **YouTube and YouTube Music**: add a link to a title or a playlist like any other address; see below.
- **Queue, library, playlists**: the list button. Add an address (a file, a radio station, an M3U or PLS playlist, HLS) or upload files.
- **Hide**: the eye hides the picture and leaves sound and controls; the X hides the whole player. The sound goes on either way, and a hidden picture is not sent to you. The line under your channel in the channel list, or the note in the chat's title bar, brings the player back.
- **Picture**: also in a window of its own (hiding the player closes it), full screen or picture in picture. Drag its lower edge for the height.

Other channels that play something show a line with its title. Voice is separate: media never goes through the voice engine or the microphone.

## Connection

1. After login mumh5 puts a random number into its plugin identity, a field that Murmur shows only to programs with access to its Ice interface. The media server answers with a message from the server, to you alone, with its address and a ticket for one use. The message is not shown.
2. mumh5 opens an HTTPS and WebSocket connection to that address for state and commands. The media server then sees your IP address, as the Mumble server does. Settings > Chat and files > Media player turns this off.
3. After a click on Listen, sound and picture come over WebRTC by the way chosen in Settings > Screen sharing: through [mumpeer](mumpeer-relay.md) when the media server offers it, otherwise directly, and with **Mumpeer only** never directly. In that mode mumh5 also leaves a media server alone that is on another host than the Mumble server; Server information says so. A change of that setting applies at once, also to a player that is running.

The relay link is the one of screen sharing (`RelayTransport`), with the media server as the high side of the pair and a token from it instead of from mumbot. Neither mumpeer, mumbot nor the browser gateway needed a change. The gateway's rules for relays apply: the relay on the Mumble server's host, its port in `MUMH5_MUMPEER_PORTS`.

## Code

`src/core/media-signal.ts` (ticket, routes, position; tested), `src/lib/media-server.svelte.ts` (`MediaSession`, one per server, at `session.media`), `ChannelPlayer.svelte` (picture and controls above the chat), `ChannelMedia.svelte` (the line in the channel list), `MediaDialog.svelte` (lists), `MediaSettings.svelte` (tab in the channel dialog). The protocol is described in the media server's `docs/protocol.md`.

## Test

Two built apps with a real Mumble server (Ice on) and a media server from a checkout; needs ffmpeg:

```bash
npm run build
MUMBLE_TEST_HOST=127.0.0.1:64739 MUMBLE_SUPERUSER_PASSWORD=testsuper MUMBLE_ICE=127.0.0.1:6502 MUMBLE_ICE_SECRET=... \
MEDIA_SERVER_DIR=../mumble-media-application-gateway npm run test:e2e:media
```

With `MUMPEER_API` and `MUMPEER_API_SECRET` as well, the media goes through mumpeer. `E2E_WEB=1` puts the second person into the browser build behind the gateway (after `npm run build:web`; `MUMPEER_TLS_PORT` names the relay's port, 7443 if unset).

## YouTube and YouTube Music

These titles sit in the same queue as files and stations, with the same buttons and rights, but they do not come from the media server. It keeps queue and position, and your mumh5 plays the title in YouTube's embedded player, in the place of the picture, or small in the corner while you look at another server or the start screen.

- **Google sees your IP address.** So mumh5 asks after each click on Listen before it loads anything from there. Settings > Chat and files > Media player can say yes for good, except with **Mumpeer only**, where it always asks.
- **Plugins**: the desktop app can run scripts you add inside YouTube's player, see [Player plugins](player-plugins.md). mumh5 ships none and does not change the player itself.
- **YouTube's own controls** are there too and work for you alone. Pause, jumps, speed or another video picked there last only a moment: mumh5 brings you back to where the channel is. To change it for everyone, use the controls under the picture. Full screen, quality and subtitles stay as you set them. In a live stream you come back to the live position.
- **Push to talk and shortcuts** do nothing after a click in YouTube's player until the pointer leaves it, and in its own full screen until you end that, since the keys go to YouTube there. A held push-to-talk key is released.
- **Ads** come from YouTube and are each person's own. mumh5 does not touch the player while it stands still without a click of yours, and brings you to where the channel is afterwards. So a pause from a media key can last up to 90 seconds. A title shorter than that shows its length only once someone's player reached its end, since it could be the length of an ad.
- **YouTube's player stays in sight** while it plays, as YouTube's terms want: its picture has no eye to hide it, and with the media player hidden it sits small in the corner. A player plugin can change that in the desktop app.
- **Not every title plays.** Some owners forbid embedding, and YouTube sometimes asks for a sign-in, mostly with a VPN. Both look the same to mumh5. The media server skips a title when most listeners cannot play it.
- **In step**: usually within 0.2 seconds of each other, up to about a second in the first moments after a start, a pause or a jump.
- Long playlists need an API key on the media server, otherwise it gets the first 15 titles. Mixes and your liked titles cannot be added.
- The sound goes to the system's default output, not to the device chosen in mumh5: a page cannot redirect what a frame from another site plays.

Whether a channel takes YouTube links is a box in its media player settings.
