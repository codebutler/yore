// Preview-renderer registry. Other apps (e.g. Calendar) register a
// renderer for a specific envelope `kind` to inject custom UI into Mail's
// preview pane — Accept/Decline buttons on an invite, for instance.
//
// Lives in the shared mail service (not the Mail app's index.js) so a
// publisher like Calendar can register a renderer without reaching into
// Mail's app module, and so registrations survive close-and-reopen cycles.
//
// A renderer receives the raw envelope (its exact shape depends on the
// registered `kind` — Calendar's invite envelope, for instance) and returns
// one retained widget subtree. The registry stays envelope-shape-agnostic;
// each renderer narrows the envelope at its own boundary.
import type { Widget } from "../../gui/toolkit.ts";
import { loadAppModule } from "../apps.ts";

export type PreviewRenderer = (envelope: unknown) => Widget;

const previewRenderers = new Map<string, PreviewRenderer>();

export function registerPreviewRenderer(kind: string, fn: PreviewRenderer): void {
  if (typeof kind !== "string" || typeof fn !== "function") return;
  previewRenderers.set(kind, fn);
}

export function getPreviewRenderer(kind: string): PreviewRenderer | undefined {
  return previewRenderers.get(kind);
}

/** Lazily ask the app declaring `mailKinds` for a preview kind to register its
 *  preview renderer without the Mail app loading the sibling module directly. */
export async function ensureMailPreviewOwner(ownerId: string): Promise<void> {
  const instance = await loadAppModule(ownerId);
  await instance.registerMailPreviews?.();
}
