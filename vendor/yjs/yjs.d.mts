// Type sibling for yjs.mjs — tsc auto-discovers `.d.mts` next to `.mjs`
// imports (a `.d.ts` would NOT be picked up). Re-exports must mirror
// entry.mjs; the upstream packages live in the ROOT package.json
// devDependencies (type-only — runtime stays in the bundled .mjs).
export * as Y from "yjs";
export * as syncProtocol from "y-protocols/sync";
export * as awarenessProtocol from "y-protocols/awareness";
export * as encoding from "lib0/encoding";
export * as decoding from "lib0/decoding";
export {
  UndoManager,
  createRelativePositionFromTypeIndex,
  createAbsolutePositionFromRelativePosition,
  createRelativePositionFromJSON,
  compareRelativePositions,
  relativePositionToJSON,
} from "yjs";
