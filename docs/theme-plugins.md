# Theme plugins

Open **Settings → Plugins → Theme plugins** to import a `.mumh5-theme.css` file. Its variants appear in the color scheme picker under **Appearance**. The download button saves the original plugin file. Importing a file with the same plugin ID replaces that plugin. Keep variant IDs stable across edits so selections and color overrides carry over.

A plugin can also replace the system window frame in the desktop app: the main window and newly opened app windows then get a draggable title bar with window controls. Switching themes keeps the current app session open.

## File format

Start the UTF-8 CSS file with a manifest comment. A plugin has a name, an ID and at least one variant. Each variant has a name, a description in `note` and a `light` flag for the picker. Optional `labels` entries provide a localized `name` and `note` by language code.

```css
/* mumh5-theme-plugin
{
  "version": 1,
  "id": "studio",
  "name": "Studio",
  "desktopFrame": "custom",
  "variants": [
    { "id": "night", "name": "Studio night", "note": "Night palette", "light": false }
  ]
}
*/

:scope[data-theme="plugin:studio:night"],
:scope[data-theme-preview="plugin:studio:night"] {
  --bg-1: #171d28;
  --bg-2: #1b2230;
  --text: #e8eff9;
  --accent: #9abfff;
  --accent-text: #111827;
  color-scheme: dark;
}

:scope[data-theme="plugin:studio:night"] .app-frame {
  border: 2px solid var(--accent);
}

:scope[data-theme="plugin:studio:night"] .window-caption {
  background: var(--rail);
}
```

IDs start with a lowercase ASCII letter and use up to 40 lowercase letters, digits or hyphens. The app combines the IDs as `plugin:<plugin-id>:<variant-id>`. Use `:scope` to match the element the plugin applies to. Its `data-theme` attribute identifies the active app variant, and `data-theme-preview` identifies the picker and color probe variant. See [themes.css](../src/themes.css) for the shared palette variables and the selectors the built-in schemes use for the app and the preview.

Set `"desktopFrame": "custom"` to use frameless Electron windows for every variant in the plugin. Add `"transparentBackground": true` to let the desktop show through where the plugin leaves the window clear, such as outside rounded corners. The app supplies dragging and the native minimize, maximize, restore and close actions. The plugin can style `.window-caption` and its `.window-minimize`, `.window-maximize` and `.window-close` buttons. The `.app-frame` element exposes the active mode in `data-window-frame` as `system`, `custom` or `transparent`. `data-window-state` is `normal`, `snapped`, `maximized` or `fullscreen`. On X11 and KDE Plasma 6 Wayland, a window is `snapped` when it shares an edge with another visible window. KWin tiles also use this state. For app popups it also has the `.popup-frame` class and contains `.popup-content`. Omitting `desktopFrame` uses the system frame. Browsers ignore these manifest fields. The frame is fixed when a window opens, so switching between a framed and a frameless theme opens the main window again with the same size and state; open app windows such as Settings move into a new frame the same way, and a minimized window changes when it comes back. On Wayland the compositor chooses where that new window goes. The main window remembers the last frame, so the next start opens it frameless at once. Previews in the theme creator do not change the frame; saving does. People can override the frame under **Settings → Appearance → Layout → Window frame** (From theme, System, App, See-through), which also gives built-in and custom schemes a frame, and round a floating see-through window under **Rounded corners → Window**. A value there overrides the plugin's `border-radius` on `.app-frame` and clips overlays to the same corners. A value of 0 uses the plugin's radius, and then nothing clips the overlays: dialogs, the docked theme creator and the image viewer are siblings of `.app-frame` and reach the window's real corners, so a plugin that rounds a transparent window clips `#app` itself (for example with `clip-path`). Dialogs of the main window start below the caption: the app sets `--caption-h` on the root to the caption's bottom edge while the caption is in the top half of the window, and to 0 when the plugin moves it to the bottom or a side. A transparent window ends at the window's edge: an outer shadow on `.app-frame` would only show in its clear corners. Transparent windows are tested on Linux only; on Windows and macOS Electron emulates maximizing them, so the app also counts a window that fills the work area as maximized.

Version 1 accepts up to 12 variants and 128 KiB per file. It supports scoped style rules, `@media`, `@supports`, and plugin-owned `@keyframes` and `@property` definitions. Start keyframe names with the plugin ID and an underscore, such as `studio_pulse`. Start registered properties with `--` and the same prefix, such as `--studio_angle`. The loader accepts local CSS functions such as gradients, color mixing, transforms and filters. It rejects resource-loading rules and functions. Use `prefers-reduced-motion` around animation rules.
