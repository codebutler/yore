import type { RenderSnapshot } from "./types.ts";

/** @internal Pure renderer preflight before mount ownership or structural effects. */
export const RENDERER_SNAPSHOT_ADMISSION = Symbol("renderer.snapshot-admission");

/** @internal Closed snapshot phases; this is not an application capability bus. */
export type RendererSnapshotAdmission<TTarget, TTree> =
  | {
      readonly type: "initial-snapshot";
      readonly target: TTarget;
      readonly root: RenderSnapshot;
    }
  | {
      readonly type: "inserted-subtrees";
      readonly target: TTarget;
      readonly tree: TTree;
      readonly subtrees: readonly RenderSnapshot[];
    };
