// Quick Look — a transient HUD that previews a VFS entry's contents
// without opening its parent app. Triggered by Space on a selected
// icon (Filer / Desktop) or via the right-click menu.
//
// Single global instance: opening Quick Look for entry B while it's
// already up showing entry A swaps the contents in place. The user
// can keep arrow-navigating the underlying grid; each new selection
// repaints the panel.
//
// Dismiss: Space, Escape, or click on the dimmed backdrop (anywhere
// outside the panel).
//
// Renderers are per-type and resolve lazily (readById for docs/images,
// fetch() for pages, vfsList for folders). Generic `file` entries are
// identified by content with libmagic (type-detect.js) — text and raster
// images preview inline, everything else shows the real `file`-style
// description card. Types with nothing to show fall back to "No preview".
//
// ── Toolkit widgets via memoized dynamic import (boot-graph discipline) ──
// This module is statically imported by js/desktop/index.js, which sits in
// main.js's pre-swControlled static graph — so it must stay plain .js and
// must NEVER statically import a `.ts` file (the very first uncontrolled
// page load can't parse raw TypeScript; see js/path-bar.js / js/file-picker.js
// for the identical idiom). sdk/gui/toolkit.ts, sdk/gui/surface.ts, and
// js/app-styles.js are loaded lazily inside loadEngine() instead, cached
// after first resolution so every call after the very first is instant.
//
// The HUD builds its chrome from toolkit widgets and composes through the
// widget handle (`.style()` for ad-hoc properties with no fluent setter —
// custom `--yore-glyph-*` vars, `overflow`, the checkerboard background —
// `.child()` for appends). It reaches a widget's `.el` in only three
// deliberate spots, all genuine boundaries: the Surface host (`se`) it
// attaches its own shadow root to + hit-tests backdrop clicks against, the
// `shadow.appendChild(panel.el)` mount of the panel INTO that shadow root, and
// `glyphBox.el` handed to `paintGlyph` (a raw-element DOM service).
//
// ── The Surface + shadow + layered-base cascade ──
// A body-mounted floater built from toolkit widgets loses the cascade
// unless its content lives in a shadow root with layeredBaseSheets()
// adopted (see sdk/gui/surface.ts's header comment) — otherwise unlayered
// base.css beats the toolkit's @layer-wrapped widget state classes. This
// mirrors openPopover() in sdk/gui/surface.ts: a Surface host, stamped
// `yore-popup` (the hit-test contract — a click on the panel must not read
// as "clicked outside" and deactivate the window underneath), with its OWN
// shadow root adopting layeredBaseSheets(). Unlike a popover, the Surface
// here doubles as the dimmed, full-viewport backdrop (flex-centering its
// shadow content) rather than a small anchored bubble.

import { readById, readBlob, readURL, list as vfsList, resolveAlias } from "./vfs/index.ts";
import { paintGlyph, glyphForEntry, upgradeGlyphWhenDetected } from "./icon-glyph.ts";
// Type-only (erased at compile time — no runtime toolkit import, so the
// lazy-load boot-graph note above still holds): the render widgets are Widget
// instances, so setBodyContent can append them through the handle.
import type { Widget } from "../sdk/gui/toolkit.ts";
import { detectEntry, type Detection } from "./type-detect.ts";
import { pushHandler } from "./keyboard.ts";
import { SCROLLBAR_CSS } from "./base-sheet.ts";

// The slice of a VFS entry Quick Look reads (structural — entries come from
// stat/list/desktop items with looser shapes than any single record type).
type QlEntry = {
  type?: string;
  id?: string;
  path?: string | null;
  name?: string;
  label?: unknown;
  icon?: unknown;
  target?: string;
  artist?: unknown;
  duration?: unknown;
  size?: number;
  file?: string;
};

// What libmagic detection hands back (js/type-detect.ts's Detection).
type QlDetection = Detection;

// A mounted body widget — every renderer returns one of these (toolkit
// widgets satisfy it structurally).
type QlWidget = Widget;

