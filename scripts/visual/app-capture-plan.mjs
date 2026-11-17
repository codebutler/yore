// Browser-independent launch/cleanup policy for the registry app gallery.
// The capture driver owns the browser; this module only describes how a
// registry kind is expected to be realized for a deterministic scene.

const VISUAL_KINDS = new Set(["game", "wallpaper", "saver"]);

/** @param {string} kind */
export function appCapturePlan(kind) {
  if (kind === "app") {
    return { mode: "window", launch: "openApp", cleanup: "killApp" };
  }
  if (VISUAL_KINDS.has(kind)) {
    return { mode: "desktop", launch: "openApp", cleanup: "stopApp" };
  }
  return { mode: "unsupported", launch: null, cleanup: null };
}

/** @param {string} kind */
export function isVisualAppKind(kind) {
  return VISUAL_KINDS.has(kind);
}
