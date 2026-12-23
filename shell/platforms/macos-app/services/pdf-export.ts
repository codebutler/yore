// PDF export of text and pictures, by the same jsPDF as every host. A sheet's
// pages are drawn from a document this process does not have, so the host says
// it exports none. Given to an app whose code reaches the PDF export seam.

import { bindSeam } from "../../seams.ts";
import { bindPdfExportHost, hasPdfExportHost } from "../../../../sdk/platform/pdf-export.ts";
import { jsPdfExportHost } from "../../../../sdk/platform/vendors/jspdf-export-host.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindPdfExport: SingleAppBinding = () =>
  bindSeam("bindPdfExportHost", () =>
    // One a realm's host bound already (the test preload's) stays.
    hasPdfExportHost()
      ? () => {}
      : bindPdfExportHost({
          text: (text) => jsPdfExportHost.text(text),
          imageSources: (sources) => jsPdfExportHost.imageSources(sources),
        }),
  );
export default bindPdfExport;
