<script lang="ts">
  import { SHORTCUT_IDS, DEFAULT_SHORTCUTS, bindingFrom, conflicts, format, usable, type ShortcutId } from '../core/shortcuts.ts';
  import { aliasesFor, shortcutLabel, shortcutMap, shortcuts } from '../lib/shortcuts.svelte.ts';
  import { store } from '../lib/settings.svelte.ts';
  import { voice } from '../lib/audio/voice.svelte.ts';
  import { desktop } from '../lib/native.ts';
  import { t } from '../lib/i18n.svelte.ts';
  import { ui } from '../lib/ui.svelte.ts';

  let capturing = $state<ShortcutId | null>(null);
  let refused = $state('');

  const map = $derived(shortcutMap());
  const clashes = $derived(conflicts(map).flat());

  function set(id: ShortcutId, binding: string) {
    // Saved only when different from the default, so a changed default reaches everyone else
    if (binding === DEFAULT_SHORTCUTS[id]) delete store.settings.shortcuts[id];
    else store.settings.shortcuts[id] = binding;
    store.saveSettings();
  }

  function stop() { capturing = null; shortcuts.capturing = false; }

  function capture(e: KeyboardEvent) {
    if (!capturing) return;
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) return stop();
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return stop();
    if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { set(capturing, ''); return stop(); }
    const binding = bindingFrom(e);
    if (!binding) return;  // a modifier alone: wait for the key
    if (!usable(binding)) { refused = t('shortcuts.needsModifier'); return; }
    refused = '';
    set(capturing, binding);
    stop();
  }

  function start(id: ShortcutId) {
    refused = '';
    capturing = id;
    shortcuts.capturing = true;
  }

  // The window these settings are in, which is not always the app's
  function keysHere(node: HTMLElement) {
    const view = node.ownerDocument.defaultView ?? window;
    const key = capture as EventListener;
    view.addEventListener('keydown', key, true);
    return { destroy: () => { view.removeEventListener('keydown', key, true); stop(); } };
  }
</script>

<div class="shortcuts" use:keysHere>
  <p class="help">{t('shortcuts.intro')}</p>
  <div class="list">
    {#each SHORTCUT_IDS as id (id)}
      <div class="item">
        <span class="name">{shortcutLabel(id)}
          {#if aliasesFor(id)}<span class="also">{t('shortcuts.also', { keys: aliasesFor(id) })}</span>{/if}
        </span>
        <button class="btn key" class:capturing={capturing === id} class:clash={clashes.includes(id)}
          onclick={() => (capturing === id ? stop() : start(id))}
          title={t('shortcuts.changeHelp')}>
          {capturing === id ? t('shortcuts.press') : map[id] ? format(map[id]) : t('shortcuts.unbound')}
        </button>
        <button class="btn" disabled={map[id] === DEFAULT_SHORTCUTS[id]} onclick={() => set(id, DEFAULT_SHORTCUTS[id])}>{t('shortcuts.default')}</button>
      </div>
    {/each}
  </div>
  {#if desktop}<p class="help">{t('shortcuts.desktopTabs')}</p>{/if}
  {#if refused}<p class="error">{refused}</p>{/if}
  {#if clashes.length}<p class="error">{t('shortcuts.clash')}</p>{/if}
  <p class="help">{t('shortcuts.ptt', { key: format(voice.settings.pttKey) })}</p>
  <div class="row"><button class="btn" onclick={() => (ui.shortcutHelp = true)}>{t('shortcuts.show')}</button></div>
</div>

<style>
  .list { display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
  .item { display: flex; align-items: center; gap: 12px; }
  .name { flex: 1; min-width: 0; }
  .also { display: block; font-size: 12px; color: var(--text-dim); }
  .key { min-width: 150px; }
  .key.capturing { border-color: var(--accent); color: var(--accent-hover); }
  .key.clash { border-color: var(--danger); }
  .help { margin: 6px 0 0; font-size: 13px; color: var(--text-dim); }
  .error { margin: 6px 0 0; font-size: 13px; color: var(--danger); }
  .row { margin-top: 12px; }
</style>
