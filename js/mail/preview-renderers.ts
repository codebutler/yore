// Preview-renderer registry. Other apps (e.g. Calendar) register a
// renderer for a specific envelope `kind` to inject custom UI into Mail's
// preview pane — Accept/Decline buttons on an invite, for instance.
//
// Lives in the shared mail service (not the Mail app's index.js) so a
// publisher like Calendar can register a renderer without reaching into
// Mail's app module, and so registrations survive close-and-reopen cycles.
//
// A renderer receives the raw envelope (its exact shape depends on the
// registered `kind` — Calendar's invite envelope, for instance) and the DOM
// node to render into. Both are opaque here: this registry is DOM-free and
// envelope-shape-agnostic by design, so each side narrows with a cast at its
// own boundary (Mail's mail-window.ts casts the host to HTMLElement;
// Calendar's invite-card.ts casts the envelope to its own EnvelopeSlice).
import type { Widget } from "../../sdk/gui/toolkit.ts";

export type PreviewRenderer = (envelope: unknown) => Widget;

const previewRenderers = new Map<string, PreviewRenderer>();

export function registerPreviewRenderer(kind: string, fn: PreviewRenderer): void {
  if (typeof kind !== "string" || typeof fn !== "function") return;
  previewRenderers.set(kind, fn);
}

export function getPreviewRenderer(kind: string): PreviewRenderer | undefined {
  return previewRenderers.get(kind);
}
