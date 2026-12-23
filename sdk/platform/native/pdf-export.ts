// PDF export on a native desktop: a text, a sheet and pictures drawn by the
// same Skia renderer and faces as the windows, on the pages every document
// gets (`renderer/document-pages.ts`).

import type { PdfExportHost, PdfImageSource } from "../pdf-export.ts";
import { SHEET_PRINT, type PrintableSheet } from "../printable-sheet.ts";
import {
  makePdf,
  pdfOfPicture,
  type PagedPicture,
  type PageSpan,
} from "../renderer/document-pages.ts";
import type { SkiaApi, SkiaCanvas, SkiaPaint } from "../renderer/skia-api.ts";
import type { ParagraphTypography } from "../renderer/skia-paragraph.ts";
import type { SkiaText } from "../renderer/skia-text.ts";
import { layoutSheet, type SheetTextStyle } from "../renderer/sheet-pages.ts";
import { imageDataUrl } from "./canvas-image-host.ts";

export interface NativePdfDrawing {
  readonly kit: SkiaApi;
  readonly text: SkiaText;
}

/** CSS px (96 to the inch): a letter page less its half-inch margins. */
const PAGE = { width: 720 };
/** 11pt on lines of 15pt. */
const TEXT = { size: (11 * 96) / 72, line: 20 };
const TEXT_STYLE = {
  family: "code",
  size: TEXT.size,
  lineHeight: TEXT.line / TEXT.size,
  preWrap: true,
  wordBreak: "break-word",
} as const satisfies ParagraphTypography;
/** The most of one source line shaped at a time. */
const PIECE = 4000;

/** Lets the app draw between long stretches of measuring. */
function pacer(): () => Promise<void> {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < 12) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    started = performance.now();
  };
}

/** The first index whose item ends past `at` (items in order, top down). */
function firstBelow(count: number, bottomOf: (index: number) => number, at: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bottomOf(middle) > at) high = middle;
    else low = middle + 1;
  }
  return low;
}

function withPaint(kit: SkiaApi, color: string, draw: (paint: SkiaPaint) => void) {
  const paint = new kit.Paint();
  try {
    paint.setColor(kit.parseColorString(color));
    draw(paint);
  } finally {
    paint.delete();
  }
}

