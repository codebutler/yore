import { promiseFrom } from "../../sdk/std/promise.ts";
import { Color } from "../../sdk/std/color.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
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
// outside the panel). In a standalone app the panel is an OS window of its
// own with nothing dimmed: a press in the app's window, or another window
// coming to the front, dismisses it.
//
// Renderers are per-type and resolve lazily (readById for docs/images,
// fetch() for pages, listForView for folders). Generic `file` entries are
// identified by content with libmagic (type-detect.js) — text and raster
// images preview inline, a film plays, everything else shows the real `file`-style
// description card. Types with nothing to show fall back to "No preview".
//
// ── Toolkit widgets via memoized dynamic import ──
// The toolkit, surface, and app sheets load on first use and are cached for
// subsequent previews.
//
// The HUD builds its chrome from toolkit widgets and typed style modifiers;
// the renderer-owned Overlay provides body mounting, shadow isolation, and
// typed backdrop hit testing.
//
// ── The Quick Look overlay + layered-base cascade ────────────────────────
// Overlay owns the body portal, optional shadow root, layered style adoption,
// and backdrop hit testing. Unlike a popover, it doubles as the dimmed,
// full-viewport backdrop (flex-centering its content).

import { readById, readBlob, readURL, resolveAlias } from "../../sdk/system/files.ts";
import { listForView } from "../../sdk/system/files/internal/files-binding.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "../../sdk/system/icons.ts";
// Type-only (erased at compile time — no runtime toolkit import, so the
// lazy-load boot-graph note above still holds): the render widgets are
// semantic toolkit instances.
import { detectEntry, type Detection } from "../../sdk/system/files/internal/type-detect.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isWebAddress } from "../../sdk/platform/web-address.ts";
import { activeWindowPlace, workingArea } from "../../sdk/system/windows/internal/index.ts";
import { holdOnScreen } from "../../sdk/gui/internal/on-screen.ts";
import type { DesktopRect } from "../../sdk/platform/desktop-area.ts";
import { screens } from "../../sdk/platform/screens.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { hasThumbnailEngine, thumbnailEngine } from "../../sdk/platform/thumbnails.ts";
import { decodeTextPreview, documentPreview, normalizeLineEndings } from "./document-preview.ts";
export { openingFromElsewhere } from "./document-preview.ts";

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
  macType?: string;
};

// What libmagic detection hands back (sdk/system/files/internal/type-detect.ts's Detection).
type QlDetection = Detection;

// A mounted body widget — every renderer returns one of these (toolkit
// widgets satisfy it structurally).
type Engine = Awaited<ReturnType<typeof loadEngine>>;
type QlBodyWidget =
  | InstanceType<Engine["Box"]>
  | InstanceType<Engine["Image"]>
  | InstanceType<Engine["WebView"]>;
type Shell = {
  surface: InstanceType<Engine["Overlay"]>;
  panel: InstanceType<Engine["Box"]>;
  glyphBox: InstanceType<Engine["Icon"]>;
  title: InstanceType<Engine["Box"]>;
  sub: InstanceType<Engine["Box"]>;
  body: InstanceType<Engine["Box"]>;
  bodyContent: QlBodyWidget | null;
};

const TEXT_PREVIEW_BYTES = 64 * 1024;

let sessionToken = 0;
let shell: Shell | null = null; // { surface, panel, glyphBox, title, sub, body, bodyContent }
let shellPromise: Promise<Shell> | null = null; // in-flight/most-recent shell build, guards concurrent double-mount
let currentEntry: QlEntry | null = null;
let keyOff: (() => void) | null = null;
let ownScreen: DesktopRect | null = null; // the one it is on, where the desktop has several

/** So much of the height of the screen it is on, in percent. */
const tall = (tk: Engine, share: number) =>
  ownScreen ? (ownScreen.height * share) / 100 : tk.viewportHeight(share);

export function isQuickLookOpen() {
  return !!shell;
}

export function closeQuickLook() {
  if (!shell) return;
  const s = shell;
  const environment = desktopEnvironment();
  shell = null;
  shellPromise = null;
  currentEntry = null;
  sessionToken++;
  keyOff?.();
  keyOff = null;
  // Fade the whole backdrop (panel + dim) out, then tear down — mirrors the
  // classic backdrop closing 120ms fade-out.
  environment.retirement.own(
    s.surface.exit({ opacity: 0 }, 120).then(() => {
      teardownShell(s);
    }),
  );
}

