import { hostsEnabled } from "./dom/compositor.ts";

/** Window previews need the html-in-canvas hosts: a preview is a live mirror
 *  of a window host's bitmap (`DomCanvasSurface` "mirror-window"). */
export function previewCaptureEnabled(): boolean {
  return hostsEnabled();
}