/** Source line `line` in pieces that each end where a drawn line does. */
function linePieces(text: SkiaText, line: string): string[] {
  const pieces: string[] = [];
  let rest = line;
  while (rest.length > PIECE) {
    let end = PIECE;
    const shape = text.editingLayout(rest.slice(0, PIECE), TEXT_STYLE, PAGE.width);
    try {
      // The last line drawn may go on past the piece: it starts the next one.
      const last = shape.getLineMetrics().at(-1);
      if (last && last.startIndex > 0) end = last.startIndex;
    } finally {
      shape.dispose();
    }
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  pieces.push(rest);
  return pieces;
}

async function textPicture({ kit, text }: NativePdfDrawing, value: string): Promise<PagedPicture> {
  const pause = pacer();
  const parts: { readonly value: string; readonly top: number; readonly bottom: number }[] = [];
  let top = 0;
  for (const line of value.split(/\r\n|\r|\n/))
    for (const part of linePieces(text, line)) {
      const lines = part
        ? Math.max(1, Math.round(text.measure(part, TEXT_STYLE, PAGE.width).height / TEXT.line))
        : 1;
      const bottom = top + lines * TEXT.line;
      parts.push({ value: part, top, bottom });
      top = bottom;
      await pause();
    }
  return {
    width: PAGE.width,
    // Lines are one height and a page holds a whole number of them, so none
    // is ever cut.
    height: top,
    draw(canvas, visible) {
      withPaint(kit, "#000", (paint) => {
        const from = firstBelow(parts.length, (at) => parts[at]?.bottom ?? 0, visible.top);
        for (const part of parts.slice(from)) {
          if (part.top >= visible.bottom) break;
          if (part.value) text.draw(canvas, part.value, TEXT_STYLE, 0, part.top, PAGE.width, paint);
        }
      });
    },
  };
}

/** The faces a sheet prints in: Arial where the computer has it (or a face
 *  its fonts name for it), else the bundled reading face. */
function sheetFace(text: SkiaText): ParagraphTypography {
  try {
    const families = text.resolveFontFamily("Arial");
    if (families) return { fontFamilies: families };
  } catch {
    // The computer has no such family.
  }
  return { family: "prose" };
}

async function sheetPicture(
  { kit, text }: NativePdfDrawing,
  sheet: PrintableSheet,
): Promise<PagedPicture> {
  const face = sheetFace(text);
  const typography = ({ bold, italic }: SheetTextStyle): ParagraphTypography => ({
    ...face,
    size: SHEET_PRINT.size,
    nowrap: true,
    ...(bold ? { weight: "bold" } : {}),
    ...(italic ? { italic: true } : {}),
  });
  const plain = typography({ bold: false, italic: false });
  const pages = await layoutSheet(
    sheet,
    (value, style) => text.measure(value, typography(style)).width,
    text.measure("Ag", plain).height,
    pacer(),
  );
  if (!pages) {
    const { empty } = SHEET_PRINT;
    const { height } = text.measure(empty.text, plain);
    return {
      width: PAGE.width,
      height: height + empty.padY * 2,
      draw(canvas) {
        withPaint(kit, empty.ink, (paint) => {
          text.draw(canvas, empty.text, plain, empty.padX, empty.padY, PAGE.width, paint);
        });
      },
    };
  }
  const { columns, rowHeight, rows } = pages;
  const fill = (canvas: SkiaCanvas, color: string, rects: readonly (readonly number[])[]) => {
    withPaint(kit, color, (paint) => {
      paint.setAntiAlias(false);
      for (const [left = 0, top = 0, right = 0, bottom = 0] of rects)
        canvas.drawRect(kit.LTRBRect(left, top, right, bottom), paint);
    });
  };
  return {
    // A sheet wider than a page is drawn smaller, never a small one larger.
    width: Math.max(PAGE.width, pages.width),
    height: pages.height,
    unbreakable: Array.from(
      { length: rows },
      (_, row): PageSpan => ({
        top: row * rowHeight,
        bottom: (row + 1) * rowHeight,
      }),
    ),
    draw(canvas, visible) {
      const from = Math.max(0, Math.floor((visible.top - 1) / rowHeight));
      const to = Math.min(rows, Math.ceil(visible.bottom / rowHeight));
      const right = columns.at(-1) ?? 0;
      const [, numbersRight = 0] = columns;
      const top = from * rowHeight;
      const bottom = to * rowHeight;
      const headerFill: (readonly number[])[] = [[0, top, numbersRight, bottom]];
      const headerRules: (readonly number[])[] = [
        [0, top, 1, bottom + 1],
        [numbersRight, top, numbersRight + 1, bottom + 1],
      ];
      const rules: (readonly number[])[] = columns
        .slice(2)
        .map((left) => [left, top, left + 1, bottom + 1]);
      for (let row = from; row <= to; row++) {
        const y = row * rowHeight;
        rules.push([numbersRight, y, right + 1, y + 1]);
        headerRules.push([0, y, numbersRight, y + 1]);
      }
      // The rule under a page's last row is the next page's first.
      if (to < rows) {
        rules.push([numbersRight, visible.bottom - 1, right + 1, visible.bottom]);
        headerRules.push([0, visible.bottom - 1, numbersRight, visible.bottom]);
      }
      if (from === 0) {
        headerFill.push([0, 0, right, rowHeight]);
        headerRules.push([0, 0, right + 1, 1], [0, rowHeight, right + 1, rowHeight + 1]);
        for (const left of columns) headerRules.push([left, 0, left + 1, rowHeight]);
      }
      fill(canvas, SHEET_PRINT.headerFill, headerFill);
      fill(canvas, SHEET_PRINT.rule, rules);
      fill(canvas, SHEET_PRINT.headerRule, headerRules);
      withPaint(kit, SHEET_PRINT.ink, (paint) => {
        for (let row = from; row < to; row++)
          for (let column = 0; column < columns.length - 1; column++) {
            const cell = pages.cell(column, row);
            if (!cell.text) continue;
            const left = (columns[column] ?? 0) + 1 + SHEET_PRINT.padX;
            const width = (columns[column + 1] ?? 0) - SHEET_PRINT.padX - left;
            text.draw(
              canvas,
              cell.text,
              { ...typography(cell), align: cell.align },
              left,
              row * rowHeight + 1 + SHEET_PRINT.padY,
              // A hair over what was measured, so rounding never wraps it.
              Math.max(1, width + 0.5),
              paint,
            );
          }
      });
    },
  };
}

const blobOf = (bytes: Uint8Array) =>
  new Blob([Uint8Array.from(bytes)], { type: "application/pdf" });

/** One page per picture, turned as it is and as large as fits, in the middle:
 *  its own pixels, whatever size it is shown at. */
async function picturesPdf(kit: SkiaApi, sources: readonly PdfImageSource[]): Promise<Uint8Array> {
  const file = makePdf(kit);
  try {
    for (const source of sources) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const image = kit.MakeImageFromEncoded(imageDataUrl(source.img).bytes);
      if (!image) throw new Error("A picture could not be read for its PDF page");
      try {
        const [short, long] = [612, 792];
        const margin = 36;
        const landscape = source.width > source.height;
        const page = { width: landscape ? long : short, height: landscape ? short : long };
        const scale = Math.min(
          (page.width - margin * 2) / Math.max(1, source.width),
          (page.height - margin * 2) / Math.max(1, source.height),
        );
        const [width, height] = [source.width * scale, source.height * scale];
        const canvas = file.beginPage(page.width, page.height);
        canvas.drawImageRectOptions(
          image,
          kit.LTRBRect(0, 0, image.width(), image.height()),
          kit.XYWHRect((page.width - width) / 2, (page.height - height) / 2, width, height),
          kit.FilterMode.Nearest,
          kit.MipmapMode.None,
        );
        file.endPage();
      } finally {
        image.delete();
      }
    }
    if (!sources.length) {
      file.beginPage(612, 792);
      file.endPage();
    }
    return file.finish();
  } finally {
    file.delete();
  }
}

export function createNativePdfExport(drawing: NativePdfDrawing): PdfExportHost {
  const { kit } = drawing;
  return {
    text: async (value) => blobOf(await pdfOfPicture(kit, await textPicture(drawing, value))),
    sheet: async (sheet) => blobOf(await pdfOfPicture(kit, await sheetPicture(drawing, sheet))),
    imageSources: async (sources) => blobOf(await picturesPdf(kit, sources)),
  };
}
