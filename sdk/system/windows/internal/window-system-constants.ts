import { Z_LAYERS } from "../../../platform/z-bands.ts";

/** The window policy's bands of the one desktop z table. */
export const WINDOW_Z = Object.freeze({
  background: Z_LAYERS.background,
  desktop: Z_LAYERS.desktop,
  sticky: Z_LAYERS.sticky,
  windowBase: Z_LAYERS.windowBase,
  alwaysOnTop: Z_LAYERS.alwaysOnTop,
  modal: Z_LAYERS.modal,
  taskbar: Z_LAYERS.taskbar,
  vignette: Z_LAYERS.vignette,
  question: Z_LAYERS.question,
  dialog: Z_LAYERS.dialog,
  asked: Z_LAYERS.asked,
});
