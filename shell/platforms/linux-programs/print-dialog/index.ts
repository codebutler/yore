// The Print dialog for other programs. It has no window of its own: each
// request (scripting.ts) is one dialog, and the desktop prints what it says.
import { printingHost, type PrintChoice } from "../../../../sdk/platform/printing.ts";
import { quitApp } from "../../../../sdk/system/apps.ts";
import { askHowToPrint, followPrinters } from "../printing/print-dialog.ts";
import { createRequests } from "../requests.ts";
import { askWhereToSave, pdfName } from "../save-as.ts";

export interface PrintRequest {
  /** What `cancel` names it by. */
  readonly id: string;
  /** The dialog's; "Print" without one. */
  readonly title?: string | undefined;
  /** What is printed, for the name of a PDF of it. */
  readonly name: string;
  readonly orientation?: PrintChoice["orientation"] | undefined;
  /** The paper the program's pages are made for. */
  readonly paper?: string | undefined;
  /** The document is there already, its pages as they are; without it the
   *  program makes them for what is chosen. */
  readonly isMade: boolean;
}

export interface PrintAnswer {
  readonly choice: PrintChoice;
  /** Where the PDF goes, when that is what was chosen. */
  readonly path: string | null;
}

export function create() {
  const requests = createRequests();

  async function ask(request: PrintRequest, signal: AbortSignal): Promise<PrintAnswer | null> {
    const host = printingHost();
    if (!host) throw new Error("Printing is not bound");
    const { title, name, orientation, paper, isMade } = request;
    const { printers, stop } = followPrinters(host);
    try {
      const choice = await askHowToPrint({
        host,
        printers,
        document: null,
        isMade,
        signal,
        ...(title ? { title } : {}),
        ...(orientation ? { orientation } : {}),
        ...(paper ? { paper } : {}),
      });
      if (!choice || signal.aborted) return null;
      if (choice.printer !== null) return { choice, path: null };
      const path = await askWhereToSave({ title: "Save as PDF", name: pdfName(name), signal });
      return path === null ? null : { choice, path };
    } finally {
      stop();
    }
  }

  return {
    // Started by hand there is nobody who prints.
    show() {
      void quitApp("print-dialog");
    },
    hide() {},
    isVisible: () => requests.isAsking(),
    onQuit() {
      requests.end();
    },
    ask: (request: PrintRequest) => requests.run(request.id, (signal) => ask(request, signal)),
    cancel: (id: string) => {
      requests.cancel(id);
    },
  };
}
