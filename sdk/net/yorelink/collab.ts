/**
 * Collaborative document bindings, diffing, edit-gating, and shared undo history
 * for YoreLink-enabled toolkit apps.
 */

export * from "./internal/yorelink-doc.ts";
export * from "./internal/collab-gate.ts";
export type { LinkParticipant } from "./internal/session-link.ts";
export * from "./internal/text-diff.ts";
export * from "./internal/model-diff.ts";
export * from "./internal/model-parts.ts";
export * from "./internal/y-history.ts";
