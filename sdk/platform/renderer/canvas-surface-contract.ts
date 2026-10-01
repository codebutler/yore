import type {
  CanvasSceneState,
  CanvasSurfaceAction,
  CanvasSurfaceProfile,
  CanvasSurfaceState,
} from "./types.ts";

/** A backing generation was published successfully, but retiring its previous
 * generation failed. Callers must keep the committed dimensions/ownership and
 * may then surface this cleanup failure or explicitly start a new resize. */
export class CanvasBackingCommittedError extends Error {
  constructor(
    readonly width: number,
    readonly height: number,
    cause: unknown,
  ) {
    super(`Canvas backing ${width}x${height} committed, but previous-generation cleanup failed`, {
      cause,
    });
    this.name = "CanvasBackingCommittedError";
  }
}

const COMMON_ACTIONS = new Set<CanvasSurfaceAction["type"]>([
  "client-box",
  "measure-text",
  "request-pointer-lock",
  "exit-pointer-lock",
]);

const PROFILE_ACTIONS = {
  // A canvas not claimed yet answers only the common reads and fit-backing;
  // claiming one of the profiles below is a surface-state update first.
  unclaimed: new Set<CanvasSurfaceAction["type"]>(["fit-backing"]),
  scene: new Set<CanvasSurfaceAction["type"]>(["fit-backing"]),
  blit: new Set<CanvasSurfaceAction["type"]>([
    "set-backing",
    "fit-backing",
    "blit-image",
    "blit-pixels",
  ]),
  pixel: new Set<CanvasSurfaceAction["type"]>([
    "fit-backing",
    "pixel-resize",
    "pixel-clear",
    "pixel-fill",
    "pixel-stamp-line",
    "pixel-stroke-rect",
    "pixel-stroke-ellipse",
    "pixel-flood-fill",
    "pixel-pick-color",
    "pixel-read",
    "pixel-overlay",
    "pixel-snapshot",
    "blit-pixels",
    "blit-image",
  ]),
  skia: new Set<CanvasSurfaceAction["type"]>(["set-backing", "borrow-skia-surface"]),
  worker: new Set<CanvasSurfaceAction["type"]>(["transfer-to-worker", "worker-frame-committed"]),
  mirror: new Set<CanvasSurfaceAction["type"]>(["mirror-window", "stop-mirror"]),
  camera: new Set<CanvasSurfaceAction["type"]>([
    "camera-sample",
    "camera-frame",
    "camera-overlay",
    "camera-snapshot",
    "camera-mask",
    "camera-text",
    "blit-pixels",
  ]),
} as const satisfies Record<CanvasSurfaceProfile, ReadonlySet<CanvasSurfaceAction["type"]>>;

function positiveInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

export function validateCanvasSurfaceState(state: CanvasSurfaceState): void {
  if (!Object.prototype.hasOwnProperty.call(PROFILE_ACTIONS, state.profile))
    throw new Error(`Canvas: unsupported surface profile ${String(state.profile)}`);
  if (state.fixed) {
    if (!positiveInteger(state.width) || !positiveInteger(state.height))
      throw new Error("Canvas: fixed surfaces require positive integer dimensions");
    return;
  }
  if (state.width !== undefined || state.height !== undefined)
    throw new Error("Canvas: fluid surfaces cannot retain backing dimensions");
}

export function validateCanvasSurfaceAction(
  profile: CanvasSurfaceProfile,
  action: CanvasSurfaceAction,
): void {
  if (COMMON_ACTIONS.has(action.type) || PROFILE_ACTIONS[profile].has(action.type)) return;
  throw new Error(`Canvas: ${profile} surface does not support ${action.type}`);
}

export function validateCanvasSceneState(
  profile: CanvasSurfaceProfile,
  scene: CanvasSceneState | undefined,
): void {
  if (scene === undefined) return;
  if (profile !== "scene" && profile !== "camera")
    throw new Error(`Canvas: ${profile} surface cannot retain a scene`);
  if (
    !positiveInteger(scene.width) ||
    !positiveInteger(scene.height) ||
    (scene.resolution !== undefined &&
      scene.resolution !== "fixed" &&
      scene.resolution !== "device")
  )
    throw new Error("Canvas: invalid retained scene geometry");
}
