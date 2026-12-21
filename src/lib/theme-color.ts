import { normalizeHex } from './custom-themes.ts';

let pixel: CanvasRenderingContext2D | null | undefined;

/** Reads a palette variable in its theme scope and converts it to the editor's sRGB hex format. */
export function readThemeColor(probe: HTMLElement, variable: string): string | null {
  const view = probe.ownerDocument.defaultView!;
  const value = view.getComputedStyle(probe).getPropertyValue(variable).trim();
  const hex = normalizeHex(value);
  if (hex || !CSS.supports('color', value)) return hex;

  const sample = probe.ownerDocument.createElement('span');
  sample.style.setProperty('color', `var(${variable})`, 'important');
  probe.append(sample);
  const color = view.getComputedStyle(sample).color;
  sample.remove();

  if (pixel === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    pixel = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!pixel) return null;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, alpha] = pixel.getImageData(0, 0, 1, 1).data;
  return alpha ? '#' + [r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('') : null;
}
