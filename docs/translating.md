# Translating mumh5

Texts are looked up by key. `frontend/src/locales/en.ts` is the source of truth and the fallback for every language.

- In a component or `frontend/src/lib/` file: `import { t, tn } from '../lib/i18n.svelte.ts'` and write `t('composer.sendFile')`,
  `t('home.editServer', { name })`, `tn('home.retrying', seconds)`. Keys are checked by `bun run check` (in `frontend/`).
  Use the literal key, not a variable or a template, so the test can see it.
- Keys are `area.thing` in camelCase (`userBar.mute`, `settings.tab.voice`). Name the place the text is used, not
  the words, so a reworded text keeps its key. Two uses that need different words get two keys, even when the
  English is the same.
- Add the English text to `en.ts` first, then translations to the other catalogs. A text without a translation
  shows in English. Do not reuse a key for a different meaning; add a new one.
- Counts: write `'a.b'` (every count but the special ones) and `'a.b#one'` in the catalog, with `{n}` in the text.
  Other languages can add `#few`, `#many`, `#zero`, `#two` (Intl.PluralRules categories).
- `{placeholders}` must match English in plain entries. `bun run test` checks this, rejects unknown or unused keys and
  prints each language's coverage.
- `frontend/src/core/` stays free of the settings store: return data or codes there and translate in the caller. Where
  core builds a sentence, it takes the words as an argument with English as the default (`describeDenial`,
  `describeLink`).
- A text with markup inside it keeps one key: put a placeholder where the element goes and split on it
  (`t('cert.changedText', { server: '\0' }).split('\0')`).
- Data with names (sound events, color schemes, permissions, corner groups, creator colors) has a lookup file in
  `frontend/src/lib/*-labels.ts` with one literal key per entry. A new built-in color scheme needs its two entries in
  `frontend/src/lib/theme-labels.ts`; the test checks this.
- Text that crosses to another client or is compared in code stays English and is translated where it is shown:
  `frontend/src/lib/error-text.ts` (connection, proxy, identity and update errors), `frontend/src/lib/status-text.ts`
  (file transfers and mumpeer) and `frontend/src/lib/share-reasons.ts`. A new message of that kind needs an entry there.
- The native shells have no catalog: the page sends them their words (tray menu, backup dialog, Android notification
  buttons). The Tauri tray, the backup dialog and the Android notification do not use them yet and stay English.
- Add a language: create `frontend/src/locales/<code>.ts` like `de.ts`, add it to `LANGUAGES` in
  `frontend/src/core/i18n.ts`, to `catalogs` in `frontend/src/lib/i18n.svelte.ts` and to
  `frontend/tests/i18n-catalogs.test.ts`.

## What stays English

- Text from elsewhere: messages a Mumble server or the operating system writes, certificate fields, country
  names in the public server list, emoji names (and so emoji search) and code language names.
- The connection log and the copied stream statistics, which go into bug reports.
- Text other people's clients receive: poke messages, file announcements.
- Chat lines such as "joined the channel" keep the language they were written in.
- Names saved once as data, such as the default name of an identity created by the desktop app.
- The web app manifest's description, the Android app's notification channel name, and rarely seen internal errors
  (audio codec, storage).
- Dates and numbers follow the system's format.
