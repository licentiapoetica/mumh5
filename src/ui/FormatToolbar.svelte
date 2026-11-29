<script lang="ts">
  import Icon from './Icon.svelte';
  import PickColor from './PickColor.svelte';
  import { t } from '../lib/i18n.svelte.ts';

  // Formatting controls shared by the description editor and the message input.
  // Buttons keep the text selection (mousedown is suppressed) and act through the callbacks.
  let { exec, onlink, onimage, source = false, ontogglesource }:
    { exec: (cmd: string, arg?: string) => void; onlink: () => void; onimage: () => void; source?: boolean; ontogglesource?: () => void } = $props();

  let color = $state('#e8b23c');
  const keep = (e: MouseEvent) => e.preventDefault();

  const tools = $derived([
    { cmd: 'bold', label: t('editor.bold'), text: 'B', cls: 'b' },
    { cmd: 'italic', label: t('editor.italic'), text: 'I', cls: 'i' },
    { cmd: 'underline', label: t('editor.underline'), text: 'U', cls: 'u' },
    { cmd: 'strikeThrough', label: t('editor.strike'), text: 'S', cls: 's' }
  ]);
</script>

<div class="toolbar" role="toolbar" aria-label={t('editor.formatting')}>
  {#each tools as tool (tool.cmd)}
    <button class="tool {tool.cls}" title={tool.label} aria-label={tool.label} disabled={source} onmousedown={keep} onclick={() => exec(tool.cmd)}>{tool.text}</button>
  {/each}
  <span class="sep"></span>
  <label class="tool color" title={t('editor.textColor')}>
    <span class="swatch" style:background={color}></span>
    <input type="color" bind:value={color} disabled={source} onchange={() => exec('foreColor', color)} aria-label={t('editor.textColor')} />
  </label>
  <PickColor cls="tool" size={16} disabled={source} label={t('editor.pickTextColor')}
    onpick={c => { color = c; exec('foreColor', c); }} />
  <span class="sep"></span>
  <button class="tool" title={t('editor.bulleted')} aria-label={t('editor.bulleted')} disabled={source} onmousedown={keep} onclick={() => exec('insertUnorderedList')}><Icon name="list" size={16} /></button>
  <button class="tool" title={t('editor.numbered')} aria-label={t('editor.numbered')} disabled={source} onmousedown={keep} onclick={() => exec('insertOrderedList')}><Icon name="list-ordered" size={16} /></button>
  <button class="tool" title={t('creator.sampleLink')} aria-label={t('creator.sampleLink')} disabled={source} onmousedown={keep} onclick={onlink}><Icon name="link" size={16} /></button>
  <button class="tool" title={t('editor.picture')} aria-label={t('editor.picture')} disabled={source} onmousedown={keep} onclick={onimage}><Icon name="image" size={16} /></button>
  <button class="tool" title={t('editor.clear')} aria-label={t('editor.clear')} disabled={source} onmousedown={keep} onclick={() => exec('removeFormat')}><Icon name="eraser" size={16} /></button>
  {#if ontogglesource}
    <span class="grow"></span>
    <button class="tool" class:on={source} title={t('editor.html')} aria-label={t('editor.html')} aria-pressed={source} onclick={ontogglesource}><Icon name="code" size={16} /></button>
  {/if}
</div>

<style>
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 4px; border-bottom: 1px solid var(--line); background: var(--bg-2); }
  /* Global, so the pipette (PickColor's own button) looks like the other tools */
  .toolbar :global(.tool) { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 14px; cursor: pointer; }
  .toolbar :global(.tool:hover:not(:disabled)), .tool.on { background: var(--bg-hover); color: var(--text); }
  .b { font-weight: 800; }
  .i { font-style: italic; font-family: Georgia, serif; }
  .u { text-decoration: underline; }
  .s { text-decoration: line-through; }
  .sep { width: 1px; height: 18px; background: var(--line); margin: 0 4px; }
  .grow { flex: 1; }
  .color { position: relative; margin: 0; }
  .swatch { width: 14px; height: 14px; border: 1px solid var(--text-faint); }
  .color input { position: absolute; inset: 0; opacity: 0; cursor: pointer; padding: 0; }
</style>
