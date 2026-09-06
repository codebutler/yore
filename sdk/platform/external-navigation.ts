// Renderer-owned external navigation capability. URL policy belongs to the
// caller; this seam owns the browser-only new-tab operation.

export function openExternal(url: string): void {
  if (typeof window === "undefined") return;
  window.open(url, "_blank", "noopener");
}
