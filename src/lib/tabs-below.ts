/** The handle that sizes a picture above the chat sits on the edge to the chat: under the picture's
 *  controls, and under the tabs when only they are between. Reports the height of the tabs then,
 *  else 0. Measured, since an empty stream area takes no room. */
export function tabsBelow(own: HTMLElement, report: (height: number) => void): () => void {
  const chat = own.parentElement;
  if (!chat) return () => {};
  const place = () => {
    const tabs = chat.querySelector<HTMLElement>(':scope > .tabs-wrap'), log = chat.querySelector<HTMLElement>(':scope > .logbox');
    const touches = !!tabs && !!log && Math.abs(tabs.getBoundingClientRect().top - own.getBoundingClientRect().bottom) < 1;
    report(touches ? tabs.offsetHeight : 0);
  };
  const sized = new ResizeObserver(place);
  const watch = () => { sized.disconnect(); for (const el of chat.children) sized.observe(el); place(); };
  const children = new MutationObserver(watch);
  children.observe(chat, { childList: true });
  watch();
  return () => { sized.disconnect(); children.disconnect(); };
}
