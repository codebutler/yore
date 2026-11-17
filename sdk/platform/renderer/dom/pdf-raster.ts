// Renderer-side raster PDF capability. Native elements and canvases never
// cross upward; callers receive bytes only.

import { jsPDF, html2canvas } from "../../../../vendor/pdf/pdf.mjs";
import { pdfFromImagePages, pdfPageSlices, type PdfImagePage } from "../pdf-image-pages.ts";

interface PdfDoc {
  addPage(format?: string, orientation?: string): void;
  addImage(
    image: HTMLCanvasElement,
    format: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  output(type: "arraybuffer"): ArrayBuffer;
  internal: { readonly pageSize: { getWidth(): number; getHeight(): number } };
}

interface PdfCtor {
  new (opts: { unit: string; format: string; orientation: string }): PdfDoc;
}

type Html2Canvas = (
  element: HTMLElement,
  opts: {
    backgroundColor: string;
    scale: number;
    useCORS: boolean;
    logging: boolean;
    onclone?: (document: Document) => void;
  },
) => Promise<HTMLCanvasElement>;

const JsPdf = jsPDF as unknown as PdfCtor;
const rasterize = html2canvas as unknown as Html2Canvas;
const MARGIN = 36;

async function awaitImages(element: HTMLElement): Promise<void> {
  await Promise.all(
    [...element.querySelectorAll("img")].map((image) =>
      image.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            image.addEventListener(
              "load",
              () => {
                resolve();
              },
              { once: true },
            );
            image.addEventListener(
              "error",
              () => {
                resolve();
              },
              { once: true },
            );
          }),
    ),
  );
}

/** Rasterize each connected element as a separate letter-sized PDF page. */
export async function pdfBytesFromElementPages(
  elements: readonly HTMLElement[],
  opts: { readonly background?: string; readonly scale?: number } = {},
): Promise<Uint8Array> {
  let doc: PdfDoc | null = null;
  for (const element of elements) {
    await awaitImages(element);
    const canvas = await rasterize(element, {
      backgroundColor: opts.background ?? "#ffffff",
      scale: opts.scale ?? 2,
      useCORS: true,
      logging: false,
    });
    const landscape = canvas.width > canvas.height;
    if (!doc)
      doc = new JsPdf({
        unit: "pt",
        format: "letter",
        orientation: landscape ? "landscape" : "portrait",
      });
    else doc.addPage("letter", landscape ? "landscape" : "portrait");
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const availableWidth = pageWidth - MARGIN * 2;
    const availableHeight = pageHeight - MARGIN * 2;
    const ratio = Math.min(
      availableWidth / Math.max(1, canvas.width),
      availableHeight / Math.max(1, canvas.height),
    );
    const width = canvas.width * ratio;
    const height = canvas.height * ratio;
    doc.addImage(canvas, "JPEG", (pageWidth - width) / 2, (pageHeight - height) / 2, width, height);
  }
  if (!doc) doc = new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
  return new Uint8Array(doc.output("arraybuffer"));
}

/** An element's children as html2canvas clones them: a shadow root's in
 * place of the light ones, a slot's assigned nodes in place of the slot,
 * and no scripts or ignored elements. */
function clonedChildren(node: Element): Element[] {
  const out: Element[] = [];
  for (let child = (node.shadowRoot ?? node).firstChild; child; child = child.nextSibling) {
    const nodes =
      child instanceof HTMLSlotElement && child.assignedNodes().length
        ? child.assignedNodes()
        : [child];
    for (const each of nodes)
      if (
        each instanceof Element &&
        !skipped(each) &&
        !each.hasAttribute("data-html2canvas-ignore")
      )
        out.push(each);
  }
  return out;
}

// Scripts are not cloned, and html2canvas adds `<style>` elements of its own
// (its pseudo-element hiding rules in `<body>`), so neither side counts them.
const skipped = (element: Element) =>
  element.localName === "script" ||
  element.localName === "style" ||
  element.localName === "html2canvaspseudoelement";

