import { expect, test } from "bun:test";
import { Window } from "../../../sdk/gui/toolkit.ts";
import type { PrintChoice, Printer, PrintingHost } from "../../../sdk/platform/printing.ts";
import type { DocumentPages } from "../../../sdk/platform/renderer/document-pages.ts";
import type { PdfPageSetup } from "../../../sdk/platform/renderer/pdf-image-pages.ts";
import { printFrom, type PrintParts } from "./print.ts";

const CHOICE: PrintChoice = {
  printer: "laser",
  copies: 2,
  pages: [{ first: 2, last: 3 }],
  paper: "iso_a4_210x297mm",
  orientation: "portrait",
  twoSided: "off",
  color: true,
};

/** A print of five pages; `ask` is the user at the dialog. */
async function printed(
  ask: PrintParts["ask"],
  { path = null, title = "A/B" }: { path?: string | null; title?: string } = {},
) {
  const asked: PdfPageSetup[] = [];
  const log: unknown[] = [];
  let open = 0;
  const pages = (page: PdfPageSetup): Promise<DocumentPages> => {
    asked.push(page);
    open++;
    return Promise.resolve({
      count: 5,
      width: page.paper?.width ?? 0,
      height: page.paper?.height ?? 0,
      picture: (_index, width) => ({ width, height: 1, data: new Uint8ClampedArray(width * 4) }),
      pdf: (wanted = () => true) =>
        Promise.resolve(Uint8Array.from([1, 2, 3, 4, 5].filter((_, index) => wanted(index)))),
      release: () => {
        open--;
      },
    });
  };
  let listeners = 0;
  const host: PrintingHost = {
    read: () => ({ printers: [], found: [], jobs: [], why: null, isOff: false }),
    subscribe: () => {
      listeners++;
      return () => {
        listeners = 0;
      };
    },
    look: () => () => {},
    switchOn: () => Promise.resolve(),
    add: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    setDefault: () => Promise.resolve(),
    lastChoice: () => ({}),
    regionPaper: "iso_a4_210x297mm",
    print: (pdf, name, choice) => {
      log.push(["print", [...pdf], name, choice.printer, choice.pages]);
      return Promise.resolve();
    },
    cancel: () => Promise.resolve(),
  };
  await printFrom(new Window(), {
    host: () => host,
    ask,
    saveAs: (name) => {
      log.push(["save as", name]);
      return Promise.resolve(path);
    },
    write: (at, pdf) => {
      log.push(["write", at, [...pdf]]);
      return Promise.resolve();
    },
    fail: (why) => {
      log.push(["fail", why]);
    },
  })(pages, { title, margin: "narrow" });
  await Promise.resolve();
  return { asked, log, open, listeners };
}

test("the pages the user chose are what the printer gets, on the paper they chose", async () => {
  const { asked, log, open, listeners } = await printed(async (options) => {
    await options.document?.(CHOICE);
    await options.document?.({ ...CHOICE, orientation: "landscape" });
    await options.document?.(CHOICE);
    return CHOICE;
  });
  // Each kind of page once.
  expect(asked).toEqual([
    { paper: { width: 595.28, height: 841.89 }, orientation: "portrait", margin: "narrow" },
    { paper: { width: 595.28, height: 841.89 }, orientation: "landscape", margin: "narrow" },
  ]);
  expect(log).toEqual([["print", [2, 3], "A/B", "laser", null]]);
  expect({ open, listeners }).toEqual({ open: 0, listeners: 0 });
});

test("a PDF is written where the user says, and nowhere when they do not", async () => {
  const pdf = { ...CHOICE, printer: null, pages: null };
  const saved = await printed(() => Promise.resolve(pdf), { path: "/Home/a.pdf" });
  expect(saved.log).toEqual([
    ["save as", "A-B.pdf"],
    ["write", "/Home/a.pdf", [1, 2, 3, 4, 5]],
    ["print", [1, 2, 3, 4, 5], "A/B", null, null],
  ]);
  const left = await printed(() => Promise.resolve(pdf), { title: "  " });
  expect(left.log).toEqual([["save as", "Untitled.pdf"]]);
  const calledOff = await printed(() => Promise.resolve(null));
  expect(calledOff.log).toEqual([]);
});

test("a print that fails says so", async () => {
  const { log, open } = await printed(async (options) => {
    await options.document?.(CHOICE);
    throw new Error("The printer is on fire.");
  });
  expect(log).toEqual([["fail", "It was not printed: The printer is on fire."]]);
  expect(open).toBe(0);
});

test("the dialog hears of the printers", async () => {
  const seen: (readonly Printer[] | null)[] = [];
  await printed((options) => {
    seen.push(options.printers.get());
    return Promise.resolve(null);
  });
  expect(seen).toEqual([[]]);
});
