// Preview-renderer registry. Other apps (e.g. Calendar) register a
// renderer for a specific envelope `kind` to inject custom UI into Mail's
// preview pane — Accept/Decline buttons on an invite, for instance.
//
// Lives in the shared mail service (not the Mail app's index.js) so a
// publisher like Calendar can register a renderer without reaching into
// Mail's app module, and so registrations survive close-and-reopen cycles.
const previewRenderers = new Map();

export function registerPreviewRenderer(kind: any, fn: any) {
  if (typeof kind !== "string" || typeof fn !== "function") return;
  previewRenderers.set(kind, fn);
}

export function getPreviewRenderer(kind: string) {
  return previewRenderers.get(kind);
}
