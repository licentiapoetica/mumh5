import { mount, unmount } from 'svelte';
import PopupCaption from '../ui/PopupCaption.svelte';
import { desktop } from './native.ts';

/** Brings a window the app opened forward. The desktop app needs its main process for that. */
export function raiseWindow(w: Window, name: string): void {
  w.focus();
  desktop?.raiseWindow(name);
}

/** Brings the app's main window forward, for a dialog there that a button in another window opened. */
export function raiseMain(): void {
  window.focus();
  desktop?.showWindow();
}

/** Creates the content area and attaches the native caption when the window opens with one. */
export function popupContent(w: Window, name: string) {
  const doc = w.document;
  const content = doc.createElement('div');
  const unfollow = followLook(doc);
  if (!desktop) {
    content.style.height = '100%';
    doc.body.replaceChildren(content);
    return { content, dispose: unfollow };
  }
  const root = doc.createElement('div');
  root.className = 'popup-shell';
  const frame = doc.createElement('div');
  frame.className = 'popup-frame';
  content.className = 'popup-content';
  root.append(frame);
  frame.append(content);
  doc.body.replaceChildren(root);
  const caption = mount(PopupCaption, { target: frame, anchor: content, props: { name, root, frame } });
  return { content, dispose: () => { void unmount(caption); unfollow(); } };
}

// The look of the app in an empty window of its own (Settings, the theme creator): its stylesheets
// and the attributes of its root element (color scheme, rounded corners). Both keep following the
// app, so a hot reload during development, or a stylesheet added later, reaches the window too.
function followLook(doc: Document): () => void {
  const copies = new Map<Element, HTMLElement>();
  const sheets = () => [...document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style')];

  const syncSheets = () => {
    const now = sheets();
    const kept = new Set<Element>(now);
    for (const [from, copy] of copies) if (!kept.has(from)) { copy.remove(); copies.delete(from); }
    let after: HTMLElement | null = null;
    for (const el of now) {
      let copy = copies.get(el);
      if (!copy) {
        copy = el.cloneNode(true) as HTMLElement;
        // The empty page has no address of its own to resolve a relative one against
        if (el instanceof HTMLLinkElement) copy.setAttribute('href', el.href);
        if (after) after.after(copy);
        else doc.head.append(copy);
        copies.set(el, copy);
      } else if (el instanceof HTMLStyleElement && copy.textContent !== el.textContent) {
        copy.textContent = el.textContent;
      } else if (el instanceof HTMLLinkElement && copy.getAttribute('href') !== el.href) {
        copy.setAttribute('href', el.href);
      }
      after = copy;
    }
  };

  const syncRoot = () => {
    for (const a of [...doc.documentElement.attributes]) doc.documentElement.removeAttribute(a.name);
    for (const a of document.documentElement.attributes) doc.documentElement.setAttribute(a.name, a.value);
    doc.documentElement.style.removeProperty('--caption-h');
  };

  syncSheets();
  syncRoot();
  const root = new MutationObserver(syncRoot);
  root.observe(document.documentElement, { attributes: true });
  const head = new MutationObserver(syncSheets);
  head.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href'] });
  return () => { root.disconnect(); head.disconnect(); };
}