type Engine = Awaited<ReturnType<typeof loadEngine>>;
type Shell = {
  surface: InstanceType<Engine["Surface"]>;
  panel: InstanceType<Engine["Box"]>;
  glyphBox: InstanceType<Engine["Box"]>;
  title: InstanceType<Engine["Box"]>;
  sub: InstanceType<Engine["Box"]>;
  body: InstanceType<Engine["Box"]>;
  bodyContent: QlWidget | null;
};

// keyboard.ts's pushHandler signature is over-inferred from its many call
// sites — retype it structurally at the import seam.
const pushKeyHandler = pushHandler as unknown as (
  name: string,
  handler: (e: KeyboardEvent) => boolean,
) => () => void;

// The one CSS-only thing inline styles can't express — the dark-mode
// backdrop tint. Adopted via Surface.rootCss (a Widget escape hatch; see
// gui-apps.md — this module sits outside js/apps/**, so the toolkit-purity
// gate banning app-side rootCss doesn't apply here) onto `document` (a
// Surface lives in light DOM, not inside a shadow root, so rootCss's
// "adopt into the containing root" falls back to document — same posture
// as any other system-window global rule per CLAUDE.md's App isolation
// section).
const BACKDROP_CSS = `
.yore-ql-backdrop { background: rgb(0 0 0 / 0.18); }
@media (prefers-color-scheme: dark) {
  .yore-ql-backdrop { background: rgb(0 0 0 / 0.45); }
}
`;

const TEXT_PREVIEW_BYTES = 64 * 1024;

let sessionToken = 0;
let shell: Shell | null = null; // { surface, panel, glyphBox, title, sub, body, bodyContent }
let shellPromise: Promise<Shell> | null = null; // in-flight/most-recent shell build, guards concurrent double-mount
let currentEntry: QlEntry | null = null;
let keyOff: (() => void) | null = null;

export function isQuickLookOpen() {
  return !!shell;
}

export function closeQuickLook() {
  if (!shell) return;
  const s = shell;
  shell = null;
  shellPromise = null;
  currentEntry = null;
  sessionToken++;
  keyOff?.();
  keyOff = null;
  // Fade the whole backdrop (panel + dim) out, then tear down — mirrors the
  // classic .yore-ql-backdrop.closing 120ms fade-out.
  void s.surface.exit({ opacity: "0" }, 120).then(() => teardownShell(s));
}

// Open (or repaint) Quick Look for `entry`. Re-uses the existing panel
// when one is up — the body is rebuilt against the new entry without
// re-running the open animation, which keeps arrow-key flipping snappy.
export async function openQuickLook(entry: QlEntry) {
  if (!entry) return;
  currentEntry = entry;
  const myToken = sessionToken;
  const tk = await loadEngine();
  if (sessionToken !== myToken || currentEntry !== entry) return;

  if (!shellPromise) shellPromise = buildShell(tk);
  const s = await shellPromise;
  if (sessionToken !== myToken) {
    // Closed while the shell was still mounting — tear the orphan down
    // instead of leaving an unowned Surface attached to the page.
    teardownShell(s);
    return;
  }
  if (!shell) {
    shell = s;
    keyOff = pushKeyHandler("quick-look", (e) => {
      if (e.key === "Escape" || e.key === " " || e.code === "Space") {
        closeQuickLook();
        return true;
      }
      return false;
    });
    // Open animation runs once — the backdrop fades in (120ms), the panel
    // pops in (140ms, scale + fade) — matching the classic keyframes.
    s.surface.enter({ opacity: "0" }, 120);
    s.panel.enter({ opacity: "0", transform: "scale(0.96)" }, 140);
  }

  if (currentEntry === entry) paintHeader(s, entry);
  await swapBody(s, entry, tk);
}

export function toggleQuickLook(entry: QlEntry) {
  if (
    shell &&
    entry &&
    currentEntry &&
    (entry.id ? entry.id === currentEntry.id : entry.path === currentEntry.path)
  ) {
    closeQuickLook();
    return;
  }
  openQuickLook(entry);
}

