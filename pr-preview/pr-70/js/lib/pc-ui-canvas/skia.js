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

// CSS named colors (Level 1 + 2 + 3 list — the 148 keywords defined
// by the css-color-4 specification). We map name → [r,g,b] integers
// for the table; parseRgbColor adds alpha=1 when matched.
const NAMED_COLORS = {
  aliceblue: [240, 248, 255],
  antiquewhite: [250, 235, 215],
  aqua: [0, 255, 255],
  aquamarine: [127, 255, 212],
  azure: [240, 255, 255],
  beige: [245, 245, 220],
  bisque: [255, 228, 196],
  black: [0, 0, 0],
  blanchedalmond: [255, 235, 205],
  blue: [0, 0, 255],
  blueviolet: [138, 43, 226],
  brown: [165, 42, 42],
  burlywood: [222, 184, 135],
  cadetblue: [95, 158, 160],
  chartreuse: [127, 255, 0],
  chocolate: [210, 105, 30],
  coral: [255, 127, 80],
  cornflowerblue: [100, 149, 237],
  cornsilk: [255, 248, 220],
  crimson: [220, 20, 60],
  cyan: [0, 255, 255],
  darkblue: [0, 0, 139],
  darkcyan: [0, 139, 139],
  darkgoldenrod: [184, 134, 11],
  darkgray: [169, 169, 169],
  darkgreen: [0, 100, 0],
  darkgrey: [169, 169, 169],
  darkkhaki: [189, 183, 107],
  darkmagenta: [139, 0, 139],
  darkolivegreen: [85, 107, 47],
  darkorange: [255, 140, 0],
  darkorchid: [153, 50, 204],
  darkred: [139, 0, 0],
  darksalmon: [233, 150, 122],
  darkseagreen: [143, 188, 143],
  darkslateblue: [72, 61, 139],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  darkturquoise: [0, 206, 209],
  darkviolet: [148, 0, 211],
  deeppink: [255, 20, 147],
  deepskyblue: [0, 191, 255],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  dodgerblue: [30, 144, 255],
  firebrick: [178, 34, 34],
  floralwhite: [255, 250, 240],
  forestgreen: [34, 139, 34],
  fuchsia: [255, 0, 255],
  gainsboro: [220, 220, 220],
  ghostwhite: [248, 248, 255],
  gold: [255, 215, 0],
  goldenrod: [218, 165, 32],
  gray: [128, 128, 128],
  green: [0, 128, 0],
  greenyellow: [173, 255, 47],
  grey: [128, 128, 128],
  honeydew: [240, 255, 240],
  hotpink: [255, 105, 180],
  indianred: [205, 92, 92],
  indigo: [75, 0, 130],
  ivory: [255, 255, 240],
  khaki: [240, 230, 140],
  lavender: [230, 230, 250],
  lavenderblush: [255, 240, 245],
  lawngreen: [124, 252, 0],
  lemonchiffon: [255, 250, 205],
  lightblue: [173, 216, 230],
  lightcoral: [240, 128, 128],
  lightcyan: [224, 255, 255],
  lightgoldenrodyellow: [250, 250, 210],
  lightgray: [211, 211, 211],
  lightgreen: [144, 238, 144],
  lightgrey: [211, 211, 211],
  lightpink: [255, 182, 193],
  lightsalmon: [255, 160, 122],
  lightseagreen: [32, 178, 170],
  lightskyblue: [135, 206, 250],
  lightslategray: [119, 136, 153],
  lightslategrey: [119, 136, 153],
  lightsteelblue: [176, 196, 222],
  lightyellow: [255, 255, 224],
  lime: [0, 255, 0],
  limegreen: [50, 205, 50],
  linen: [250, 240, 230],
  magenta: [255, 0, 255],
  maroon: [128, 0, 0],
  mediumaquamarine: [102, 205, 170],
  mediumblue: [0, 0, 205],
  mediumorchid: [186, 85, 211],
  mediumpurple: [147, 112, 219],
  mediumseagreen: [60, 179, 113],
  mediumslateblue: [123, 104, 238],
  mediumspringgreen: [0, 250, 154],
  mediumturquoise: [72, 209, 204],
  mediumvioletred: [199, 21, 133],
  midnightblue: [25, 25, 112],
  mintcream: [245, 255, 250],
  mistyrose: [255, 228, 225],
  moccasin: [255, 228, 181],
  navajowhite: [255, 222, 173],
  navy: [0, 0, 128],
  oldlace: [253, 245, 230],
  olive: [128, 128, 0],
  olivedrab: [107, 142, 35],
  orange: [255, 165, 0],
  orangered: [255, 69, 0],
  orchid: [218, 112, 214],
  palegoldenrod: [238, 232, 170],
  palegreen: [152, 251, 152],
  paleturquoise: [175, 238, 238],
  palevioletred: [219, 112, 147],
  papayawhip: [255, 239, 213],
  peachpuff: [255, 218, 185],
  peru: [205, 133, 63],
  pink: [255, 192, 203],
  plum: [221, 160, 221],
  powderblue: [176, 224, 230],
  purple: [128, 0, 128],
  rebeccapurple: [102, 51, 153],
  red: [255, 0, 0],
  rosybrown: [188, 143, 143],
  royalblue: [65, 105, 225],
  saddlebrown: [139, 69, 19],
  salmon: [250, 128, 114],
  sandybrown: [244, 164, 96],
  seagreen: [46, 139, 87],
  seashell: [255, 245, 238],
  sienna: [160, 82, 45],
  silver: [192, 192, 192],
  skyblue: [135, 206, 235],
  slateblue: [106, 90, 205],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  snow: [255, 250, 250],
  springgreen: [0, 255, 127],
  steelblue: [70, 130, 180],
  tan: [210, 180, 140],
  teal: [0, 128, 128],
  thistle: [216, 191, 216],
  tomato: [255, 99, 71],
  turquoise: [64, 224, 208],
  violet: [238, 130, 238],
  wheat: [245, 222, 179],
  white: [255, 255, 255],
  whitesmoke: [245, 245, 245],
  yellow: [255, 255, 0],
  yellowgreen: [154, 205, 50],
};

