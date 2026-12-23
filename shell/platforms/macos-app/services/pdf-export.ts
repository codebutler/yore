// PDF export: a text, a sheet or pictures on pages the app's own renderer
// draws. Given to an app whose code reaches the PDF export seam.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindPdfExportHost, hasPdfExportHost } from "../../../../sdk/platform/pdf-export.ts";
import { createNativePdfExport } from "../../../../sdk/platform/native/pdf-export.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindPdfExport: SingleAppBinding = ({ drawing, platformName }) =>
  bindSeam("bindPdfExportHost", () => {
    // One a realm's host bound already (the test preload's) stays.
    if (hasPdfExportHost()) return () => {};
    const none = () => Promise.resolve().then(() => unavailable("PDF export", platformName));
    return bindPdfExportHost(
      drawing
        ? createNativePdfExport(drawing)
        : // A check's session draws nothing.
          { text: none, sheet: none, imageSources: none },
    );
  });
export default bindPdfExport;