// Open (or repaint) Quick Look for `entry`. Re-uses the existing panel
// when one is up — the body is rebuilt against the new entry without
// re-running the open animation, which keeps arrow-key flipping snappy.
export async function openQuickLook(entry: QlEntry | null | undefined) {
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
    keyOff = pushHandler("quick-look", (e) => {
      if (e.key === "Escape" || e.key === " " || e.code === "Space") {
        closeQuickLook();
        return true;
      }
      return false;
    });
    // Open animation runs once — the backdrop fades in (120ms), the panel
    // pops in (140ms, scale + fade) — matching the classic keyframes.
    s.surface.enter({ opacity: 0 }, 120);
    s.panel.enter({ opacity: 0, scale: 0.96 }, 140);
  }

  if (currentEntry === entry) paintHeader(s, entry);
  await swapBody(s, entry, tk);
}

export function toggleQuickLook(entry: QlEntry | null | undefined) {
  if (!entry) return;
  if (
    shell &&
    currentEntry &&
    (entry.id ? entry.id === currentEntry.id : entry.path === currentEntry.path)
  ) {
    closeQuickLook();
    return;
  }
  desktopEnvironment().retirement.own(openQuickLook(entry));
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
    import("../../sdk/gui/toolkit.ts"),
    // Side-effect only: registers the toolkit's Glyph-widget icon provider
    // (setGlyphProvider → paintGlyph). Without this, a Glyph widget built
    // before any toolkit app window has ever mounted would silently paint
    // nothing — Quick Look can be the very first toolkit surface to open.
    import("../../sdk/system/windows/toolkit-app.ts"),
  ]).then(([tk]) => ({
    Box: tk.Box,
    Button: tk.Button,
    Image: tk.Image,
    MediaControls: tk.MediaControls,
    VideoPlayer: tk.VideoPlayer,
    Icon: tk.Icon,
    WebView: tk.WebView,
    accent: tk.accentColor,
    fg: tk.foregroundColor,
    autoLength: tk.autoLength,
    percent: tk.percent,
    viewportWidth: tk.viewportWidth,
    viewportHeight: tk.viewportHeight,
    danger: tk.dangerColor,
    bgWindow: tk.windowColor,
    rgb: tk.rgbColor,
    Overlay: tk.Overlay,
  }));
}

// ── Shell (Surface + panel chrome) ──────────────────────────────────────

function buildShell(tk: Engine): Promise<Shell> {
  return promiseFrom(() => {
    const { Box, Button, Icon, Overlay, accent, fg, bgWindow, rgb, viewportWidth } = tk;
    const mobile = isMobile();
    const environment = desktopEnvironment();

    const surface = new Overlay()
      .backdrop(0.18, 0.45)
      .controlId("yore-quick-look")
      .z(Z_LAYERS.taskbar + 100)
      .flexCol()
      .items("center")
      .justify("center")
      .onDismiss(closeQuickLook)
      .open(environment);

    const panel = new Box()
      .flexCol()
      .background(bgWindow())
      .foreground(fg())
      .w(viewportWidth(mobile ? 94 : 80))
      .maxW(720)
      .maxH(tk.viewportHeight(78))
      .border(accent(), 2)
      .shadows([
        { color: rgb(0, 0, 0, 0.25), offsetX: 0, offsetY: 24, blur: 64, spread: 0 },
        { color: accent(0.18), offsetX: 8, offsetY: 8, blur: 0, spread: 0 },
      ]);

    if (mobile) {
      const syncMobileBounds = () => {
        const wa = workingArea();
        const waH = Math.max(200, wa.bottom - wa.top - 24);
        surface.padT(wa.top + 8).padBSafeArea(8);
        panel.maxH(waH);
      };
      syncMobileBounds();
      surface.own(environment.services.geometry.subscribe(syncMobileBounds));
    }

    if (!mobile)
      holdOnScreen(surface, activeWindowPlace, (screen) => {
        ownScreen = screens().length > 1 ? screen : null;
        panel.w(ownScreen ? screen.width * 0.8 : viewportWidth(80)).maxH(tall(tk, 78));
      });

    // Structural rules come from .yore-glyph in base.css — only size vars are
    // tuned here (full-bleed 28px icon, larger overlay at -3px), matching the
    // retired Quick Look stylesheet's glyph block.
    const glyphBox = new Icon("px-file", {
      box: 28,
      icon: 28,
      overlay: 14,
      overlayOffset: -3,
      accent: 1,
    });

    const title = new Box().size(18).foreground(fg()).ellipsis().lineHeight(1.1);
    const sub = new Box().size(13).foreground(fg(0.6)).ellipsis().lineHeight(1.1);
    const titleWrap = new Box().flexCol().minW(0).grow(1);
    titleWrap.children([title, sub]);

    const header = new Box()
      .flexRow()
      .items("center")
      .gap(10)
      .padX(12)
      .padY(mobile ? 6 : 10)
      .flexNone()
      .borderBottom(accent(0.4))
      .background(accent(0.08));
    header.children([glyphBox, titleWrap]);
    if (mobile) {
      const closeBtn = new Button()
        .type("button")
        .controlId("yore-quick-look-close")
        .flexNone()
        .minW(44)
        .minH(44)
        .w(44)
        .h(44)
        .p(0)
        .inlineFlex()
        .items("center")
        .justify("center")
        .ariaLabel("Close Quick Look")
        .child(new Icon("close").w(18).h(18))
        .onClick((event) => {
          event.consume();
          closeQuickLook();
        });
      header.padR(6).child(closeBtn);
    }

    // growAuto() (flex-basis: auto), not grow() (flex-basis: 0 — a DEFINITE
    // zero basis): the panel has no fixed height (only a max-height cap), so
    // its main size is indefinite. A percentage/auto flex-basis falls back to
    // content-based sizing in that case (CSS Flexbox §9.2.3); a definite 0
    // basis does not, and body would clip to its own min-height (120px)
    // instead of growing to fit a taller min-height child (e.g. the folder/
    // detect-card wraps), overflowing silently. growAuto() still shrinks
    // (flex-shrink:1) when the panel hits its max-height cap on tall content.
    const body = new Box().p(14).growAuto().minH(120).size(16).overflow("auto");

    panel.children([header, body]);
    surface.child(panel);

    return { surface, panel, glyphBox, title, sub, body, bodyContent: null };
  });
}

