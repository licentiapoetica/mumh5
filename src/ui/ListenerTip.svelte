<script lang="ts">
  // What the ear on someone in the channel list means. Like the servers' tooltips it shows whether
  // or not hints are on, since nothing else on screen says it, so the row has no title attribute.
  let { text, anchor, onclose }: { text: string; anchor: HTMLElement; onclose: () => void } = $props();

  let w = $state(0), h = $state(0);
  let at = $state({ x: 0, y: 0 });

  // Beside the list at the row; where the list is as wide as the window (stacked, phones) under the
  // start of the name, or above the row near the bottom
  $effect(() => {
    const r = anchor.getBoundingClientRect(), gap = 8;
    if (r.right + gap + w + gap <= window.innerWidth) {
      at = { x: r.right + gap, y: Math.max(gap, Math.min(r.top + r.height / 2 - h / 2, window.innerHeight - h - gap)) };
      return;
    }
    const name = anchor.querySelector('.label')?.getBoundingClientRect() ?? r;
    at = {
      x: Math.max(gap, Math.min(name.left, window.innerWidth - w - gap)),
      y: r.bottom + 4 + h <= window.innerHeight - gap ? r.bottom + 4 : Math.max(gap, r.top - 4 - h)
    };
  });
  $effect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onclose(); };
    // Only a scroll of the list moves the row away; other parts of the app scroll by themselves
    const scrolled = (e: Event) => { if ((e.target as Node).contains(anchor)) onclose(); };
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', scrolled, true);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('scroll', scrolled, true);
    };
  });
  // A row that goes away under the pointer (they stopped listening) never reports the pointer leaving
  $effect(() => () => onclose());

  // Under the body: the list scrolls and clips
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }
</script>

<div class="listener-tip" role="tooltip" bind:offsetWidth={w} bind:offsetHeight={h} use:portal style:left="{at.x}px" style:top="{at.y}px">{text}</div>

<style>
  .listener-tip {
    position: fixed; z-index: 1000; width: max-content; max-width: min(340px, calc(100vw - 16px)); padding: 8px 10px; pointer-events: none;
    font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; color: var(--text); background: var(--bg-1); border: 1px solid var(--line-strong);
  }
</style>
