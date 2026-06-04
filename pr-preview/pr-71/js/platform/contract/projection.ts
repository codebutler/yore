// Projection contract — the host→compartment SES membrane a platform target
// provides. Every method takes a live host-native input and returns an INERT
// projected value (SynthEvent / DragPayload / DrawSurface — the shared vocabulary
// in js/ui/types). The renderer's event wiring + the pc-os/{canvas,visual}
// facades all go through the active platform's Projection, so the membrane lives
// in ONE named place (js/platform/dom/projection/) instead of scattered renderer
// internals. DOM impl: js/platform/dom/projection/.
//
// The input types are the DOM target's native shapes (Event / DataTransfer /
// CanvasRenderingContext2D) — type-only references, erased at transpile (the
// same convention VisualHost uses for HTMLCanvasElement). A non-DOM target
// substitutes its own native inputs while returning the SAME inert outputs.
import type { SynthEvent, DragPayload, DrawSurface } from "/js/ui/types.ts";

/** Host→compartment projection: live host inputs → frozen inert outputs. */
export interface Projection {
  /** Project a live host event into the inert SynthEvent snapshot (no DOM refs). */
  event(e: Event): SynthEvent;
  /** Project a native DataTransfer into the inert DragPayload (string/Blob data). */
  dragPayload(dt: DataTransfer | null, onAccept?: () => void): DragPayload;
  /** Wrap a host 2D context in the frozen DrawSurface (no `.canvas`, no DOM path). */
  drawSurface(ctx: CanvasRenderingContext2D): DrawSurface;
}
