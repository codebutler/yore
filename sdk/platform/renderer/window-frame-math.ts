/** Round a frame coordinate to the nearest desktop grid cell. */
export function snapToCell(value: number, cell: number): number {
  return Math.round(value / cell) * cell;
}

/** Quadratic sub-cell easing used while a frame gesture is in flight. */
export function snapWithElastic(
  raw: number,
  cell: number,
): { readonly snapped: number; readonly offset: number; readonly eased: number } {
  const snapped = snapToCell(raw, cell);
  const half = cell / 2;
  const distance = Math.max(-half, Math.min(half, raw - snapped));
  const offset = (distance * Math.abs(distance)) / half;
  return { snapped, offset, eased: snapped + offset };
}
