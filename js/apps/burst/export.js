// Burst — export. Serializes the scene graph to a standalone SVG string and
// rasterizes that to a PNG data: URL. Both reuse render.js so exports match
// the on-screen document exactly (minus the selection overlay, which lives
// on a separate <svg>). DOM-bound.

import { renderDoc } from "./render.js";

const SVGNS = "http://www.w3.org/2000/svg";

/** Serialize a document to a standalone, namespaced SVG string. */
export function toSVGString(doc) {
  const svg = document.createElementNS(SVGNS, "svg");
  renderDoc(svg, doc);
  svg.setAttribute("xmlns", SVGNS);
  svg.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  const body = new XMLSerializer().serializeToString(svg);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

/**
 * Rasterize the document to a PNG data: URL at the given scale (1× / 2×).
 * Draws the serialized SVG through an <img> onto a canvas — the standard
 * SVG→raster path, fully client-side.
 */
/**
 * Rasterize a sub-region (a slice rect) of the document to a PNG data: URL.
 * Renders the full document once, then crops to the region at `scale`.
 */
export function toPNGRegion(doc, rect, scale = 1) {
  const svg = toSVGString(doc);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(rect.w * scale));
        canvas.height = Math.max(1, Math.round(rect.h * scale));
        const ctx = canvas.getContext("2d");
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

export function toPNG(doc, scale = 1) {
  const svg = toSVGString(doc);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(doc.width * scale));
        canvas.height = Math.max(1, Math.round(doc.height * scale));
        const ctx = canvas.getContext("2d");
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
