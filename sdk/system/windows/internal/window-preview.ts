// Semantic preview API. The live thumbnail itself is a toolkit `Canvas`
// mirroring a window by frame identity (`Canvas.mirrorWindow`); this module
// only answers whether the renderer can show previews at all.
export { previewCaptureEnabled } from "../../sdk/platform/renderer/window-preview.ts";
