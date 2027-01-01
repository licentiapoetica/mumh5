<script lang="ts" module>
  // Sent messages for the Up arrow, newest last; in memory only, so a reload clears them
  const history: string[] = [];
  let composers = 0;
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { t } from '../lib/i18n.svelte.ts';
  import FormatToolbar from './FormatToolbar.svelte';
  import CodeDialog from './CodeDialog.svelte';
  import EmojiPicker from './EmojiPicker.svelte';
  import { session } from '../lib/session.svelte.ts';
  import { ui, type SentFiles } from '../lib/ui.svelte.ts';
  import { toMumbleHtml } from '../lib/html.ts';
  import { inOpenFence } from '../core/code.ts';
  import { SKIN_TONES, closedShortcode, findShortcode, matchShortcodes, openShortcode, withTone, type Emoji, type EmojiGroup } from '../core/emoji.ts';
  import { loadEmoji, savedTone } from '../lib/emoji-data.ts';

  // target: the chat this composer sends to ("ch:<id>", "dm:<session>" or "tree:<id>", a channel with its subchannels)
  // onsent: after something went out (a dialog around the composer closes then); for files, which can take
  // a while to read, with what came of them
  // onproblem: shows why something was not sent, or returns false for a note in the chat
  let { target, placeholder, autofocus = true, onsent, onproblem }:
    { target: string; placeholder: string; autofocus?: boolean; onsent?: (files?: SentFiles) => void; onproblem?: (text: string) => boolean } = $props();
  // Asks first; the field gets the focus back afterwards
  function askFiles(files: File[]) {
    if (!files.length) return;
    input.focus();
    ui.sendFiles = { files, key: target, server: session.server?.id, onsent, onproblem };
  }

  let input: HTMLDivElement;
  let picker: HTMLInputElement;
  let imagePicker: HTMLInputElement;
  let empty = $state(true);
  let snippet = $state(false);
  // The formatting toolbar is opt-in and remembered
  let formatting = $state(loadFormatting());
  const disabled = $derived(session.status !== 'connected' || (target.startsWith('dm:') && !session.user(Number(target.slice(3)))));
  const preparing = $derived(session.preparing.filter(u => u.key === target));

  function loadFormatting(): boolean {
    try { return localStorage.getItem('mumh5.formatBar') === '1'; } catch { return false; }
  }
  function toggleFormatting() {
    formatting = !formatting;
    try { localStorage.setItem('mumh5.formatBar', formatting ? '1' : '0'); } catch { /* storage unavailable */ }
    input.focus();
  }

  const sync = () => { empty = !input.textContent?.trim() && !input.querySelector('img'); };

  function exec(cmd: string, arg?: string) {
    input.focus();
    document.execCommand(cmd, false, arg);
    sync();
  }

  function submit() {
    const html = input.innerHTML;
    // Plain text goes out the usual way; anything formatted as sanitized XHTML
    const formatted = !!input.querySelector('b, strong, i, em, u, s, strike, span[style], font, ul, ol, a, img');
    const ok = formatted
      ? session.sendHtml(toMumbleHtml(html, { linkify: true }), target, onproblem)
      : session.sendText(input.innerText, target, onproblem);
    if (!ok) return;
    onsent?.();
    if (history.at(-1) !== html) history.push(html);
    if (history.length > 50) history.shift();
    recalled = -1;
    input.innerHTML = '';
    sync();
  }

  // Index into history of what the field shows, -1 when it shows something else
  let recalled = -1;

  // Up and Down walk the history while the field is empty or shows an entry unchanged
  function recall(step: number): boolean {
    const browsing = recalled >= 0 && input.innerHTML === history[recalled];
    if (!browsing) recalled = -1;
    if (!browsing && (step > 0 || !empty || !history.length)) return false;
    const next = browsing ? recalled + step : history.length - 1;
    if (next < 0) return true;
    recalled = next < history.length ? next : -1;
    input.innerHTML = recalled >= 0 ? history[recalled] : '';
    sync();
    const sel = window.getSelection();
    sel?.selectAllChildren(input);
    sel?.collapseToEnd();
    return true;
  }

  // The text from the start of the message to the caret
  function textBeforeCaret(): string {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !input.contains(sel.anchorNode)) return '';
    const r = document.createRange();
    r.selectNodeContents(input);
    r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    return r.toString();
  }

  // Shortcodes: ":thu" lists matching emoji above the field, ":fire:" turns into the emoji at once
  const listId = `emoji-suggest-${++composers}`;
  let emojiData: EmojiGroup[] | null = null;
  type Suggest = { node: Text; start: number; query: string; matches: { char: string; code: string }[] };
  let suggest = $state.raw<Suggest | null>(null);
  let suggestIndex = $state(0);
  let frame: HTMLDivElement;
  let options = $state<HTMLDivElement>();
  // Height the list may take above the field
  let suggestRoom = $state(0);
  // Where Escape closed the list, so it stays closed while that shortcode is typed on
  let dismissed: { node: Text; start: number } | null = null;

  const toned = (e: Emoji) => (e.tones ? withTone(e.emoji, SKIN_TONES[savedTone()].modifier) : e.emoji);

  // The caret, when it sits in a text node of the field with nothing selected
  function caretText(): { node: Text; offset: number } | null {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed) return null;
    const { startContainer: node, startOffset: offset } = sel.getRangeAt(0);
    return node.nodeType === Node.TEXT_NODE && input.contains(node) ? { node: node as Text, offset } : null;
  }

  // Code blocks keep their colons
  function shortcodeBefore(at: { node: Text; offset: number } | null, find: (text: string) => string | null): string | null {
    if (!at) return null;
    const code = find(at.node.data.slice(0, at.offset));
    return code && !inOpenFence(textBeforeCaret()) ? code : null;
  }

  function updateSuggest() {
    const at = caretText();
    // Loaded as soon as one character follows the colon, so ":x:" can be replaced too
    const query = shortcodeBefore(at, text => openShortcode(text, 1));
    if (!at || !query) { suggest = null; dismissed = null; return; }
    if (!emojiData) {
      suggest = null;
      loadEmoji().then(g => { emojiData = g; if (document.activeElement === input) updateSuggest(); }, () => {});
      return;
    }
    const start = at.offset - query.length - 1;
    if (query.length < 2 || (dismissed?.node === at.node && dismissed.start === start)) { suggest = null; return; }
    const matches = matchShortcodes(emojiData, query).map(m => ({ char: toned(m.emoji), code: m.code }));
    if (suggest?.query !== query) suggestIndex = 0;
    suggest = matches.length ? { node: at.node, start, query, matches } : null;
    if (suggest) suggestRoom = roomAbove();
  }

  // Up to the window's top (a phone's keyboard can push that down) or the nearest ancestor
  // that clips, so a short window or the narrow channel chat scrolls the list instead of cutting it off
  function roomAbove(): number {
    let top = window.visualViewport?.offsetTop ?? 0;
    for (let el = frame.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') top = Math.max(top, el.getBoundingClientRect().top);
    }
    return frame.getBoundingClientRect().top - top - 6 - 8;
  }

  // Keep the chosen one in view without scrolling the chat behind
  $effect(() => {
    const row = options?.children[suggestIndex] as HTMLElement | undefined;
    if (!options || !row) return;
    if (row.offsetTop < options.scrollTop) options.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > options.scrollTop + options.clientHeight) options.scrollTop = row.offsetTop + row.offsetHeight - options.clientHeight;
  });

  // Through execCommand, so Ctrl+Z gives the typed text back
  function replaceBeforeCaret(node: Text, start: number, end: number, text: string) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    exec('insertText', text);
  }

  function pickSuggestion(i: number) {
    const at = caretText();
    const s = suggest;
    suggest = null;
    if (!s || !at || at.node !== s.node || at.offset < s.start) return;
    replaceBeforeCaret(at.node, s.start, at.offset, `${s.matches[i].char} `);
  }

  function oninput(e: Event) {
    sync();
    const ie = e as InputEvent;
    if (ie.inputType === 'insertText' && ie.data === ':' && !ie.isComposing && emojiData) {
      const at = caretText();
      const code = shortcodeBefore(at, closedShortcode);
      const emoji = code ? findShortcode(emojiData, code) : undefined;
      if (at && code && emoji) return replaceBeforeCaret(at.node, at.offset - code.length - 2, at.offset, toned(emoji));
    }
    updateSuggest();
  }

  function suggestKey(e: KeyboardEvent): boolean {
    if (!suggest || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
    const n = suggest.matches.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') suggestIndex = (suggestIndex + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) pickSuggestion(suggestIndex);
    else if (e.key === 'Escape') {
      dismissed = { node: suggest.node, start: suggest.start };
      suggest = null;
      e.stopPropagation();
    } else return false;
    e.preventDefault();
    return true;
  }

  function onkeydown(e: KeyboardEvent) {
    if (suggestKey(e)) return;
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      // Inside an open ``` fence Enter starts a new line of code, as Shift+Enter does
      if (e.shiftKey || inOpenFence(textBeforeCaret())) exec('insertLineBreak');
      else submit();
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
      if (recall(e.key === 'ArrowUp' ? -1 : 1)) e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const cmd = ({ b: 'bold', i: 'italic', u: 'underline' } as Record<string, string>)[e.key.toLowerCase()];
      if (cmd) { e.preventDefault(); exec(cmd); }
    }
  }

  // Paste and send (text menu): the menu asks for it, then pastes through the browser engine,
  // whose paste event comes back here; a paste that never arrives must not send a later one
  let sendPaste = 0;
  $effect(() => {
    const ask = () => { sendPaste = performance.now(); };
    input.addEventListener('mumh5:pastesend', ask);
    return () => input.removeEventListener('mumh5:pastesend', ask);
  });

  function onpaste(e: ClipboardEvent) {
    const send = performance.now() - sendPaste < 2000;
    sendPaste = 0;
    const files = [...(e.clipboardData?.files ?? [])];
    e.preventDefault();
    if (files.length) {
      askFiles(files);
      return;
    }
    const html = e.clipboardData?.getData('text/html');
    if (html && formatting) exec('insertHTML', toMumbleHtml(html));
    else exec('insertText', e.clipboardData?.getData('text/plain') ?? '');
    if (send && !empty) submit();
  }

  // window.prompt does not exist in Electron; the app's dialog, then restore the selection
  function link() {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount && input.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    ui.prompt = {
      title: t('editor.insertLink'), label: t('editor.linkAddress'), confirm: t('editor.insertLink'), initial: 'https://',
      onsubmit: raw => {
        const url = raw.trim();
        if (!/^https?:\/\/\S+$/i.test(url)) return;
        input.focus();
        if (range) { sel!.removeAllRanges(); sel!.addRange(range); }
        if (range && !range.collapsed) exec('createLink', url);
        else exec('insertHTML', `<a href="${url.replace(/"/g, '&quot;')}">${url.replace(/</g, '&lt;')}</a>`);
      }
    };
  }

  // The picker's search field takes the focus, so the caret is kept for the insert
  let emojiButton = $state<HTMLButtonElement>();
  let emojiOpen = $state(false);
  let caret: Range | null = null;

  function toggleEmoji() {
    if (emojiOpen) return closeEmoji(true);
    const sel = window.getSelection();
    caret = sel?.rangeCount && input.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    emojiOpen = true;
  }

  function restoreCaret() {
    input.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (caret && input.contains(caret.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(caret);
    } else {
      sel.selectAllChildren(input);
      sel.collapseToEnd();
    }
  }

  function closeEmoji(refocus: boolean) {
    emojiOpen = false;
    if (refocus) restoreCaret();
  }

  function insertEmoji(emoji: string, keepOpen: boolean) {
    restoreCaret();
    exec('insertText', emoji);
    const sel = window.getSelection();
    caret = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    if (!keepOpen) emojiOpen = false;
  }

  $effect(() => {
    void target;
    emojiOpen = false;
    suggest = null;
    // Being moved to another channel must not take the focus from a dialog that Enter confirms
    if (autofocus && !disabled && !untrack(() => ui.sendFiles) && matchMedia('(pointer: fine)').matches) input.focus();
  });
</script>

<div class="composer">
  {#if preparing.length}
    <ul class="preparing">
      {#each preparing as u (u.id)}
        <li title={t('composer.preparing')}>
          <Icon name="file" size={16} />
          <span class="name">{u.name}</span>
          <span class="bar"><span style:width="{u.progress * 100}%"></span></span>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="frame" bind:this={frame}>
    {#if formatting}
      <FormatToolbar {exec} onlink={link} onimage={() => imagePicker.click()} />
    {/if}
    {#if suggest && !disabled}
      <div class="emoji-suggest" style:max-height="{Math.max(suggestRoom, 80)}px">
        <h3>{t('emoji.matching', { query: `:${suggest.query}` })}</h3>
        <div class="emoji-options" id={listId} role="listbox" aria-label={t('emoji.matching', { query: `:${suggest.query}` })} bind:this={options}>
          {#each suggest.matches as m, i (m.code)}
            <button id="{listId}-{i}" class="emoji-option" class:on={i === suggestIndex} role="option" aria-selected={i === suggestIndex} tabindex="-1"
              onmousedown={e => e.preventDefault()} onmousemove={() => (suggestIndex = i)} onclick={() => pickSuggestion(i)}>
              <span class="glyph">{m.char}</span><span class="shortcode">:{m.code}:</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    <div class="box">
      <button class="icon-btn" title={t('composer.sendFile')} {disabled} onclick={() => picker.click()}><Icon name="paperclip" /></button>
      <input bind:this={picker} type="file" multiple hidden
        onchange={() => { askFiles([...(picker.files ?? [])]); picker.value = ''; }} />
      <input bind:this={imagePicker} type="file" accept="image/*" hidden
        onchange={() => { askFiles([...(imagePicker.files ?? [])]); imagePicker.value = ''; }} />
      <button class="icon-btn" title={t('composer.codeHint')} aria-label={t('composer.code')} {disabled} onclick={() => (snippet = true)}><Icon name="code" /></button>
      <div class="input" class:blank={empty} bind:this={input} contenteditable={!disabled}
        role="textbox" aria-multiline="true" aria-label={t('composer.message')} tabindex="0" data-placeholder={placeholder} data-paste-send
        aria-autocomplete="list" aria-controls={suggest ? listId : undefined} aria-activedescendant={suggest ? `${listId}-${suggestIndex}` : undefined}
        {oninput} {onkeydown} {onpaste} onblur={() => (suggest = null)}></div>
      <button class="icon-btn" class:emoji-on={emojiOpen} title={t('composer.emojiHint')} aria-label={t('composer.emoji')} aria-haspopup="dialog" aria-expanded={emojiOpen}
        {disabled} bind:this={emojiButton} onmousedown={e => e.preventDefault()} onclick={toggleEmoji}><Icon name="smile" size={18} /></button>
      <button class="icon-btn fmt" class:on={formatting} title={t('composer.formatting')} aria-label={t('composer.formatting')} aria-pressed={formatting}
        {disabled} onmousedown={e => e.preventDefault()} onclick={toggleFormatting}>Aa</button>
      <button class="icon-btn send" title={t('composer.send')} disabled={disabled || empty} onclick={submit}><Icon name="send" size={18} /></button>
    </div>
  </div>
</div>

<svelte:window onresize={() => { if (suggest) suggestRoom = roomAbove(); }} />
<svelte:document onselectionchange={() => { if (document.activeElement === input) updateSuggest(); }} />

{#if snippet}<CodeDialog {target} {onsent} onclose={() => { snippet = false; input.focus(); }} />{/if}
{#if emojiOpen && !disabled && emojiButton}<EmojiPicker anchor={emojiButton} onpick={insertEmoji} onclose={closeEmoji} />{/if}

<style>
  /* A framed field set in from the edges; grows for longer messages */
  .composer { flex: none; display: flex; flex-direction: column; justify-content: flex-end; padding: 0 16px 16px; }
  .frame { position: relative; display: flex; flex-direction: column; background: var(--bg-3); border: 1px solid var(--line-strong); transition: border-color 120ms var(--ease); }
  .frame:focus-within { border-color: color-mix(in srgb, var(--accent) 55%, var(--line-strong)); }
  /* The formatting row is part of the same field: same background, its buttons over the paperclip and send */
  .composer .frame :global(.toolbar) { background: transparent; padding: 4px 8px; border-bottom-color: var(--line); }
  .composer .frame :global(.tool:hover:not(:disabled)), .composer .frame :global(.tool.on) { background: var(--bg-active); }
  .box { min-height: 46px; display: flex; align-items: center; gap: 2px; padding: 0 6px; }
  /* min-height: an empty field has no line box, and the placeholder below it would overflow into a scrollbar */
  .input { position: relative; flex: 1; min-width: 0; padding: 12px 6px; min-height: calc(1.4em + 24px); max-height: 200px; overflow-y: auto; font-size: var(--fs-chat); line-height: 1.4; outline: none; overflow-wrap: anywhere; white-space: pre-wrap; }
  .input.blank::before { content: attr(data-placeholder); position: absolute; left: 6px; right: 6px; top: 12px; color: var(--text-faint); pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .input :global(img) { max-height: 120px; }
  .input :global(ul), .input :global(ol) { margin: 0; padding-left: 20px; }
  .input[contenteditable='false'] { color: var(--text-faint); }
  /* Above the field, as wide as it */
  .emoji-suggest { position: absolute; z-index: 20; left: -1px; right: -1px; bottom: calc(100% + 6px); display: flex; flex-direction: column; padding: 4px; background: var(--bg-1); border: 1px solid var(--line-strong); }
  .emoji-options { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; }
  .emoji-option { flex: none; }
  .emoji-suggest h3 { flex: none; margin: 4px 6px 6px; font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .emoji-option { display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 8px; text-align: left; color: var(--text-dim); }
  .emoji-option.on { background: var(--bg-active); color: var(--text); }
  .emoji-option .glyph { width: 24px; text-align: center; font-size: 20px; line-height: 1; font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif; }
  .emoji-option .shortcode { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
  .fmt { font-weight: 700; font-size: 13px; }
  .fmt.on, .emoji-on { color: var(--accent-hover); }
  .send:not(:disabled) { color: var(--accent-hover); }
  .preparing { list-style: none; margin: 0 0 8px; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .preparing li { display: flex; align-items: center; gap: 8px; background: var(--bg-1); border: 1px solid var(--line); padding: 6px 10px; font-size: 13px; }
  .name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { flex: 1; height: 4px; background: var(--bg-3); }
  .bar span { display: block; height: 100%; background: var(--accent); transition: width 120ms; }
</style>
