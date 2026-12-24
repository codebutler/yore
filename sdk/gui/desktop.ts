// desktop.ts — widgets the desktop session itself draws: the PR-preview
// watermark, the screensaver's full-screen backdrop, the desktop icons'
// rubber-band selection and the names under icons and in the file manager's
// rows (IconGridLabel; a program's icon grid makes its own), and the window
// frame that the login and lock screens draw with no window system behind it.
// They are the shell's, not a program's: this module is not a Wren service, so
// they are neither Wren classes nor Wrench Toolbox controls, and toolkit.ts
// does not export them. All but the frame have a renderer-recognized kind (its
// placement and saver styling are the renderer's).

export { PreviewStamp } from "./internal/widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./internal/widgets/screensaver-backdrop.ts";
export { SelectionMarquee } from "./internal/widgets/selection-marquee.ts";
export { makeWindowFramePreview } from "./internal/widgets/window-frame-preview.ts";
export { IconGridLabel, beginIconGridLabelRenameAt } from "./internal/widgets/icon-grid-label.ts";

// Shell-owned file operations settle storage before accepting the edited label.
export { commitIconGridLabelRename } from "./internal/widgets/icon-grid-label.ts";
export { commitFileTileRename, fileTileWidth, makeFileTile } from "./internal/widgets/file-tile.ts";
