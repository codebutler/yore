// desktop.ts — widgets the desktop session itself draws: the PR-preview
// watermark and the screensaver's full-screen backdrop. They are the
// shell's, not a program's: this module is not a Wren service, so they are
// neither Wren classes nor Wrench Toolbox controls, and toolkit.ts does not
// export them. Each has a renderer-recognized kind (its placement and saver
// styling are the renderer's).

export { PreviewStamp } from "./internal/widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./internal/widgets/screensaver-backdrop.ts";