function teardownShell(s: Shell) {
  s.bodyContent?.dispose();
  s.surface.dispose();
}

// ── Engine loading (memoized dynamic import) ────────────────────────────

let enginePromise: ReturnType<typeof buildEnginePromise> | null = null;
function loadEngine() {
  return (enginePromise ??= buildEnginePromise());
}
function buildEnginePromise() {
  return Promise.all([
    import("../sdk/gui/toolkit.ts"),
    import("../sdk/gui/surface.ts"),
    import("./app-styles.ts"),
    // Side-effect only: registers the toolkit's Glyph-widget icon provider
    // (setGlyphProvider → paintGlyph). Without this, a Glyph widget built
    // before any toolkit app window has ever mounted would silently paint
    // nothing — Quick Look can be the very first toolkit surface to open.
    import("./gui-app.ts"),
  ]).then(([tk, surfaceMod, stylesMod]) => ({
    Box: tk.Box,
    Img: tk.Img,
    Glyph: tk.Glyph,
    ContentFrame: tk.ContentFrame,
    accent: tk.accent,
    fg: tk.fg,
    danger: tk.danger,
    bgWindow: tk.bgWindow,
    Surface: surfaceMod.Surface,
    layeredBaseSheets: stylesMod.layeredBaseSheets,
  }));
}

// ── Shell (Surface + panel chrome) ──────────────────────────────────────

async function buildShell(tk: Engine): Promise<Shell> {
  const { Box, Surface, layeredBaseSheets, accent, fg, bgWindow } = tk;

  const surface = new Surface();
  surface.cls("yore-popup"); // hit-test contract — see sdk/gui/menu.ts's header
  surface.cls("yore-ql-backdrop");
  surface.band("modal");
  surface.style("inset", "0");
  surface.style("display", "flex");
  surface.style("align-items", "center");
  surface.style("justify-content", "center");
  // Boundary: this module IS a floating-layer host — it attaches its OWN shadow
  // root to the Surface element and hit-tests backdrop clicks against it.
  const se = surface.el;
  surface.rootCss(BACKDROP_CSS);
  surface.mountToBody();
  // Dismiss on a click landing directly on the dimmed backdrop (the host's
  // own painted area) — not inside the panel, which is shadow content.
  se.addEventListener("pointerdown", (e) => {
    if (e.target === se) closeQuickLook();
  });

  const shadow = se.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = await layeredBaseSheets();

  const panel = new Box().flexCol();
  panel.bg(bgWindow());
  panel.color(fg());
  panel.w("min(720px, 80vw)");
  panel.maxH("78vh");
  panel.style("border", `2px solid ${accent()}`);
  panel.style("box-shadow", `0 24px 64px rgb(0 0 0 / 0.25), 8px 8px 0 ${accent(0.18)}`);

  // Structural rules come from .yore-glyph in base.css — only size vars are
  // tuned here (full-bleed 28px icon, larger overlay at -3px), matching the
  // retired css/yore-quick-look.css's `.yore-ql-glyph` block.
  const glyphBox = new Box().cls("yore-glyph");
  glyphBox.style("--yore-glyph-icon", "28px");
  glyphBox.style("--yore-glyph-overlay", "14px");
  glyphBox.style("--yore-glyph-overlay-offset", "-3px");
  glyphBox.style("--yore-glyph-accent", "1");

  const title = new Box().size(18).color(fg()).ellipsis();
  title.lineHeight(1.1);
  const sub = new Box().size(13).color(fg(0.6)).ellipsis();
  sub.lineHeight(1.1);
  const titleWrap = new Box().flexCol();
  titleWrap.minW(0);
  titleWrap.grow(1);
  titleWrap.children([title, sub]);

  const header = new Box().flexRow().gap(10).padX(12).padY(10).flexNone();
  header.borderBottom(accent(0.4));
  header.bg(accent(0.08));
  header.children([glyphBox, titleWrap]);

  // growAuto() (flex-basis: auto), not grow() (flex-basis: 0 — a DEFINITE
  // zero basis): the panel has no fixed height (only a max-height cap), so
  // its main size is indefinite. A percentage/auto flex-basis falls back to
  // content-based sizing in that case (CSS Flexbox §9.2.3); a definite 0
  // basis does not, and body would clip to its own min-height (120px)
  // instead of growing to fit a taller min-height child (e.g. the folder/
  // detect-card wraps), overflowing silently. growAuto() still shrinks
  // (flex-shrink:1) when the panel hits its max-height cap on tall content.
  const body = new Box().p(14).growAuto().minH(120).size(16);
  body.style("overflow", "auto");

  panel.children([header, body]);
  // Boundary: mount the panel INTO the surface's own shadow root.
  shadow.appendChild(panel.el);
  surface.own(() => panel.dispose());

  return { surface, panel, glyphBox, title, sub, body, bodyContent: null };
}

