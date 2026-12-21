export function captionHeight(doc = document): number {
  return parseFloat(doc.defaultView!.getComputedStyle(doc.documentElement).getPropertyValue('--caption-h')) || 0;
}
