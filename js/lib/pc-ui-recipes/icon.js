// Icon name → URL resolver. Shared between pc-ui-dom (renders as
// `<span class="px-icon px-<name>">` and lets css/icons.css pick the
// URL) and pc-ui-canvas (fetches the SVG via the URL returned here).
//
// Conventions match the css/icons.css naming scheme (see CLAUDE.md
// "Icons"): the primary set is pixelarticons; alternative sets get a
// `set:` prefix on the name.
//
//   resolveIconUrl("close")                    → img/icons/pixelarticons/close.svg
//   resolveIconUrl("px-close")                 → same (px- prefix stripped)
//   resolveIconUrl("hackernoon/regular:shuffle")
//                                              → img/icons/hackernoon/regular/shuffle.svg
//   resolveIconUrl("pc:play-solid")            → img/icons/pc/play-solid.svg
//   resolveIconUrl("./img/icons/foo.svg")      → returned as-is (URL escape hatch)
//   resolveIconUrl("/abs/path.svg")            → returned as-is
//   resolveIconUrl("https://…/foo.svg")        → returned as-is
//
// The default `iconBase` is "img/icons" (relative) so the URL works
// from both the prod root and PR-preview subpath. Override the base
// to point at a CDN / alternate root if ever needed.

const DEFAULT_BASE = "img/icons";
const DEFAULT_SET = "pixelarticons";

function isUrlish(s) {
  return /^(\.{1,2}\/|\/|https?:|data:)/.test(s);
}

export function resolveIconUrl(name, opts = {}) {
  if (typeof name !== "string" || name.length === 0) return null;
  if (isUrlish(name)) return name;

  const base = opts.iconBase ?? DEFAULT_BASE;

  // "set:name" → split. The set may itself contain "/" (hackernoon/regular).
  const colonIdx = name.indexOf(":");
  let set, file;
  if (colonIdx >= 0) {
    set = name.slice(0, colonIdx);
    file = name.slice(colonIdx + 1);
  } else {
    set = DEFAULT_SET;
    file = name;
  }
  // Strip the `px-` prefix our class names use, so apps can pass either
  // the bare basename or the CSS class name interchangeably.
  if (file.startsWith("px-")) file = file.slice(3);
  if (!file) return null;
  return `${base}/${set}/${file}.svg`;
}

// Inverse helper used by the DOM backend: name → the `px-<class>` token
// that pairs with `.px-icon` in css/icons.css. The class set is hand
// curated (one line per icon there) — so this just hands back the
// `px-` form for the bare-name case and lets the css side do the
// URL→fill mapping. Returns null when the input is already a URL
// (the DOM backend falls back to a raster <img> in that case).
export function resolveIconClass(name) {
  if (typeof name !== "string" || name.length === 0) return null;
  if (isUrlish(name)) return null;
  // Drop any set prefix; the class names in css/icons.css don't carry one.
  const colonIdx = name.indexOf(":");
  const bare = colonIdx >= 0 ? name.slice(colonIdx + 1) : name;
  if (bare.startsWith("px-")) return bare;
  return `px-${bare}`;
}
