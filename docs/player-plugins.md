# Player plugins

Scripts that run inside YouTube's player in a channel's [media player](media-server.md), in the desktop app. mumh5 ships none. Import a `.mumh5-player.js` file under **Settings → Chat and files → Media player → Player plugins**. It works from the next time you click Listen. Importing a newer file with the same ID replaces the plugin.

A plugin is a program. It runs only in the frame of the channel's player, not in YouTube videos opened from the chat and never in mumh5's own page, so it cannot reach your chats or identities. It can do whatever YouTube's page can, so only add plugins you trust. If a title does not start, turn **Use player plugins** off and listen again.

The browser version has no player plugins, since a page cannot put a script into another site's frame.

## Format

A UTF-8 JavaScript file of up to 256 KiB that starts with a manifest comment:

```js
/* mumh5-player-plugin
{
  "api": 1,
  "id": "example",
  "name": "Example",
  "version": "1.0.0",
  "description": "Says hello in the player's console"
}
*/
console.log('hello from', location.hostname);
```

`id` starts with a lowercase ASCII letter and has up to 40 lowercase letters, digits or hyphens. `description` is optional. With `"unseen": true` (optional), YouTube's player can be hidden with the picture or the whole media player, and plays on. mumh5 by itself keeps it in sight. YouTube's terms want its player visible, so that is the decision of whoever installs such a plugin.

The script runs as the body of a function, before the page's own scripts, each time the frame loads a document. The next title in the queue usually plays in the same document. `import` and `export` do not work. A file that does not compile is refused.

The code is `src/core/player-plugin.ts` (format) and `electron/player-plugins.ts` (files, and running them through Electron's debugger interface, which is attached only while a YouTube title is open and a plugin is installed).
