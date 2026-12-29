<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.svelte.ts';
  // Drag handle on one edge of a panel. `edge` is the side the handle sits on: a panel on
  // the right of the window is resized from its left edge and vice versa; a panel at the
  // bottom from its top edge and one at the top from its bottom edge (then `width` is its
  // height). The size is remembered. `room` is a limit measured from the page, for dragging and
  // the keys only: while the window changes, the page around it has not settled yet.
  let { width = $bindable(), edge, min, max, room, initial, storageKey, label }:
    { width: number; edge: 'left' | 'right' | 'top' | 'bottom'; min: number; max: () => number; room?: () => number; initial: number; storageKey: string; label: string } = $props();

  let resizing = $state(false);
  // The size the user chose. A smaller window shows less of it, and it comes back when the
  // window grows again; only dragging, the keys and double-click change it.
  let chosen = untrack(() => width);
  // The last size set here: another one came from the page around it and counts as chosen
  let set = untrack(() => width);

  const fit = (w: number) => Math.round(Math.max(min, Math.min(max(), w)));
  const fitNow = (w: number) => fit(Math.min(w, room?.() ?? Infinity));
  function setWidth(w: number) {
    width = set = chosen = fitNow(w);
    try { localStorage.setItem(storageKey, String(width)); } catch { /* storage unavailable */ }
  }

  function refit() {
    if (width !== set) chosen = width;
    width = set = fit(chosen);
  }

  function start(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    resizing = true;
    document.body.style.userSelect = 'none';
    const box = (handle.parentElement as HTMLElement).getBoundingClientRect();
    // A bottom handle can be placed lower than its panel's edge (under the tab bar)
    const own = handle.getBoundingClientRect();
    const shift = edge === 'bottom' ? own.top + own.height / 2 - box.bottom : 0;
    const move = (ev: PointerEvent) => setWidth(edge === 'left' ? box.right - ev.clientX : edge === 'top' ? box.bottom - ev.clientY : edge === 'bottom' ? ev.clientY - box.top - shift : ev.clientX - box.left);
    const up = () => {
      resizing = false;
      document.body.style.userSelect = '';
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  function onkeydown(e: KeyboardEvent) {
    const grow = edge === 'left' ? 'ArrowLeft' : edge === 'top' ? 'ArrowUp' : edge === 'bottom' ? 'ArrowDown' : 'ArrowRight';
    const shrink = edge === 'left' ? 'ArrowRight' : edge === 'top' ? 'ArrowDown' : edge === 'bottom' ? 'ArrowUp' : 'ArrowLeft';
    // From what fits now, so a size chosen in a larger window does not swallow the first presses
    if (e.key === grow) setWidth(fitNow(width) + 16);
    else if (e.key === shrink) setWidth(fitNow(width) - 16);
    else return;
    e.preventDefault();
  }
</script>

<svelte:window onresize={refit} />

<!-- Focusable separator is the ARIA window-splitter pattern -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div class="resize {edge}" class:active={resizing} role="separator" aria-orientation={edge === 'top' || edge === 'bottom' ? 'horizontal' : 'vertical'} aria-label={label}
  aria-valuenow={width} aria-valuemin={min} aria-valuemax={max()} tabindex="0" title={t('common.resizeHint')}
  onpointerdown={start} ondblclick={() => setWidth(initial)} {onkeydown}></div>

<style>
  .resize { position: absolute; z-index: 5; top: 0; bottom: 0; width: 8px; cursor: col-resize; touch-action: none; }
  .resize.left { left: -4px; }
  .resize.right { right: -4px; }
  .resize.top, .resize.bottom { left: 0; right: 0; width: auto; height: 8px; cursor: row-resize; }
  .resize.top { top: -4px; bottom: auto; }
  .resize.bottom { bottom: -4px; top: auto; }
  .resize.top:hover, .resize.top:focus-visible, .resize.top.active,
  .resize.bottom:hover, .resize.bottom:focus-visible, .resize.bottom.active {
    background: linear-gradient(to bottom, transparent var(--line-at, 3px), var(--accent) var(--line-at, 3px), var(--accent) calc(var(--line-at, 3px) + 2px), transparent calc(var(--line-at, 3px) + 2px));
  }
  .resize:hover, .resize:focus-visible, .resize.active {
    background: linear-gradient(to right, transparent 3px, var(--accent) 3px, var(--accent) 5px, transparent 5px);
    outline: none;
  }
</style>
