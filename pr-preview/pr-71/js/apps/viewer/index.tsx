// Viewer — the v2 PDF document viewer: a singleton Window over the PdfView
// widget (continuous-scroll pdf.js render), with a page-nav + zoom toolbar and a
// "Page N of M / zoom%" statusbar. Read-only, single-window — opening another PDF
// retargets the one window (v1 Flick's model). The compartment reads PDF bytes
// via pc-os/vfs.readBytes and drives the widget's inert controller; pdf.js stays
// host-side.
//
// Matches v1 legacy/apps/viewer for the WILL-IMPLEMENT set: open via the file
// picker, continuous-scroll render, page nav (prev/next + page-input + Home/End +
// arrows/PageUp/Dn), zoom (in/out + presets + fit-width/fit-page), the
// status bar, and the empty/loading overlays. DEFERRED (backlog-gated, named in
// #77): the side panel — page thumbnails, the document outline, and
// find-in-document with text-layer highlighting (all need the widget text layer
// + sidebar infra); the password-protected-document prompt (pdf.js onPassword,
// not surfaced through load() yet); and launching straight onto a file
// (openFile(entry)) — needs the cross-app launch-argument seam v2 lacks, so
// Viewer opens empty and the user picks.
import { Window, Box, Text, Input, Toolbar, Statusbar, Select, Icon, Button, PdfView } from "pc-ui";
import type { StyleObject, SelectOption, PdfViewController } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { readBytes, stat } from "pc-os/vfs";
import { pickPath } from "pc-os/files";
import { alertDialog } from "pc-os/dialog";
import { openMenu } from "pc-os/menu";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { nextZoom, parsePageInput, formatZoom, ZOOM_PRESETS } from "./zoom-util.ts";

const TITLE = "Viewer";
const WIN_KEY = `singleton:${TITLE}`;

function basename(p: string | null): string {
  if (!p) return TITLE;
  const parts = String(p).split("/");
  return parts[parts.length - 1] || TITLE;
}

