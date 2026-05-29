// Skia binding for the pc-ui-canvas backend.
//
// We render via Skia (CanvasKit-wasm in the browser; native Skia on a
// future non-browser backend). All drawing goes through this thin
// abstraction so paint.js doesn't depend on CanvasKit's specific
// shape — when we plug in native Skia, the surface changes here, not
// in paint.js.
//
// Public surface (used by paint.js + define-app.js):
//   initSkia()                — async, returns the CanvasKit instance
//   parseRgbColor(cssString)  — pure: "rgb(40 70 140 / 0.5)" → [r,g,b,a]
//   resolveFontFamily(css)    — pure: "VT323, monospace" → "VT323"
//   loadFont(url)             — async: fetch a .ttf → Typeface
//   getCanvasKit()            — sync accessor (must be after initSkia)
//
// Anything pure lives at the top of this file; the wasm-dependent
// helpers (init, surface creation) are below the fold and not used
// by the unit tests.

let _ck = /** @type {any} */ (null);
let _initPromise = /** @type {Promise<any>|null} */ (null);

// ── Pure helpers (testable without wasm) ──────────────────────────────

// Parse a CSS color string into [r, g, b, a] floats in [0, 1].
// Supports the formats our recipes actually emit (post emotion or
// raw via theme tokens):
//   "rgb(40 70 140)"           — space-separated, no alpha
//   "rgb(40 70 140 / 0.5)"     — space-separated with slash-alpha
//   "rgba(40, 70, 140, 0.5)"   — comma-legacy form
//   "rgb(40, 70, 140)"
//   "#f2f6fa"                  — 3 or 6-digit hex
//   "#f2f6fac8"                — 8-digit hex (alpha)
//   "transparent"              — [0, 0, 0, 0]
// Returns null on unrecognized input.
export function parseRgbColor(cssString) {
  if (typeof cssString !== "string") return null;
  const s = cssString.trim();
  if (s === "transparent") return [0, 0, 0, 0];

  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16) / 255;
      const g = parseInt(hex[1] + hex[1], 16) / 255;
      const b = parseInt(hex[2] + hex[2], 16) / 255;
      return [r, g, b, 1];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
    return null;
  }

  // rgb(...) / rgba(...): grab everything between parens, normalize
  // commas to spaces and slashes to spaces, then pull the numbers.
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (!m) return null;
  const parts = m[1].replace(/[,/]/g, " ").trim().split(/\s+/);
  if (parts.length < 3) return null;
  const r = parseFloat(parts[0]) / 255;
  const g = parseFloat(parts[1]) / 255;
  const b = parseFloat(parts[2]) / 255;
  const a = parts.length >= 4 ? parseFloat(parts[3]) : 1;
  if ([r, g, b, a].some((n) => isNaN(n))) return null;
  return [r, g, b, a];
}

// "VT323, monospace" / "'Bitcount Single Ink', 'VT323', monospace" → first
// real family name (skip quotes; skip generic keywords like
// "monospace"/"sans-serif"/"serif" since CanvasKit needs a concrete
// typeface).
const GENERIC_FAMILIES = new Set([
  "monospace",
  "sans-serif",
  "serif",
  "system-ui",
  "ui-monospace",
  "cursive",
  "fantasy",
]);

export function resolveFontFamily(cssString) {
  if (typeof cssString !== "string") return null;
  for (const raw of cssString.split(",")) {
    const name = raw.trim().replace(/^['"]|['"]$/g, "");
    if (!name) continue;
    if (GENERIC_FAMILIES.has(name.toLowerCase())) continue;
    return name;
  }
  return null;
}

// ── Wasm-dependent helpers ────────────────────────────────────────────

// Lazily initialize CanvasKit. Returns the same instance on repeat
// calls; deduplicates concurrent first-call races.
export function initSkia() {
  if (_ck) return Promise.resolve(_ck);
  if (_initPromise) return _initPromise;
  _initPromise = (async () => {
    const CanvasKitInit = (await import("canvaskit")).default;
    _ck = await CanvasKitInit({
      // The wasm file lives next to the bundled loader. Tell CanvasKit
      // where to fetch it.
      locateFile: (file) => {
        if (file === "canvaskit.wasm") return "./vendor/canvaskit/canvaskit.wasm";
        return file;
      },
    });
    return _ck;
  })();
  return _initPromise;
}

export function getCanvasKit() {
  return _ck;
}

// Module-level font registry. Treated as a global font book the way a
// browser treats system fonts + @font-face declarations: any node in
// any window can resolve `font-family: "VT323"` against the same map.
// Layout (yoga measure functions) and paint both read it; defineApp's
// font init writes to it.
//
//   fontFamily → Typeface
const fontRegistry = new Map();

export function getTypeface(family) {
  return family ? fontRegistry.get(family) || null : null;
}

// Build a CanvasKit Font for (family, size). Returns null if Skia
// isn't ready yet (layout/paint should bail in that case). The
// Typeface arg is nullable — passing null gives CanvasKit's default
// face (handy fallback when a font hasn't loaded yet).
export function getFont(family, size) {
  const ck = getCanvasKit();
  if (!ck) return null;
  const tf = getTypeface(family);
  return new ck.Font(tf || null, size);
}

// Fetch a .ttf URL and register the Typeface under `family`. Idempotent
// per (family, url). Returns the Typeface (or null on parse failure).
export async function loadFont(family, url) {
  const existing = fontRegistry.get(family);
  if (existing) return existing;
  const ck = await initSkia();
  const buf = await fetch(url).then((r) => r.arrayBuffer());
  // canvaskit-wasm exposes Typeface.MakeFreeTypeFaceFromData (the
  // FreeType-backed face builder; older versions called this MakeFromData).
  const tf = ck.Typeface.MakeFreeTypeFaceFromData(buf);
  if (tf) fontRegistry.set(family, tf);
  return tf;
}
