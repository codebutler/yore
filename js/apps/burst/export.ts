// Burst — export. Serializes the scene graph to a standalone SVG string and
// rasterizes that to a PNG data: URL. Both reuse render.ts so exports match
// the on-screen document exactly (minus the selection overlay, which lives
// on a separate <svg>). DOM-typed driver, same posture as render.ts: real
// `dom` lib (tsconfig.drivers.json), zero `any`, BurstDoc/BurstBox imported
// type-only from burst-window.ts.

import { renderDoc } from "./render.ts";
import type { BurstDoc, BurstBox } from "./burst-window.ts";

const SVGNS = "http://www.w3.org/2000/svg";

// Create an SVG surface capability for render.ts functions.
function createSvgSurface() {
  return {
    el(name: string, attrs: Record<string, string | number>) {
      const el = document.createElementNS(SVGNS, name);
      for (const [k, v] of Object.entries(attrs)) {
        if (k.includes("-")) {
          el.setAttribute(k, String(v));
        } else if (k === "href") {
          el.setAttributeNS("http://www.w3.org/1999/xlink", "href", String(v));
        } else {
          el.setAttribute(k, String(v));
        }
      }
      return el;
    },
    createFragment() {
      return document.createDocumentFragment();
    },
  };
}

/** Serialize a document to a standalone, namespaced SVG string. */
export function toSVGString(doc: BurstDoc): string {
  const svg = document.createElementNS(SVGNS, "svg");
  const surface = createSvgSurface();
  renderDoc(svg, doc, surface);
  svg.setAttribute("xmlns", SVGNS);
  svg.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  const body = new XMLSerializer().serializeToString(svg);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

/**
 * Rasterize a sub-region (a slice rect) of the document to a PNG data: URL.
 * Renders the full document once, then crops to the region at `scale`.
 */
export function toPNGRegion(doc: BurstDoc, rect: BurstBox, scale = 1): Promise<string> {
  const svg = toSVGString(doc);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(rect.w * scale));
        canvas.height = Math.max(1, Math.round(rect.h * scale));
        const ctx = canvas.getContext("2d")!;
        // Source rect (in the 1× SVG) → destination canvas (scaled).
        ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

/**
 * Rasterize the document to a PNG data: URL at the given scale (1× / 2×).
 * Draws the serialized SVG through an <img> onto a canvas — the standard
 * SVG→raster path, fully client-side.
 */
export function toPNG(doc: BurstDoc, scale = 1): Promise<string> {
  const svg = toSVGString(doc);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(doc.width * scale));
        canvas.height = Math.max(1, Math.round(doc.height * scale));
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}
