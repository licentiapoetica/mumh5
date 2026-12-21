export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function sharesWindowEdge(a: WindowBounds, b: WindowBounds) {
  // Half a logical pixel accommodates fractional output scales on Wayland.
  const joins = (start: number, end: number) => Math.abs(start - end) <= 0.5;
  const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
    Math.min(aEnd, bEnd) - Math.max(aStart, bStart) > 0.5;
  const ar = a.x + a.width, ab = a.y + a.height, br = b.x + b.width, bb = b.y + b.height;
  return ((joins(ar, b.x) || joins(br, a.x)) && overlaps(a.y, ab, b.y, bb)) ||
    ((joins(ab, b.y) || joins(bb, a.y)) && overlaps(a.x, ar, b.x, br));
}
