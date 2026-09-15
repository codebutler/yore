/** Device-pixel backing for a Wayland surface whose logical size is CSS px.
 *
 * html-in-canvas window hosts are DPR-sized and composite nested canvases at
 * backing-store size (`docs/repros/html-canvas-dpr.html`). A CSS-sized guest
 * bitmap in that host paints at half size on Retina while hit-testing still
 * uses the full CSS box — the scale + pointer miss. Size the backing to the
 * logical box × device scale and blit the 1× guest frame into it.
 */
export function waylandSurfaceBacking(
  logicalWidth: number,
  logicalHeight: number,
  dpr: number,
): { readonly width: number; readonly height: number } {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return {
    width: Math.max(1, Math.round(logicalWidth * scale)),
    height: Math.max(1, Math.round(logicalHeight * scale)),
  };
}

export function displayPixelRatio(): number {
  const dpr = Reflect.get(globalThis, "devicePixelRatio");
  return typeof dpr === "number" && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}
