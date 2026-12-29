/** How much shorter an element can get before it is at its minimum height. */
export function spare(el: HTMLElement): number {
  return Math.max(0, el.offsetHeight - (parseFloat(getComputedStyle(el).minHeight) || 0));
}
