import { voice } from './audio/voice.svelte.ts';
import { menu } from './menu.svelte.ts';

interface Picture {
  toggle: () => void;
  /** One of several, as videos in messages are: only with the pointer or the focus on it. */
  small?: boolean;
  /** What lies over the picture's place and has the pointer instead of it: an add-on's player. */
  cover?: () => HTMLElement | null;
}

const pictures = new Map<HTMLElement, Picture>();

// The one under the pointer, else the one with the focus, else the large one
function pick(doc: Document): Picture | undefined {
  // Behind the start screen the chat stays, inert
  const here = [...pictures].filter(([node]) => node.ownerDocument === doc && !node.closest('[inert]'))
    .map(([node, p]) => [p.cover?.() ?? node, p] as const);
  return (here.find(([node]) => node.matches(':hover')) ?? here.find(([node]) => node.contains(doc.activeElement))
    ?? here.find(([, p]) => !p.small))?.[1];
}

const TYPING = 'input:not([type="range"], [type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

// By letter, so it is F on Dvorak too; by place where the layout has no Latin letter there
const isF = (e: KeyboardEvent) => e.key.toLowerCase() === 'f' || (e.code === 'KeyF' && !/^[a-z]$/i.test(e.key));

function onkeydown(e: KeyboardEvent): void {
  if (!isF(e) || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented) return;
  const doc = (e.currentTarget as Window).document;
  if ((e.target as Element | null)?.closest?.(TYPING) || menu.open) return;
  // Push to talk listens in the main window only
  if (doc === document && voice.settings.mode === 'ptt' && voice.settings.pttKey === e.code) return;
  if (doc.fullscreenElement) { e.preventDefault(); void doc.exitFullscreen(); return; }
  if (doc.querySelector('[aria-modal="true"]')) return;
  const picture = pick(doc);
  if (!picture) return;
  e.preventDefault();
  picture.toggle();
}

/** Action: F puts this picture in full screen, in whichever window it is, and takes it out again. */
export function fullscreenKey(node: HTMLElement, picture: Picture): { destroy: () => void } {
  const view = node.ownerDocument.defaultView ?? window;
  pictures.set(node, picture);
  // The same function for every picture, so a window has it once
  view.addEventListener('keydown', onkeydown);
  return {
    destroy: () => {
      pictures.delete(node);
      if (![...pictures.keys()].some(n => n.ownerDocument === node.ownerDocument)) view.removeEventListener('keydown', onkeydown);
    }
  };
}