function paintHeader(s: Shell, entry: QlEntry) {
  // Boundary: paintGlyph / upgradeGlyphWhenDetected are raw-element DOM
  // services — the glyph box is painted through its element.
  const ge = s.glyphBox.el;
  while (ge.firstChild) ge.removeChild(ge.firstChild);
  if (!paintGlyph(ge, glyphForEntry(entry))) {
    // Last-resort generic icon
    paintGlyph(ge, "px-file");
  }
  // Generic files upgrade to their libmagic-detected family icon (cached,
  // so this resolves instantly when the body renderer already detected).
  upgradeGlyphWhenDetected(ge, entry);
  s.title.text((entry.label as string | undefined) || entry.name || "");
  s.sub.text(subtitleFor(entry));
}

function subtitleFor(entry: QlEntry) {
  if (!entry) return "";
  if (entry.type === "folder") return entry.path || "Folder";
  if (entry.type === "alias") return "Alias → " + (entry.target || "?");
  if (entry.type === "shortcut") return "Shortcut → " + (entry.target || "?");
  if (entry.type === "music")
    return [
      entry.artist as string | undefined,
      formatDuration(entry.duration as number | undefined),
    ]
      .filter(Boolean)
      .join(" · ");
  if (entry.type === "app" || entry.type === "game") return "Application";
  if (entry.type === "wallpaper") return "Wallpaper";
  if (entry.type === "saver") return "Screen Saver";
  if (entry.type === "webpage") return "Webpage";
  if (entry.type === "page") return "Page";
  if (entry.type === "image") return "Image";
  return entry.type || "";
}

function formatDuration(ms: number | undefined) {
  if (!ms || !Number.isFinite(ms)) return "";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = String(s % 60).padStart(2, "0");
  return `${m}:${sec}`;
}

// Byte size of a record body. Notes documents store text (1 byte per
// char for ASCII; we approximate with UTF-8 byte length). Paint stores
// a data URL, where the post-comma base64 payload's byte length is
// 0.75 × the base64 string length — that's the actual decoded image
// size, not the data-URL string length, which is what the user expects
// to see for "file size".
function byteSize(body: string) {
  if (typeof body !== "string") return 0;
  if (body.startsWith("data:")) {
    const comma = body.indexOf(",");
    if (comma >= 0) {
      const data = body.slice(comma + 1);
      // base64 → bytes (approx; trailing '=' padding subtracts up to 2)
      const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
      return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
    }
  }
  // UTF-8 byte length without instantiating a Blob.
  return new TextEncoder().encode(body).length;
}

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

// ── Body swap (in place, with a stale-render guard) ─────────────────────

async function swapBody(s: Shell, entry: QlEntry, tk: Engine) {
  setBodyContent(s, buildLoadingPlaceholder(tk));
  const startedFor = entry;
  try {
    const widget = await renderForEntry(entry, tk);
    if (currentEntry !== startedFor || shell !== s) return;
    setBodyContent(s, widget);
  } catch (err) {
    if (currentEntry !== startedFor || shell !== s) return;
    setBodyContent(s, buildErrorWidget(err, tk));
  }
}

