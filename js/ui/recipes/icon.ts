// Icon name → URL / class resolver. Shared between pc-ui-dom (renders
// the icon as a mask-image span and tints it via currentColor) and
// pc-ui-canvas (fetches the SVG via the URL returned here).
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
//
// Carried from branch claude/jolly-sagan-aH8AO
// (js/lib/pc-ui-recipes/icon.js), ported to TS. Only the PURE resolvers
// (resolveIconUrl / resolveIconClass) live here — they're plain string
// helpers that produce no DOM. The DOM-stamping helpers from the v1 file
// (applyIconMaskStyle / createIconSpan) touch `document` / Element and
// so cannot live under js/lib/pc-ui/** (DOM-banned sandbox realm); they
// belong on the host DOM seam (pc-ui-dom) when icon painting is wired.

const DEFAULT_BASE = "img/icons";
const DEFAULT_SET = "pixelarticons";

export interface ResolveIconOpts {
  iconBase?: string;
}

// Aliases for class-name → "set/basename" pairs where the bare basename
// doesn't live under the default `pixelarticons/` set. These used to be
// captured by per-class rules in css/icons.css; with that file gone, the
// resolver itself knows the mapping. Keys are the bare basename (no
// `px-` prefix). Values are `set/file` (no `.svg`). Add new entries here
// when introducing an icon that doesn't follow `pixelarticons/<name>`.
const ALIASES: Record<string, string> = {
  "add-col": "pixelarticons/v1/add-col",
  "add-row": "pixelarticons/v1/add-row",
  alien: "pc/alien",
  asteroid: "pc/asteroid",
  "bold-solid": "hackernoon/solid/bold-solid",
  bomb: "noun-project/8-bit-bomb",
  cat: "noun-project/cat",
  "cat-pixel": "noun-project/cat-pixel",
  checklist: "pixelarticons/v1/checklist",
  command: "hackernoon/solid/command-solid",
  cursor: "pixelarticons/cursor-minimal",
  "delete-col": "pc/delete-col",
  "delete-row": "pc/delete-row",
  dollar: "pixelarticons/v1/dollar",
  edit: "pixelarticons/magic-edit",
  egg: "noun-project/pixel-pet",
  eject: "pc/eject",
  "enter-key": "pixelarticons/corner-down-left",
  ghost: "noun-project/ghost",
  github: "hackernoon/brands/github",
  "grid-2x2": "pixelarticons/grid-2x2-2",
  gun: "noun-project/gun",
  handshake: "hackernoon/regular/handshake",
  indent: "hackernoon/regular/indent",
  "italics-solid": "hackernoon/solid/italics-solid",
  lime: "pc/lime",
  linkedin: "hackernoon/brands/linkedin",
  "list-box": "pixelarticons/list-box-sharp",
  media: "hackernoon/purcats/media",
  "more-h": "pixelarticons/more-horizontal",
  next: "pixelarticons/v1/next",
  "numbered-list": "hackernoon/regular/numbered-list",
  outdent: "hackernoon/regular/outdent",
  pager: "pc/pager",
  "paint-brush": "hackernoon/regular/paint-brush",
  "paint-eraser": "pc/paint-eraser",
  "paint-eyedropper": "pc/paint-eyedropper",
  "paint-line": "pc/paint-line",
  "fill-half": "pixelarticons/v1/fill-half",
  pause: "pixelarticons/v1/pause",
  "pause-solid": "hackernoon/solid/pause-solid",
  pencil: "noun-project/pencil",
  "pencil-hn": "hackernoon/regular/pencil",
  percent: "pixelarticons/v1/percent",
  "play-solid": "pc/play-solid",
  prev: "pixelarticons/v1/prev",
  "radio-on": "pc/radio-on",
  robot: "noun-project/robot",
  "settings-cog": "pixelarticons/settings-2",
  share: "hackernoon/regular/share",
  "shuffle-hn": "hackernoon/regular/shuffle",
  sidebar: "pixelarticons/v1/layout-sidebar-left",
  spade: "noun-project/spade",
  spiral: "noun-project/spiral",
  "star-solid": "hackernoon/solid/star-solid",
  stop: "pc/stop",
  "strike-solid": "hackernoon/solid/strike-through-solid",
  "text-box": "pixelarticons/text-cursor-input",
  toolcase: "pixelarticons/tool-case-sharp",
  trash: "hackernoon/regular/trash",
  "trash-filled": "hackernoon/solid/trash-solid",
  twitter: "hackernoon/brands/twitter",
  "underline-solid": "hackernoon/solid/underline-solid",
  "video-np": "noun-project/video",
  volleyball: "noun-project/volleyball",
  "volume-x": "pixelarticons/v1/volume-x",
};

// Names v1's css/icons.css deliberately leaves WITHOUT a `--icon` rule, so
// `.px-icon.px-<name>` resolves `mask: var(--icon)` to nothing → the empty
// mask paints the full currentColor box, i.e. a SOLID square. `px-file` is the
// canonical case (used as the generic file glyph + DocumentWindow title icon).
// Returning `null` here makes the Icon widget emit no mask → the same solid
// square v1 renders. Keep bare basenames (no `px-` prefix).
const UNMASKED = new Set<string>(["file"]);

function isUrlish(s: string): boolean {
  return /^(\.{1,2}\/|\/|https?:|data:)/.test(s);
}

export function resolveIconUrl(name: unknown, opts: ResolveIconOpts = {}): string | null {
  if (typeof name !== "string" || name.length === 0) return null;
  if (isUrlish(name)) return name;

  const base = opts.iconBase ?? DEFAULT_BASE;

  // "set:name" → split. The set may itself contain "/" (hackernoon/regular).
  const colonIdx = name.indexOf(":");
  let file: string;
  if (colonIdx >= 0) {
    const set = name.slice(0, colonIdx);
    file = name.slice(colonIdx + 1);
    if (file.startsWith("px-")) file = file.slice(3);
    if (!file) return null;
    return `${base}/${set}/${file}.svg`;
  }
  // Bare name. Strip the `px-` prefix our class names use.
  file = name;
  if (file.startsWith("px-")) file = file.slice(3);
  if (!file) return null;
  // Names v1 leaves unmasked (no `--icon`) → no URL → solid-square fallback.
  if (UNMASKED.has(file)) return null;
  // Alias lookup for class names whose URL doesn't follow the default
  // pixelarticons/<name>.svg shape (the 60 or so entries that used to
  // live as `--icon` overrides in css/icons.css).
  const aliased = ALIASES[file];
  if (aliased) return `${base}/${aliased}.svg`;
  return `${base}/${DEFAULT_SET}/${file}.svg`;
}

// Inverse helper retained for callers that still want the bare
// `px-<basename>` token (e.g. for grouping/data attributes). With
// css/icons.css deleted the class no longer maps to a URL — the host
// DOM seam paints the icon as a mask-image from resolveIconUrl().
export function resolveIconClass(name: unknown): string | null {
  if (typeof name !== "string" || name.length === 0) return null;
  if (isUrlish(name)) return null;
  // Drop any set prefix; the token namespace is flat.
  const colonIdx = name.indexOf(":");
  const bare = colonIdx >= 0 ? name.slice(colonIdx + 1) : name;
  if (bare.startsWith("px-")) return bare;
  return `px-${bare}`;
}