/** html2canvas draws no `<img>` of a Page document: it loads the picture
 * (an SVG Clipart one) and finishes with nothing drawn, though the browser
 * draws the same loaded image into a canvas. So each loaded image's clone
 * becomes a canvas the browser has drawn the original into at its laid-out
 * size, which html2canvas draws like any canvas. */
function drawnImage(source: Element, target: Element, scale: number): Element | null {
  if (!(source instanceof HTMLImageElement) || !source.complete || source.naturalWidth === 0)
    return null;
  const width = source.offsetWidth,
    height = source.offsetHeight;
  if (width <= 0 || height <= 0) return null;
  const canvas = target.ownerDocument.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  target.replaceWith(canvas);
  return canvas;
}

/** html2canvas draws a clone of the whole document in which a shadow root's
 * children are flattened into the light DOM, so the clone loses the shadow
 * root's adopted sheets and gains every document rule (a rich-text editor
 * in a window body printed in the page's paragraph face, with no block
 * layout). Each element of the drawn subtree is given its own computed
 * style inline instead, found by walking the original and the clone side by
 * side; the original is never modified. */
function computedStyles(element: Element, scale: number): (clone: Document) => void {
  const path: number[] = [];
  for (let node: Element = element; node !== node.ownerDocument.documentElement; ) {
    const parent = node.parentElement ?? (node.parentNode as ShadowRoot | null)?.host;
    if (!parent) throw new Error("PDF source element is not connected");
    path.unshift(clonedChildren(parent).indexOf(node));
    node = parent;
  }
  const view = element.ownerDocument.defaultView;
  if (!view) throw new Error("PDF source element has no window");
  const copy = (source: Element, original: Element) => {
    const target = drawnImage(source, original, scale) ?? original;
    const style = view.getComputedStyle(source);
    const inline = (target as HTMLElement | SVGElement).style;
    for (let index = 0; index < style.length; index++) {
      const property = style.item(index);
      inline.setProperty(property, style.getPropertyValue(property));
    }
    const sources = clonedChildren(source);
    const targets = [...target.children].filter((child) => !skipped(child));
    if (sources.length !== targets.length) return;
    sources.forEach((child, index) => {
      const targetChild = targets[index];
      if (!targetChild) throw new Error(`PDF clone child ${String(index)} is missing`);
      copy(child, targetChild);
    });
  };
  return (clone) => {
    let target: Element | undefined = clone.documentElement;
    for (const index of path)
      target = target && [...target.children].filter((child) => !skipped(child)).at(index);
    // A missed path would draw the unstyled clone: refuse instead.
    if (!target || target.localName !== element.localName)
      throw new Error("PDF export could not find its element in html2canvas's clone");
    copy(element, target);
  };
}

export async function pdfBytesFromTallElement(
  element: HTMLElement,
  opts: { readonly background?: string; readonly scale?: number } = {},
): Promise<Uint8Array> {
  await awaitImages(element);
  const canvas = await rasterize(element, {
    backgroundColor: opts.background ?? "#ffffff",
    scale: opts.scale ?? 2,
    useCORS: true,
    logging: false,
    onclone: computedStyles(element, opts.scale ?? 2),
  });
  const pages: PdfImagePage[] = [];
  for (const { top, height } of pdfPageSlices(canvas.width, canvas.height)) {
    const slice = document.createElement("canvas");
    slice.width = Math.max(1, canvas.width);
    slice.height = Math.max(1, height);
    const context = slice.getContext("2d");
    if (!context) throw new Error("PDF raster canvas is unavailable");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, slice.width, slice.height);
    if (height > 0 && canvas.width > 0)
      context.drawImage(canvas, 0, top, canvas.width, height, 0, 0, canvas.width, height);
    const jpeg = await new Promise<Blob>((resolve, reject) => {
      slice.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("PDF raster canvas could not encode JPEG"));
        },
        "image/jpeg",
        1,
      );
    });
    pages.push({
      jpeg: new Uint8Array(await jpeg.arrayBuffer()),
      width: slice.width,
      height: slice.height,
    });
  }
  return pdfFromImagePages(pages);
}