// Parse a CSS color string into [r, g, b, a] floats in [0, 1].
// Supports:
//   "rgb(40 70 140)"           — space-separated, no alpha
//   "rgb(40 70 140 / 0.5)"     — space-separated with slash-alpha
//   "rgba(40, 70, 140, 0.5)"   — comma-legacy form
//   "rgb(40, 70, 140)"
//   "#f2f6fa"                  — 3 or 6-digit hex
//   "#f2f6fac8"                — 8-digit hex (alpha)
//   "transparent"              — [0, 0, 0, 0]
//   "red", "rebeccapurple", …  — the CSS named-color keywords
// Returns null on unrecognized input.
export function parseRgbColor(cssString) {
  if (typeof cssString !== "string") return null;
  const s = cssString.trim();
  if (s === "transparent") return [0, 0, 0, 0];

  // Named CSS color.
  const named = NAMED_COLORS[s.toLowerCase()];
  if (named) return [named[0] / 255, named[1] / 255, named[2] / 255, 1];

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
//
// Two load paths:
//   * Browser — dynamic-import `canvaskit` (mapped by index.html's
//     importmap to the bundled vendor/canvaskit/canvaskit.mjs, which
//     was built with `--target=browser`).
//   * Bun / Node — the browser bundle strips the emscripten Node
//     loader, so a test harness pre-loads canvaskit-wasm from
//     node_modules and assigns it to `globalThis.__pcuiCanvasKit`
//     before importing any pc-ui-canvas module. We honor that
//     injection here.
export function initSkia() {
  if (_ck) return Promise.resolve(_ck);
  if (_initPromise) return _initPromise;
  if (globalThis.__pcuiCanvasKit) {
    _ck = globalThis.__pcuiCanvasKit;
    return Promise.resolve(_ck);
  }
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
  if (_ck) return _ck;
  // Test harness injection path — see initSkia().
  if (globalThis.__pcuiCanvasKit) {
    _ck = globalThis.__pcuiCanvasKit;
    return _ck;
  }
  return null;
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
