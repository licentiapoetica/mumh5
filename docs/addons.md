# Player add-ons

A [media server](media-server.md) keeps the queue of a channel, and can send files and streams to everyone. Some media it cannot send, because only a player of its own can play them. A player add-on is such a player: the media server keeps queue, position and rights as for every other title, and the add-on in each person's mumh5 plays it at that position. mumh5 ships none; only [internet radio](media-server.md#internet-radio) is built in, and works by the same messages.

- **Desktop app**: import a `.mumh5-addon.js` file under **Settings → Plugins → Player add-ons**. Importing a newer file with the same ID replaces the add-on.
- **Browser**: the operator of the site offers add-ons, see [below](#offering-add-ons-in-the-browser). Settings shows which.

A link that an add-on takes goes into the queue like any other address: the add-on looks it up. People without the add-on see the title, the position and the name of the add-on they lack.

## What an add-on may do

An add-on is a program, so only use ones you trust. It runs in a page of its own with an address of its own. It cannot reach your chats, your identities or anything else of mumh5. The browser lets it load from, connect to and embed only the hosts it names in its manifest. That is no wall against an add-on that means harm: WebRTC connections are not covered. It cannot open windows, so links in its page that would open a new one do nothing. Settings shows the hosts, and before an add-on plays its first title after a click on Listen, mumh5 asks and names them again, because they see your IP address. With **Mumpeer only** it always asks.

What is inside a page that an add-on embeds is up to that page. Whoever writes or offers an add-on is responsible for keeping to the terms of the services it uses.

## Format

A UTF-8 JavaScript file of up to 512 KiB that starts with a manifest comment. [example.mumh5-addon.js](example.mumh5-addon.js) is a complete one.

```js
/* mumh5-addon
{
  "api": 1,
  "id": "example",
  "name": "Example",
  "version": "1.0.0",
  "description": "Plays links of example.com",
  "hosts": ["media.example.com"],
  "accepts": ["example.com"],
  "links": [{ "text": "Terms of use", "url": "https://example.com/terms" }],
  "visible": false,
  "address": "https://example.com/watch?v={key}"
}
*/
```

- `id`: a lowercase ASCII letter, then up to 39 lowercase letters, digits or hyphens. Titles in a queue name the add-on by it. `radio` is taken.
- `hosts`: exact host names the page may connect to over HTTPS and embed. Leave it out for none.
- `accepts`: sites whose links the add-on takes, with their subdomains.
- `links`: up to 5, shown beside the question before playing and in Settings, for example terms and a privacy policy.
- `visible`: `true` when the picture has to stay in sight while a title plays. mumh5 then offers no button to hide it, and with the media player hidden it sits small in the corner.
- `address`: optional, the web address of a title, for the copy buttons in the media player and its lists. `{key}`, after the host, stands for the title's key, percent-encoded. It has to be an HTTPS link that the add-on takes itself (`accepts`), so a copied address can be added again.

The script runs once in an empty page. `import` and `export` do not work, and a file that does not compile is refused.

## Messages

The page and mumh5 talk with `postMessage`; mumh5 is `parent`. Positions and lengths are in seconds.

| From mumh5 | |
| --- | --- |
| `{type: 'hello', api}` | repeated until the add-on answers `{type: 'ready'}` |
| `{type: 'load', item, key, position, duration, live, playing}` | the title to show now. `item` is its ID in this queue, `key` what the add-on found it by, `duration` may be `null` |
| `{type: 'play'}`, `{type: 'pause'}`, `{type: 'seek', position}` | |
| `{type: 'volume', value}` | 0 to 1, this person's own volume |
| `{type: 'find', n, url}` | a link to look up |

| To mumh5 | |
| --- | --- |
| `{type: 'state', item, state, time, duration?, live?, busy?}` | at least once a second and at every change. `state` is `loading`, `playing`, `paused` or `ended` |
| `{type: 'failed', item}` | the title does not play here |
| `{type: 'found', n, titles, error?}` | up to 200 of `{key, title, artist?, kind?, duration?, live?}`. `kind` is `video` unless it is `audio`, `key` up to 200 printable ASCII characters without spaces. Without titles, `error` is `unsupported`, `unreachable` or `not-playable` |

mumh5 compares `time` with the position of the channel and sends `seek`, `play` or `pause` until they agree, so an add-on does not have to follow the channel itself. `busy: true` asks it to wait with jumps and repeated `play`, for example while the player shows something else than the title. Only name a `duration` you are sure of: the media server ends the title for everyone by it. For `live` titles the add-on keeps to the live position itself.

A look-up runs in a second, hidden copy of the page and may take up to 45 seconds. It must not play anything.

## Offering add-ons in the browser

Put the files in a folder and give the [web gateway](self-hosting.md) that folder and a second host name for their pages:

```bash
MUMH5_ADDONS=/srv/mumh5/addons
MUMH5_ADDONS_URL=https://addons.voice.example.com
```

Both names lead to the same gateway; the reverse proxy needs a certificate for the second one and passes `Host` on unchanged. Under that name the gateway serves the add-ons and nothing else. The name of its own is what keeps them away from people's chats and identities, so there is no way to offer add-ons without it. The folder is read at the start.

The code is `src/core/addon.ts` (format and messages), `src/core/addon-sync.ts` (keeping to the position), `src/ui/AddonPlayer.svelte`, `electron/addons.ts` and `crates/web/src/addons.rs`.
