// desktop.ts — widgets the desktop session itself draws: the PR-preview
// watermark, the screensaver's full-screen backdrop and the desktop icons'
// rubber-band selection. They are the
// shell's, not a program's: this module is not a Wren service, so they are
// neither Wren classes nor Wrench Toolbox controls, and toolkit.ts does not
// export them. Each has a renderer-recognized kind (its placement and saver
// styling are the renderer's).

export { PreviewStamp } from "./internal/widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./internal/widgets/screensaver-backdrop.ts";
export { SelectionMarquee } from "./internal/widgets/selection-marquee.ts";
export { beginIconGridLabelRenameAt } from "./internal/widgets/icon-grid-label.ts";

// Shell-owned file operations settle storage before accepting the edited label.
export { commitIconGridLabelRename } from "./internal/widgets/icon-grid-label.ts";
export { commitFileTileRename } from "./internal/widgets/file-tile.ts";
