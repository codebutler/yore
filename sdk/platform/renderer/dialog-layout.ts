/** Shared modal geometry. Hosts supply measured size and the desktop work area. */
export function modalFrameLayout(
  area: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  measured: { readonly width: number; readonly height: number },
  fillWorkingArea: boolean,
): { left: number; top: number; width?: number; height?: number } {
  const width = Math.max(0, area.right - area.left);
  const height = Math.max(0, area.bottom - area.top);
  if (fillWorkingArea) return { left: area.left, top: area.top, width, height };
  return {
    left: Math.max(area.left, area.left + (width - measured.width) / 2),
    top: Math.max(area.top, area.top + (height - measured.height) / 2),
  };
}