function setBodyContent(s: Shell, widget: QlWidget) {
  s.bodyContent?.dispose();
  s.body.child(widget);
  s.bodyContent = widget;
}

function buildLoadingPlaceholder(tk: Engine) {
  const { Box, fg } = tk;
  return new Box().align("center").color(fg(0.4)).p(32).size(24).text("…");
}

function buildErrorWidget(err: unknown, tk: Engine) {
  const { Box, danger } = tk;
  const msg = (err as { message?: string } | null | undefined)?.message || String(err);
  return new Box()
    .p(12)
    .color(danger())
    .text("Preview unavailable: " + msg);
}

function buildEmptyBox(tk: Engine, text: string) {
  const { Box, fg } = tk;
  return new Box().align("center").color(fg(0.5)).p(32).italic().text(text);
}

function buildDocBox(tk: Engine, text: string) {
  const { Box, fg } = tk;
  const box = new Box();
  box.whiteSpace("pre-wrap");
  box.wordBreak("break-word");
  box.lineHeight(1.4);
  box.color(fg(0.9));
  box.maxH("60vh");
  box.text(text);
  return box;
}

const MONO_FONT = "'Geist Mono', 'VT323', monospace";

function buildMetaLine(tk: Engine, text: string) {
  const { Box, fg } = tk;
  const meta = new Box();
  meta.style("align-self", "flex-end");
  meta.size(13);
  meta.color(fg(0.55));
  meta.font(MONO_FONT);
  meta.text(text);
  return meta;
}

function checkerboardBg(accent: Engine["accent"]) {
  const c = accent(0.06);
  return (
    `linear-gradient(45deg, ${c} 25%, transparent 25%) 0 0 / 16px 16px,` +
    `linear-gradient(-45deg, ${c} 25%, transparent 25%) 0 8px / 16px 16px,` +
    `linear-gradient(45deg, transparent 75%, ${c} 75%) 8px -8px / 16px 16px,` +
    `linear-gradient(-45deg, transparent 75%, ${c} 75%) 8px 0 / 16px 16px`
  );
}

function buildPreviewImg(tk: Engine, url: string) {
  const { Img, accent } = tk;
  const img = new Img().src(url);
  // Img defaults to fill() (width/height 100%) — override back to the
  // classic "natural size, capped" shape (no forced stretch).
  img.style("width", "auto");
  img.style("height", "auto");
  img.style("max-width", "100%");
  img.style("max-height", "60vh");
  img.style("background", checkerboardBg(accent));
  return img;
}

// ── Per-type renderers ───────────────────────────────────────────────

async function renderForEntry(entry: QlEntry, tk: Engine): Promise<QlWidget> {
  switch (entry.type) {
    case "page":
      return renderDoc(entry, tk);
    case "image":
      return renderImage(entry, tk);
    case "webpage":
      return renderPage(entry, tk);
    case "folder":
      return renderFolder(entry, tk);
    case "alias":
      return renderAlias(entry, tk);
    case "file":
      return renderDetected(entry, tk);
    default:
      return renderNoPreview(tk);
  }
}

// Generic `file` records carry no preview-able type of their own — identify
// the real content with libmagic (type-detect.js) and preview what we can:
// raster images inline, text-ish content as a doc, everything else as a
// metadata card with the real `file`-style description. Detection works on
// any backing, including read-only mounts.
async function renderDetected(entry: QlEntry, tk: Engine) {
  const det = await detectEntry(entry).catch(() => null);
  if (!det) return renderNoPreview(tk);
  if (det.kind === "image" && det.mime !== "image/svg+xml")
    return renderDetectedImage(entry, det, tk);
  if (det.mime.startsWith("text/") || det.mime === "application/json") {
    return renderDetectedText(entry, det, tk);
  }
  return renderDetectionCard(entry, det, tk);
}