function paintHeader(s: Shell, entry: QlEntry) {
  s.glyphBox.spec(glyphForEntry(entry) || "px-file");
  upgradeGlyphSpecWhenDetected(entry, (spec) => {
    if (currentEntry === entry) s.glyphBox.spec(spec);
  });
  s.title.text((entry.label as string | undefined) || entry.name || "");
  s.sub.text(subtitleFor(entry));
}

function subtitleFor(entry: QlEntry | null | undefined) {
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
  return `${String(m)}:${sec}`;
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
  if (bytes < 1024) return String(bytes) + " B";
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

function setBodyContent(s: Shell, widget: QlBodyWidget) {
  s.bodyContent?.dispose();
  s.body.child(widget);
  s.bodyContent = widget;
}

function buildLoadingPlaceholder(tk: Engine) {
  const { Box, fg } = tk;
  return new Box().align("center").foreground(fg(0.4)).p(32).size(24).text("…");
}

function buildErrorWidget(err: unknown, tk: Engine) {
  const { Box, danger } = tk;
  const msg = (err as { message?: string } | null | undefined)?.message || String(err);
  return new Box()
    .p(12)
    .foreground(danger())
    .text("Preview unavailable: " + msg);
}

function buildEmptyBox(tk: Engine, text: string) {
  const { Box, fg } = tk;
  return new Box().align("center").foreground(fg(0.5)).p(32).italic().text(text);
}

function buildDocBox(tk: Engine, text: string) {
  const { Box, fg } = tk;
  return new Box()
    .preWrap()
    .wordBreak("break-word")
    .lineHeight(1.4)
    .foreground(fg(0.9))
    .maxH(tall(tk, 60))
    .text(normalizeLineEndings(text));
}

function buildMetaLine(tk: Engine, text: string) {
  const { Box, fg } = tk;
  return new Box().alignSelf("end").size(13).foreground(fg(0.55)).mono().text(text);
}

function buildPreviewImg(tk: Engine, url: string) {
  const { Image, autoLength, percent } = tk;
  // Lazy and pixel-crisp like every preview picture, at its natural size,
  // capped (no forced stretch).
  const img = new Image().lazy().pixelated().source(url);
  img.w(autoLength());
  img.h(autoLength());
  img.maxW(percent(100));
  img.maxH(tall(tk, 60));
  img.checkerboardSurface();
  return img;
}

// ── Per-type renderers ───────────────────────────────────────────────

async function renderForEntry(entry: QlEntry, tk: Engine): Promise<QlBodyWidget> {
  switch (entry.type) {
    case "page":
      return renderDoc(entry, tk);
    case "image":
      return renderImage(entry, tk);
    case "movie":
      return playsFilms() ? renderFilm(entry, tk) : renderNoPreview(tk);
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
  if (det.mime.startsWith("video/") && playsFilms())
    return renderFilm(entry, tk, detectionMeta(entry, det, tk));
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

/** Whether this host plays films: the one that draws their thumbnails does. */
const playsFilms = () => hasThumbnailEngine() && thumbnailEngine().movies;

// A film's first picture, and the controls to play it.
async function renderFilm(entry: QlEntry, tk: Engine, meta?: QlBodyWidget) {
  const { Box, MediaControls, VideoPlayer, percent } = tk;
  const player = new VideoPlayer().pixelated(false).source(await readURL(entry.path as string));
  player.w(percent(100)).h(tall(tk, 50));
  const wrap = new Box().flexCol().gap(8);
  if (meta) wrap.child(meta);
  return wrap.children([player, new MediaControls(player).flexNone()]);
}

async function renderDetectedText(entry: QlEntry, det: QlDetection, tk: Engine) {
  const { Box } = tk;
  const blob = await readBlob(entry.path as string);
  const truncated = blob.size > TEXT_PREVIEW_BYTES;
  const bytes = new Uint8Array(await blob.slice(0, TEXT_PREVIEW_BYTES).arrayBuffer());
  const text = decodeTextPreview(bytes, {
    classicMac: typeof entry.macType === "string",
    truncated,
  });
  const wrap = new Box().flexCol().gap(8);
  wrap.child(detectionMeta(entry, det, tk));
  wrap.child(buildDocBox(tk, truncated ? text + "\n…" : text));
  return wrap;
}

// No inline preview for this content — show what libmagic learned instead of
// a bare "No preview": the human description plus the mime + size line.
function renderDetectionCard(entry: QlEntry, det: QlDetection, tk: Engine) {
  const { Box, Icon, fg } = tk;
  const wrap = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(8)
    .minH(160)
    .align("center")
    .p(16);
  if (det.icon) {
    const glyph = new Icon(det.icon, { box: 40, icon: 40, accent: 1 });
    wrap.child(glyph);
  }
  // 60 characters of the 18px face: the toolkit takes pixel lengths only
  // ("60ch" threw, and every classic Mac file's card failed with it).
  const desc = new Box().size(18).foreground(fg(0.9)).maxW(540);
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
    .foreground(fg(0.45))
    .size(18)
    .italic()
    .text("No preview");
}

async function renderDoc(entry: QlEntry, tk: Engine) {
  const { Box } = tk;
  const rec = entry.id ? await readById(entry.id).catch(() => null) : null;
  const body = typeof rec?.body === "string" ? rec.body : "";
  const wrap = new Box().flexCol().gap(8);
  wrap.child(buildMetaLine(tk, formatSize(byteSize(body))));
  const preview = documentPreview(entry.type, body);
  if (preview === null) {
    wrap.child(buildEmptyBox(tk, "Preview unavailable"));
    return wrap;
  }
  if (!preview.trim()) {
    wrap.child(buildEmptyBox(tk, "(empty document)"));
  } else {
    // Notes remain plain text. Page reads either historical HTML or a
    // versioned tree through the shared document admission policy.
    wrap.child(buildDocBox(tk, preview));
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

async function renderPage(entry: QlEntry, tk: Engine) {
  const { Box, WebView, fg } = tk;
  const wrap = new Box().flexRow();
  wrap.w("100%");
  wrap.h(tall(tk, 60));
  // The pages that come with Yore have an address here; a list from elsewhere
  // may name any.
  if (!entry.file || isWebAddress(entry.file)) {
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
      if (!res.ok) throw new Error("HTTP " + String(res.status));
      const text = await res.text();
      const pre = new Box();
      pre.preWrap();
      pre.wordBreak("break-word");
      pre.lineHeight(1.45);
      pre.mono();
      pre.size(14);
      pre.foreground(fg(0.92));
      pre.maxH(tall(tk, 60));
      pre.overflow("auto");
      pre.w("100%");
      pre.text(text);
      wrap.child(pre);
    } catch (err) {
      wrap.text("Cannot load: " + (err as Error).message);
    }
  } else {
    const frame = new WebView();
    frame.sandbox({ sameOrigin: true });
    // Ask the WebView host for desktop chrome inside the embedded document.
    // A failed fetch still falls back to a direct source URL.
    frame.w({ unit: "percent", value: 100 });
    frame.h({ unit: "percent", value: 100 });
    frame.border(Color.accent.withOpacity(0.3));
    frame.background(Color.rgb(255, 255, 255));
    try {
      const res = await fetch(entry.file);
      if (!res.ok) throw new Error("HTTP " + String(res.status));
      frame.document(await res.text(), { desktopChrome: true });
    } catch {
      frame.source(entry.file);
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
    entries = await listForView(entry.path as string);
  } catch (err) {
    wrap.text("Cannot list " + String(entry.path) + ": " + (err as Error).message);
    return wrap;
  }
  const count = new Box().size(24).foreground(fg(0.8));
  count.text(String(entries.length) + " item" + (entries.length === 1 ? "" : "s"));
  wrap.child(count);
  return wrap;
}

// Aliases: re-dispatch into the resolved entry so the user sees what
// the alias actually points at (a doc → doc preview, a folder → item
// count, etc.). A broken alias just reports "No preview".
async function renderAlias(entry: QlEntry, tk: Engine): Promise<QlBodyWidget> {
  let resolved: Awaited<ReturnType<typeof resolveAlias>> | null = null;
  try {
    resolved = await resolveAlias(entry.path as string);
  } catch {
    /* broken */
  }
  if (!resolved) return renderNoPreview(tk);
  return renderForEntry(resolved, tk);
}
