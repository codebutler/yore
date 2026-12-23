// Printing from a program of Yore's own: the Print dialog as a sheet on the
// window whose content is printed, and then the pages it showed, to a printer
// or into a file.
import { Canvas, type Window } from "../../../sdk/gui/toolkit.ts";
import { canvasPicture, recordPicture } from "../../../sdk/gui/canvas-surface.ts";
import { Bounds } from "../../../sdk/gui/drawing.ts";
import { displayScale } from "../../../sdk/gui/internal/display-scale.ts";
import { paperSize } from "../../../sdk/platform/papers.ts";
import {
  printingHost,
  type PrintChoice,
  type Printer,
  type PrintingHost,
} from "../../../sdk/platform/printing.ts";
import type {
  DocumentPages,
  PrintDocument,
} from "../../../sdk/platform/renderer/document-pages.ts";
import type { PdfPageSetup } from "../../../sdk/platform/renderer/pdf-image-pages.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { alertDialog } from "../../../sdk/system/dialog.ts";
import { writeBlob } from "../../../sdk/system/files.ts";
import {
  askHowToPrint,
  type PrintDialogOptions,
  type PrintedDocument,
} from "../linux-programs/printing/print-dialog.ts";
import { askWhereToSave } from "../linux-programs/save-as.ts";

/** What a print asks and tells; a test answers itself. */
export interface PrintParts {
  readonly host: () => PrintingHost | null;
  readonly ask: (options: PrintDialogOptions) => Promise<PrintChoice | null>;
  readonly saveAs: (name: string, win: Window) => Promise<string | null>;
  readonly write: (path: string, pdf: Uint8Array) => Promise<unknown>;
  readonly fail: (why: string, win: Window) => void;
}

const PARTS: PrintParts = {
  host: printingHost,
  ask: askHowToPrint,
  saveAs: (name, parent) => askWhereToSave({ title: "Save as PDF", name, parent }),
  write: (path, pdf) => writeBlob(path, pdf),
  fail: (why, parent) => {
    void alertDialog(why, { title: "Print", parent });
  },
};

/** Points of the paper `id`, upright. */
function paperPoints(id: string): NonNullable<PdfPageSetup["paper"]> {
  const size = paperSize(id);
  if (!size) throw new Error(`The size of the paper "${id}" is not known`);
  const points = (mm: number) => Math.round((mm / 25.4) * 72 * 100) / 100;
  return { width: points(size.width), height: points(size.height) };
}

/** A file name of a document's title. */
const fileName = (title: string) =>
  `${
    title
      .replace(/\p{Cc}/gu, "")
      .replaceAll("/", "-")
      .replace(/^\.+/, "")
      .trim() || "Printed"
  }.pdf`;

/** What prints for `win`. */
export function printFrom(win: Window, parts: PrintParts = PARTS): PrintDocument {
  return async (layOut, options) => {
    const host = parts.host();
    if (!host) throw new Error("Printing is not bound");
    const title = options.title?.trim() || "Untitled";
    // Each paper's pages are laid out once, however often it is chosen.
    const laidOut = new Map<string, Promise<DocumentPages>>();
    const pagesFor = ({ paper, orientation }: Pick<PrintChoice, "paper" | "orientation">) => {
      const key = `${paper} ${orientation}`;
      let pages = laidOut.get(key);
      if (!pages) {
        pages = layOut({
          paper: paperPoints(paper),
          orientation,
          ...(options.margin ? { margin: options.margin } : {}),
        });
        laidOut.set(key, pages);
      }
      return pages;
    };
    const known = () => host.read()?.printers ?? null;
    const printers = signal<readonly Printer[] | null>(known());
    const unsubscribe = host.subscribe(() => {
      printers.set(known());
    });
    let what = "printed";
    try {
      const choice = await parts.ask({
        host,
        printers,
        parent: win,
        ...(options.orientation ? { orientation: options.orientation } : {}),
        document: async (wanted) => shown(await pagesFor(wanted), displayScale(win)),
      });
      if (!choice) return;
      if (choice.printer === null) what = "saved";
      const path = choice.printer === null ? await parts.saveAs(fileName(title), win) : null;
      if (choice.printer === null && path === null) return;
      const { pages: ranges } = choice;
      const pdf = await (
        await pagesFor(choice)
      ).pdf(
        ranges
          ? (index) => ranges.some(({ first, last }) => index + 1 >= first && index + 1 <= last)
          : undefined,
      );
      if (path !== null) await parts.write(path, pdf);
      // The pages are chosen already. A choice of a PDF is remembered too.
      await host.print(pdf, title, { ...choice, pages: null });
    } catch (error) {
      console.error("[print]", error);
      parts.fail(
        `It was not ${what}: ${error instanceof Error ? error.message : String(error)}`,
        win,
      );
    } finally {
      unsubscribe();
      for (const pages of laidOut.values())
        pages.then(
          (made) => {
            made.release();
          },
          () => {},
        );
    }
  };
}

/** The pages as the dialog shows them, on a screen of `density`. */
function shown(pages: DocumentPages, density: number): PrintedDocument {
  return {
    count: pages.count,
    shape: pages.width / pages.height,
    picture(index, width) {
      const height = Math.round((width * pages.height) / pages.width);
      const drawn = pages.picture(index, width * density);
      const { buffer, byteOffset, byteLength } = drawn.data;
      const data = new Uint8Array(buffer, byteOffset, byteLength);
      const across = new Bounds(0, 0, drawn.width, drawn.height);
      const canvas = new Canvas()
        .w(width)
        .h(height)
        .backing(drawn.width, drawn.height)
        .ariaLabel(`Page ${String(index + 1)}`);
      canvasPicture(
        canvas,
        recordPicture(drawn.width, drawn.height, (painter) => {
          painter.drawPixelsRect({ width: drawn.width, height: drawn.height, data }, across);
        }),
      );
      return canvas;
    },
  };
}