// Meta line above a detected preview: the libmagic description + size.
function detectionMeta(entry: QlEntry, det: QlDetection, tk: Engine) {
  return buildMetaLine(
    tk,
    [det.description, entry.size ? formatSize(entry.size) : ""].filter(Boolean).join(" · "),
  );
}

async function renderDetectedImage(entry: QlEntry, det: QlDetection, tk: Engine) {
  const { Box } = tk;
  const wrap = new Box().flexCol().gap(8);
  wrap.child(detectionMeta(entry, det, tk));
  const box = new Box().flexRow().justify("center").minH(200);
  box.child(buildPreviewImg(tk, await readURL(entry.path as string)));
  wrap.child(box);
  return wrap;
}

async function renderDetectedText(entry: QlEntry, det: QlDetection, tk: Engine) {
  const { Box } = tk;
  const blob = await readBlob(entry.path as string);
  const text = await blob.slice(0, TEXT_PREVIEW_BYTES).text();
  const wrap = new Box().flexCol().gap(8);
  wrap.child(detectionMeta(entry, det, tk));
  wrap.child(buildDocBox(tk, blob.size > TEXT_PREVIEW_BYTES ? text + "\n…" : text));
  return wrap;
}

// No inline preview for this content — show what libmagic learned instead of
// a bare "No preview": the human description plus the mime + size line.
function renderDetectionCard(entry: QlEntry, det: QlDetection, tk: Engine) {
  const { Box, Glyph, fg } = tk;
  const wrap = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(8)
    .minH(160)
    .align("center")
    .p(16);
  if (det.icon) {
    const glyph = new Glyph(det.icon).cls("yore-glyph");
    glyph.style("--yore-glyph-icon", "40px");
    glyph.style("--yore-glyph-accent", "1");
    wrap.child(glyph);
  }
  const desc = new Box().size(18).color(fg(0.9)).maxW("60ch");
  desc.wordBreak("break-word");
  desc.text(det.description);
  wrap.child(desc);
  wrap.child(
    buildMetaLine(
      tk,
      [det.mime, entry.size ? formatSize(entry.size) : ""].filter(Boolean).join(" · "),
    ),
  );
  return wrap;
}

// "No preview" — shown for any entry without a real preview renderer
// (music, apps, wallpapers, savers, broken aliases, unknown types). The
// header already carries name + icon + subtitle, so the body just needs a
// single muted line.
function renderNoPreview(tk: Engine) {
  const { Box, fg } = tk;
  return new Box()
    .flexRow()
    .justify("center")
    .minH(120)
    .color(fg(0.45))
    .size(18)
    .italic()
    .text("No preview");
}

async function renderDoc(entry: QlEntry, tk: Engine) {
  const { Box } = tk;
  const rec = entry.id ? await readById(entry.id).catch(() => null) : null;
  const body = rec?.body || "";
  const wrap = new Box().flexCol().gap(8);
  wrap.child(buildMetaLine(tk, formatSize(byteSize(body))));
  if (!body.trim()) {
    wrap.child(buildEmptyBox(tk, "(empty document)"));
  } else {
    // Plain-text preview. Notes is a textarea app — no rich content —
    // so textContent + pre-wrap matches what the user sees inside the
    // editor.
    wrap.child(buildDocBox(tk, body));
  }
  return wrap;
}

async function renderImage(entry: QlEntry, tk: Engine) {
  const { Box } = tk;
  const rec = entry.id ? await readById(entry.id).catch(() => null) : null;
  const body = rec?.body || "";
  const wrap = new Box().flexCol().gap(8);
  if (!body) {
    wrap.child(buildEmptyBox(tk, "(no image data)"));
    return wrap;
  }
  wrap.child(buildMetaLine(tk, formatSize(byteSize(body))));
  const box = new Box().flexRow().justify("center").minH(200);
  box.child(buildPreviewImg(tk, body));
  wrap.child(box);
  return wrap;
}