const BODY_STYLE: StyleObject = { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", background: "var(--bg-window)" };
const TOOLBAR_STYLE: StyleObject = { gap: "2px" };
const DIVIDER_STYLE: StyleObject = { alignSelf: "stretch", width: "1px", margin: "4px 3px", background: "rgb(var(--c-fg) / 0.2)" };
const SPACER_STYLE: StyleObject = { flex: "1 1 auto" };
// v1 .viewer-btn — min-width 28px on the shared toolbar-button base.
const BTN_STYLE: StyleObject = { display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: "28px", height: "24px", borderRadius: "2px", cursor: "var(--cursor-pointer)", color: "rgb(var(--c-fg) / 0.8)", "&:hover": { background: "rgb(var(--c-accent) / 0.12)", color: "rgb(var(--c-accent))" } };
const BTN_ICON: StyleObject = { width: "14px", height: "14px" };
// v1 .viewer-page-input — 3.2em, centred (the Input base supplies bg/border/padding).
const PAGE_INPUT_STYLE: StyleObject = { width: "3.2em", textAlign: "center" };
const PAGE_TOTAL_STYLE: StyleObject = { opacity: 0.7, marginRight: "2px", whiteSpace: "nowrap", alignSelf: "center" };
const VIEW_WRAP_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", position: "relative" };
const OVERLAY_STYLE: StyleObject = { position: "absolute", inset: "0", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", background: "var(--bg-window)", color: "rgb(var(--c-fg) / 0.7)" };
const STAT_ZOOM_STYLE: StyleObject = { marginLeft: "auto" };

export function App() {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [numPages, setNumPages] = createSignal(0);
  const [curPage, setCurPage] = createSignal(1);
  const [scale, setScale] = createSignal(1);
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [fitMode, setFitMode] = createSignal(null as "width" | "page" | null);
  const [hasDoc, setHasDoc] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [errorMsg, setErrorMsg] = createSignal(null as string | null);
  // The page-input's displayed value; only synced from scroll/nav when the field
  // is NOT focused, so a scroll tick can't clobber what the user is typing.
  const [pageFieldVal, setPageFieldVal] = createSignal("1");
  let fieldFocused = false;
  let typed = "1";

  let pdf: PdfViewController | null = null;

  async function load(p: string): Promise<void> {
    if (!pdf) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const bytes = await readBytes(p);
      const pages = await pdf.load(bytes);
      if (pages <= 0) throw new Error("No pages");
      setPath(p);
      setNumPages(pages);
      setCurPage(1);
      setPageFieldVal("1");
      setFitMode("width"); // the widget defaults to fit-width on load
      setHasDoc(true);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setErrorMsg(`Couldn't open this PDF — ${m}`);
      setHasDoc(false);
    } finally {
      setLoading(false);
    }
  }

  async function openViaPicker(): Promise<void> {
    const p = await pickPath({ title: "Open PDF", okLabel: "Open" });
    if (!p) return;
    const st = await stat(p).catch(() => null);
    const isPdf = !!st && (st.mime === "application/pdf" || /\.pdf$/i.test(st.name ?? p));
    if (!isPdf) {
      await alertDialog("That file isn't a PDF.", { title: "Can't open" });
      return;
    }
    await load(p);
  }

  // ── navigation ────────────────────────────────────────────────────────────
  function goToPage(n: number): void {
    pdf?.goToPage(n);
    setCurPage(Math.max(1, Math.min(numPages(), n)));
    if (!fieldFocused) setPageFieldVal(String(curPage()));
  }
  function commitPage(): void {
    const n = parsePageInput(typed, numPages());
    if (n == null) { setPageFieldVal(String(curPage())); return; }
    goToPage(n);
  }

  // ── zoom ──────────────────────────────────────────────────────────────────
  function zoomStep(dir: number): void {
    if (!pdf) return;
    setFitMode(null);
    pdf.setScale(nextZoom(scale(), dir)); // onScaleChange updates the scale signal
  }
  function pickZoom(value: string): void {
    if (!pdf) return;
    if (value === "fit-width") { setFitMode("width"); pdf.setFit("width"); return; }
    if (value === "fit-page") { setFitMode("page"); pdf.setFit("page"); return; }
    const s = parseFloat(value);
    if (Number.isFinite(s)) { setFitMode(null); pdf.setScale(s); }
  }
  // The zoom dropdown's current value (v1 syncZoomSelect): a fit token, an exact
  // preset, or a custom percentage.
  function zoomValue(): string {
    const fm = fitMode();
    if (fm) return `fit-${fm}`;
    const s = scale();
    const match = ZOOM_PRESETS.find((p) => Math.abs(p - s) < 1e-3);
    return match != null ? String(match) : String(s);
  }
  function zoomOptions(): SelectOption[] {
    const opts: SelectOption[] = [
      { value: "fit-width", label: "Fit width" },
      { value: "fit-page", label: "Fit page" },
    ];
    if (!fitMode()) {
      const s = scale();
      if (!ZOOM_PRESETS.some((p) => Math.abs(p - s) < 1e-3)) opts.push({ value: String(s), label: formatZoom(s) });
    }
    for (const p of ZOOM_PRESETS) opts.push({ value: String(p), label: formatZoom(p) });
    return opts;
  }

  // ── keyboard (window-scoped; ignored while a text field has focus) ──────────
  const onKey = (e: KeyEvent): boolean => {
    if (isTextInput(e) || !hasDoc()) return false;
    if (e.altKey) return false;
    if (e.ctrlKey || e.metaKey) {
      if (e.key === "+" || e.key === "=") { zoomStep(1); return true; }
      if (e.key === "-") { zoomStep(-1); return true; }
      return false;
    }
    switch (e.key) {
      case "+": case "=": zoomStep(1); return true;
      case "-": zoomStep(-1); return true;
      case "ArrowRight": case "PageDown": goToPage(curPage() + 1); return true;
      case "ArrowLeft": case "PageUp": goToPage(curPage() - 1); return true;
      case "Home": goToPage(1); return true;
      case "End": goToPage(numPages()); return true;
    }
    return false;
  };
  onCleanup(pushWindowHandler(WIN_KEY, onKey));

  // ── toolbar helpers ─────────────────────────────────────────────────────────
  const toolBtn = (glyph: string, title: string, hook: string, onClick: () => void) => (
    <Box role="button" aria-label={title} data-viewer={hook} style={BTN_STYLE} onClick={onClick}>
      <Icon name={glyph} style={BTN_ICON} />
    </Box>
  );

  return (
    <Window title={TITLE} label={() => basename(path())} width={880} height={680} minWidth={480} minHeight={360} singleton captureKeyboard bodyPadding={0}>
      <Box style={BODY_STYLE}>
        <Toolbar style={TOOLBAR_STYLE}>
          {toolBtn("chevron-up", "Previous page", "prev", () => goToPage(curPage() - 1))}
          {() => (
            <Input
              value={pageFieldVal()}
              style={PAGE_INPUT_STYLE}
              data-viewer-page-input
              onInput={(v: string) => { typed = v; }}
              onFocus={() => { fieldFocused = true; typed = pageFieldVal(); }}
              onBlur={() => { fieldFocused = false; setPageFieldVal(String(curPage())); }}
              onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); commitPage(); } }}
            />
          )}
          <Text style={PAGE_TOTAL_STYLE}>{() => `of ${numPages()}`}</Text>
          {toolBtn("chevron-down", "Next page", "next", () => goToPage(curPage() + 1))}
          <Box style={DIVIDER_STYLE} />
          {toolBtn("minus", "Zoom out", "zoom-out", () => zoomStep(-1))}
          {() => (
            <Select
              value={zoomValue()}
              options={zoomOptions()}
              width={104}
              data-viewer-zoom
              onOpen={(e: MouseEvent) => openMenu({ x: e.clientX, y: e.clientY, items: zoomOptions().map((o) => ({ label: o.label, onSelect: () => pickZoom(o.value) })) })}
            />
          )}
          {toolBtn("plus", "Zoom in", "zoom-in", () => zoomStep(1))}
          <Box style={SPACER_STYLE} />
        </Toolbar>
        <Box style={VIEW_WRAP_STYLE}>
          <PdfView
            controllerRef={(c: PdfViewController) => { pdf = c; }}
            onPageChange={(n: number) => { setCurPage(n); if (!fieldFocused) setPageFieldVal(String(n)); }}
            onScaleChange={(s: number) => setScale(s)}
            onError={(m: string) => { setErrorMsg(`Couldn't open this PDF — ${m}`); setHasDoc(false); }}
          />
          {() => !hasDoc() && !loading() ? (
            <Box style={OVERLAY_STYLE}>
              <Text>{() => errorMsg() ?? "No document open"}</Text>
              <Button variant="default" size="sm" data-viewer-open onClick={() => void openViaPicker()}>Open PDF…</Button>
            </Box>
          ) : null}
          {() => loading() ? (
            <Box style={OVERLAY_STYLE}><Text>Opening…</Text></Box>
          ) : null}
        </Box>
        <Statusbar selectable>
          <Text data-viewer-status>{() => hasDoc() ? `Page ${curPage()} of ${numPages()}` : "—"}</Text>
          <Text style={STAT_ZOOM_STYLE} data-viewer-zoom-status>{() => formatZoom(scale())}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
