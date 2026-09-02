// Retained PDF page surface. App code drives document/page values through the
// semantic PdfViewerSurface contract; native nodes stay inside the renderer.

import type { PdfViewerSurface } from "../../platform/renderer/pdf-viewer-contract.ts";
import { PDF_THUMB_WIDTH } from "../../platform/renderer/pdf-viewer-contract.ts";
import type { RPdfThumbnails } from "./pdf-thumbnails.ts";
import { RWidget } from "./widget.ts";

export { PDF_THUMB_WIDTH };
export type { PdfViewerSurface };

export class RPdfPages extends RWidget {
  constructor() {
    super("pdf-pages");
  }

  connect(thumbnails: RPdfThumbnails): PdfViewerSurface {
    if (this.lifecycle !== "mounted" || thumbnails.lifecycle !== "mounted") {
      throw new Error("PDF pages and thumbnails must be mounted before connecting");
    }
    const response = this.invokeRenderer({
      type: "pdf-viewer-surface",
      id: this.id,
      thumbnailsId: thumbnails.id,
    });
    if (response.type !== "pdf-viewer-surface") {
      throw new Error("renderer did not provide a PDF viewer surface");
    }
    return response.surface;
  }
}