// Inject the token stylesheet + custom-scrollbar rules into a glimpsed .html
// page's <head> so it renders with the desktop scrollbar. tokens.css needs a
// relative href resolved against the page (the srcdoc iframe has no
// <base>), same as wrapMarkdownHtml; the scrollbar rules are embedded
// inline instead of linked — css/scrollbar.css no longer exists as a
// fetchable file (js/base-sheet.js's SCROLLBAR_CSS is the sole surviving
// copy, shared with wrapMarkdownHtml/surf's messageDoc).
function injectQuickLookChrome(html: string) {
  const inject =
    '<link rel="stylesheet" href="css/tokens.css">' + `<style>${SCROLLBAR_CSS}</style>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m: string) => m + inject);
  if (/<html[^>]*>/i.test(html))
    return html.replace(/<html[^>]*>/i, (m: string) => `${m}<head>${inject}</head>`);
  return `<head>${inject}</head>${html}`;
}

async function renderPage(entry: QlEntry, tk: Engine) {
  const { Box, ContentFrame, accent, fg } = tk;
  const wrap = new Box();
  wrap.w("100%");
  wrap.h("60vh");
  wrap.style("display", "flex");
  if (!entry.file) {
    wrap.text("(no source)");
    return wrap;
  }
  // .md pages get fetched + rendered as readable text; .html pages
  // load straight into a sandboxed iframe. We deliberately don't try
  // to share the Browser app's full markdown pipeline — Quick Look is
  // a glimpse, not a full render.
  if (/\.md$/i.test(entry.file)) {
    try {
      const res = await fetch(entry.file);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      const pre = new Box();
      pre.whiteSpace("pre-wrap");
      pre.wordBreak("break-word");
      pre.lineHeight(1.45);
      pre.font(MONO_FONT);
      pre.size(14);
      pre.color(fg(0.92));
      pre.maxH("60vh");
      pre.style("overflow", "auto");
      pre.w("100%");
      pre.text(text);
      wrap.child(pre);
    } catch (err) {
      wrap.text("Cannot load: " + (err as Error).message);
    }
  } else {
    const frame = new ContentFrame();
    frame.sandbox("allow-same-origin");
    // Render into srcdoc (not src=) so we can inject the shared token +
    // scrollbar stylesheets — the glimpsed page then gets the desktop's custom
    // scrollbar instead of the native browser one. Falls back to a direct
    // src= load if the fetch fails.
    frame.w("100%");
    frame.h("100%");
    frame.style("border", `1px solid ${accent(0.3)}`);
    frame.style("background", "white");
    try {
      const res = await fetch(entry.file);
      if (!res.ok) throw new Error("HTTP " + res.status);
      frame.srcdoc(injectQuickLookChrome(await res.text()));
    } catch {
      frame.src(entry.file);
    }
    wrap.child(frame);
  }
  return wrap;
}

async function renderFolder(entry: QlEntry, tk: Engine) {
  const { Box, fg } = tk;
  const wrap = new Box().flexRow().justify("center").minH(120);
  let entries: unknown[] = [];
  try {
    entries = await vfsList(entry.path as string);
  } catch (err) {
    wrap.text("Cannot list " + entry.path + ": " + (err as Error).message);
    return wrap;
  }
  const count = new Box().size(24).color(fg(0.8));
  count.text(entries.length + " item" + (entries.length === 1 ? "" : "s"));
  wrap.child(count);
  return wrap;
}

// Aliases: re-dispatch into the resolved entry so the user sees what
// the alias actually points at (a doc → doc preview, a folder → item
// count, etc.). A broken alias just reports "No preview".
async function renderAlias(entry: QlEntry, tk: Engine): Promise<QlWidget> {
  let resolved: Awaited<ReturnType<typeof resolveAlias>> | null = null;
  try {
    resolved = await resolveAlias(entry.path as string);
  } catch {
    /* broken */
  }
  if (!resolved) return renderNoPreview(tk);
  return renderForEntry(resolved, tk);
}
