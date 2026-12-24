/**
 * Program-facing window state, instance metadata, policy hooks, and layout helpers.
 */

export {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
  deleteWindowInstance,
  type WindowInstanceKey,
} from "./internal/window-instance.ts";

export { isAppQuitting, isSessionEnding } from "./internal/session-end.ts";

export {
  setWindowHistory,
  setWindowRevert,
  setWindowClosePrompt,
  isWindowDocumentEdited,
  setWindowDocumentEdited,
  getWindowClosePrompt,
  getWindowHistory,
  getWindowRevert,
  type WindowRevertOptions,
} from "./internal/window-policy-state.ts";

export {
  workingArea,
  activeWindowGroup,
  bringToFront,
  onLayout,
  setWindowGeom,
  seedWindowSize,
  reflowCluster,
  TOPIC_WINDOWS_CHANGED,
} from "./internal/index.ts";

export { getResizingWindow, CELL } from "./internal/state.ts";

/** Bus topic emitted when the desktop taskbar docking edge changes. */
export const TOPIC_EDGE = "yore.taskbar.edge";
