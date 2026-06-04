// The DOM target's Projection implementation — the consolidated host→compartment
// membrane. Re-exports the three projectors; js/platform/dom/index.ts assembles
// them into the `projection` slot of the Platform object. HOST realm.
export { projectEvent } from "./event.ts";
export { projectDragPayload } from "./drag-payload.ts";
export { makeDrawSurface } from "./draw-surface.ts";
