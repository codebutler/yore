// Paint — the v2 bitmap editor (core port of legacy/apps/paint). A single
// document Window over the windowed-Canvas CanvasController (the imperative paint
// surface) + the pc-os/documents lifecycle. 8 tools (pencil/brush/eraser/fill/
// picker/line/rect/ellipse), the Win95 28-colour palette (left-click fg,
// right-click bg), 4 brush sizes, snapshot-ring undo (Ctrl+Z), and a debounced
// VFS PNG save. Shape tools preview live by restoring the pre-drag snapshot each
// move (no second canvas). The bitmap + undo snapshots live host-side on the
// controller — only numbers/colour-strings/a data-URL cross the SES boundary.
//
// DEFERRED (backlog-gated): collab (share.js / Yjs — #35), canvas resize handles,
// PDF export, the shared-cursor overlay.
import { Window, Box, Text, Canvas, Statusbar, Icon } from "pc-ui";
import type { CanvasController, BoxHandle, StyleObject, ElementSpec } from "pc-ui";
import { createSignal, createEffect, untrack } from "solid";
import { readURL, write, stat, followById, isWritablePath } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import * as docs from "pc-os/documents";
import type { DocumentConfig } from "pc-os/documents";
import { onOpen, launchArg, launchNew } from "pc-os/lifecycle";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { SWATCHES, TOOLS, SIZES } from "./palette.ts";

const CFG: DocumentConfig = {
  type: "image",
  appLabel: "Paint",
  fileIcon: "image",
  folderIcon: "paint-brush",
  draftBody: { type: "image", creator: "paint", body: "" },
};

const CW = 480;
const CH = 320;
const SAVE_DEBOUNCE_MS = 400;
const UNDO_DEPTH = 24;

// Attach a hover tooltip via the host channel (the per-element tooltip manager
// wires it — never a native title=""), since Box has no `title` prop.
const withTooltip = (spec: ElementSpec, text: string): ElementSpec => {
  spec.host = { ...spec.host, tooltip: { text } };
  return spec;
};

const cursorForTool = (tool: string): string => {
  if (tool === "fill") return "var(--cursor-cell)";
  if (tool === "picker") return "var(--cursor-copy)";
  return "var(--cursor-crosshair)";
};

// ── Styles (emotion port of legacy/apps/paint/style.css) ───────────────────────
const CHROME = "rgb(var(--c-accent) / 0.4)";
const BODY: StyleObject = { display: "flex", flexDirection: "column", background: "var(--bg-window)", width: "100%", height: "100%", boxSizing: "border-box" };
const WORKSPACE: StyleObject = {
  flex: "1 1 auto", minHeight: "0", display: "grid",
  gridTemplateColumns: "76px minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr) auto",
  gridTemplateAreas: '"toolbox canvas" "toolbox palette"', gap: "6px", padding: "8px", boxSizing: "border-box",
};
const TOOLBOX: StyleObject = { gridArea: "toolbox", display: "flex", flexDirection: "column", gap: "6px", border: `1px solid ${CHROME}`, background: "var(--bg-button)", padding: "4px", boxSizing: "border-box" };
const TOOLS_GRID: StyleObject = { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "2px" };
const TOOL_BTN: StyleObject = {
  appearance: "none", background: "var(--bg-button)", border: `1px solid ${CHROME}`,
  boxShadow: "inset 1px 1px 0 rgb(var(--c-accent) / 0.05), inset -1px -1px 0 rgb(var(--c-accent) / 0.3)",
  width: "32px", height: "32px", padding: "0", display: "flex", alignItems: "center", justifyContent: "center",
  cursor: "var(--cursor-pointer)", color: "rgb(var(--c-fg) / 0.85)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&[data-active]": { background: "rgb(var(--c-accent) / 0.22)", boxShadow: "inset 1px 1px 0 rgb(var(--c-accent) / 0.45), inset -1px -1px 0 rgb(var(--c-accent) / 0.05)" },
};
const SIZES_BOX: StyleObject = { display: "flex", flexDirection: "column", gap: "2px", borderTop: "1px solid rgb(var(--c-accent) / 0.18)", paddingTop: "4px" };
const SIZE_BTN: StyleObject = {
  appearance: "none", background: "var(--bg-window)", border: `1px solid ${CHROME}`, height: "18px", padding: "0 4px",
  display: "flex", alignItems: "center", justifyContent: "center", cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
  "&[data-active]": { background: "rgb(var(--c-accent) / 0.22)" },
};
const SIZE_PIP: StyleObject = { display: "block", width: "80%", background: "rgb(var(--c-fg) / 0.85)", borderRadius: "1px" };
const CANVAS_WRAP: StyleObject = {
  gridArea: "canvas", position: "relative", width: "100%", height: "100%", minWidth: "0", minHeight: "0",
  boxSizing: "border-box", overflow: "auto",
  borderTop: "1px solid rgb(var(--c-accent) / 0.55)", borderLeft: "1px solid rgb(var(--c-accent) / 0.55)",
  borderRight: "1px solid rgb(var(--c-accent) / 0.15)", borderBottom: "1px solid rgb(var(--c-accent) / 0.15)",
  boxShadow: "inset 1px 1px 0 rgb(var(--c-accent) / 0.25)", background: "var(--bg-window)",
};
const CANVAS_STYLE: StyleObject = { position: "absolute", top: "1px", left: "1px", display: "block", width: `${CW}px`, height: `${CH}px`, imageRendering: "pixelated", cursor: "var(--cursor-crosshair)", touchAction: "none" };
const PALETTE_ROW: StyleObject = { gridArea: "palette", display: "flex", alignItems: "stretch", gap: "8px", border: `1px solid ${CHROME}`, background: "var(--bg-button)", padding: "4px 6px", minHeight: "36px", boxSizing: "border-box" };
const SWATCHES_ROW: StyleObject = { display: "flex", alignItems: "center", gap: "6px", flex: "0 0 auto" };
const CURRENT: StyleObject = { position: "relative", width: "26px", height: "26px", flex: "0 0 auto", cursor: "var(--cursor-pointer)" };
const SWATCH_BASE: StyleObject = { position: "absolute", width: "16px", height: "16px", border: "1px solid rgb(0 0 0 / 0.6)", boxShadow: "inset 1px 1px 0 rgb(255 255 255 / 0.25)" };
const SWATCH_BG: StyleObject = { ...SWATCH_BASE, right: "0", bottom: "0" };
const SWATCH_FG: StyleObject = { ...SWATCH_BASE, left: "0", top: "0", zIndex: 1 };
const PALETTE_GRID: StyleObject = { display: "grid", gridTemplateRows: "repeat(2, 1fr)", gridAutoFlow: "column", gridAutoColumns: "14px", gap: "2px" };
const PALETTE_SWATCH: StyleObject = { appearance: "none", width: "14px", height: "14px", padding: "0", border: "1px solid rgb(0 0 0 / 0.55)", cursor: "var(--cursor-pointer)", "&:hover": { outline: "1px solid rgb(var(--c-accent) / 0.6)", outlineOffset: "1px" } };
const STATUS_NAME: StyleObject = { color: "rgb(var(--c-fg) / 0.85)", minWidth: "60px" };
const STATUS_COORDS: StyleObject = { color: "rgb(var(--c-fg) / 0.55)", fontVariantNumeric: "tabular-nums", minWidth: "70px" };

export function App() {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [path, setPath] = createSignal(null as string | null);
  const [edited, setEdited] = createSignal(false);
  const [tool, setToolSig] = createSignal("pencil");
  const [size, setSizeSig] = createSignal(1);
  const [fg, setFg] = createSignal("#000000");
  const [bg, setBg] = createSignal("#ffffff");
  const [coords, setCoords] = createSignal("");

  let ctl: CanvasController | null = null;
  let pendingPaint: (() => void) | null = null;
  let unfollow: (() => void) | null = null;

  // Drawing state (non-reactive — read/written inside the pointer handlers).
  let drawing = false;
  let button = 0;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let shapeBaseId = -1;
  const undoStack: number[] = [];

  // ── Save (debounced PNG write; flush on close) ───────────────────────────────
  let saveCancel: (() => void) | null = null;
  const writeNow = (p: string): void => {
    if (!ctl || !isWritablePath(p)) return;
    void write(p, { type: "image", creator: "paint", body: ctl.toDataURL("image/png") });
  };
  const scheduleSave = (): void => {
    const p = path();
    if (!p) return;
    saveCancel?.();
    saveCancel = timeout(SAVE_DEBOUNCE_MS, () => { saveCancel = null; writeNow(p); });
  };
  const flushSave = (): void => {
    if (!saveCancel) return;
    saveCancel();
    saveCancel = null;
    const p = path();
    if (p) writeNow(p);
  };
  const markEdited = (): void => { if (!edited()) setEdited(true); scheduleSave(); };

  // ── Undo ring (host-held snapshots) ──────────────────────────────────────────
  const pushUndo = (): number => {
    if (!ctl) return -1;
    const id = ctl.snapshot();
    undoStack.push(id);
    if (undoStack.length > UNDO_DEPTH) {
      const old = undoStack.shift();
      if (old !== undefined) ctl.releaseSnapshot(old);
    }
    return id;
  };
  const undo = (): void => {
    if (!ctl || undoStack.length === 0) return;
    const id = undoStack.pop();
    if (id === undefined) return;
    ctl.restore(id);
    ctl.releaseSnapshot(id);
    setEdited(true);
    scheduleSave();
  };

  // ── Load (clear to white, then draw the saved PNG over it if any) ────────────
  const applyFile = (p: string): void => {
    if (!ctl) { pendingPaint = () => applyFile(p); return; }
    ctl.clear("#ffffff");
    void (async () => {
      try {
        const url = await readURL(p);
        if (url) await ctl?.drawImageURL(url, 0, 0);
      } catch {
        /* empty draft (body "") → stays white */
      }
    })();
  };
  async function load(p: string): Promise<void> {
    unfollow?.();
    unfollow = null;
    setPath(p);
    setEdited(false);
    for (const id of undoStack.splice(0)) ctl?.releaseSnapshot(id);
    applyFile(p);
    try {
      const s = await stat(p);
      const id = s?.id;
      if (id != null) unfollow = followById(id, { onPath: (np: string) => setPath(np) });
    } catch {
      /* stat failed — no external-rename tracking */
    }
  }

  // ── Pointer → canvas coordinate mapping ──────────────────────────────────────
  const pxAt = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    if (!ctl) return { x: 0, y: 0 };
    const r = ctl.getBoundingClientRect();
    const s = ctl.size();
    return {
      x: Math.floor(((e.clientX - r.left) * s.w) / (r.width || 1)),
      y: Math.floor(((e.clientY - r.top) * s.h) / (r.height || 1)),
    };
  };
  const activeColor = (): string => (button === 2 ? bg() : fg());

  const onDown = (e: PointerEvent): void => {
    if (!ctl) return;
    if (e.button !== 0 && e.button !== 2) return;
    ctl.setPointerCapture(e.pointerId);
    button = e.button;
    const { x, y } = pxAt(e);
    startX = lastX = x;
    startY = lastY = y;
    const color = activeColor();
    const t = tool();

    if (t === "picker") {
      const c = ctl.pickColorAt(x, y);
      if (button === 2) setBg(c); else setFg(c);
      return;
    }
    if (t === "fill") {
      pushUndo();
      ctl.floodFill(x, y, color);
      markEdited();
      return;
    }
    drawing = true;
    if (t === "pencil" || t === "brush" || t === "eraser") {
      pushUndo();
      const sz = t === "pencil" ? 1 : size();
      const c = t === "eraser" ? bg() : color;
      ctl.stampLine(x, y, x, y, c, sz);
      markEdited();
      return;
    }
    // line / rect / ellipse — snapshot the pre-drag bitmap as the live-preview base.
    shapeBaseId = pushUndo();
  };

  const onMove = (e: PointerEvent): void => {
    if (!ctl) return;
    const { x, y } = pxAt(e);
    setCoords(`${x}, ${y}`);
    if (!drawing) return;
    const color = activeColor();
    const t = tool();
    if (t === "pencil" || t === "brush" || t === "eraser") {
      const sz = t === "pencil" ? 1 : size();
      const c = t === "eraser" ? bg() : color;
      ctl.stampLine(lastX, lastY, x, y, c, sz);
      lastX = x;
      lastY = y;
      return;
    }
    // Shape preview: restore the pre-drag bitmap, then draw the shape at the
    // current corner (so the old preview frame is wiped without a second canvas).
    if (shapeBaseId >= 0) ctl.restore(shapeBaseId);
    if (t === "line") ctl.stampLine(startX, startY, x, y, color, size());
    else if (t === "rect") ctl.strokeRect(startX, startY, x, y, color, size());
    else if (t === "ellipse") ctl.strokeEllipse(startX, startY, x, y, color, size());
  };

  const onUp = (e: PointerEvent): void => {
    if (!ctl || !drawing) return;
    drawing = false;
    ctl.releasePointerCapture(e.pointerId);
    shapeBaseId = -1;
    markEdited();
  };

  // ── Document menu + lifecycle ────────────────────────────────────────────────
  // "New" opens a NEW window (v1 parity — same as re-launching), not a reload of
  // the current one.
  const doNew = async (): Promise<void> => launchNew(await docs.createDraft(CFG));
  const doOpen = async (): Promise<void> => { const p = await docs.open(CFG); if (p) await load(p); };
  const doSave = async (): Promise<void> => {
    flushSave();
    const np = await docs.save(CFG, path());
    if (np) { setPath(np); setEdited(false); }
  };
  const doDuplicate = async (): Promise<void> => { const p = await docs.duplicate(CFG, path()); if (p) await load(p); };

  function openTitleMenu(e: MouseEvent): void {
    const p = path();
    const recents = docs.loadRecents(CFG).filter((r) => r !== p);
    const items: MenuEntry[] = [
      { label: "New", onSelect: () => void doNew() },
      { label: "Open…", onSelect: () => void doOpen() },
      {
        label: "Recents",
        disabled: recents.length === 0,
        onSelect: () => {},
        items: recents.slice(0, 10).map((r) => ({ label: docs.basename(r) || "Untitled", onSelect: () => void load(r) })),
      },
      { separator: true },
      { label: "Undo", disabled: undoStack.length === 0, onSelect: () => undo() },
      { separator: true },
    ];
    if (docs.isDraftPath(CFG, p)) items.push({ label: "Save…", disabled: !p, onSelect: () => void doSave() });
    items.push({ label: "Duplicate", disabled: !p, onSelect: () => void doDuplicate() });
    openMenu({ x: e.clientX, y: e.clientY, items });
  }

  onOpen((p: string) => void load(p));
  void (async () => {
    if (launchArg()) return;
    const drafts = await docs.restoreDrafts(CFG);
    if (drafts.length) await load(drafts[0].path);
    else await load(await docs.createDraft(CFG));
  })();

  // Keyboard shortcuts route by the window's instanceKey (the broker keys on it,
  // not the appId) — captured via the Window's onInstanceKey, registered there.
  let offKey: (() => void) | null = null;
  const handleKey = (e: KeyEvent): boolean => {
    if (isTextInput(e)) return false;
    if ((e.key === "z" || e.code === "KeyZ") && (e.metaKey || e.ctrlKey) && !e.shiftKey) { undo(); return true; }
    return false;
  };

  const toolLabel = (): string => TOOLS.find((t) => t.id === tool())?.label ?? "Pencil";

  return (
    <Window
      title="Paint"
      width={580}
      height={440}
      minWidth={420}
      minHeight={320}
      bodyPadding={0}
      document={{ fileIcon: CFG.fileIcon }}
      label={() => docs.basename(path() ?? "") || "Untitled"}
      dirty={() => edited()}
      captureKeyboard
      onInstanceKey={(k: string) => { offKey = pushWindowHandler(k, handleKey); }}
      onTitleClick={openTitleMenu}
      onBeforeClose={() => { flushSave(); offKey?.(); return docs.confirmClose(CFG, path(), edited()); }}
      onClose={() => { unfollow?.(); void docs.cleanupOnClose(CFG, path(), edited()); }}
    >
      <Box style={BODY}>
        <Box style={WORKSPACE}>
          <Box style={TOOLBOX}>
            <Box style={TOOLS_GRID}>
              {TOOLS.map((t) => withTooltip(
                <Box
                  role="button"
                  data-paint-tool={t.id}
                  style={TOOL_BTN}
                  onClick={() => setToolSig(t.id)}
                  controllerRef={(c: BoxHandle) => createEffect(() => c.setAttribute("data-active", tool() === t.id ? "" : null))}
                >
                  <Icon name={t.icon} size={22} color="currentColor" />
                </Box>,
                t.label,
              ))}
            </Box>
            <Box style={SIZES_BOX}>
              {SIZES.map((n) => withTooltip(
                <Box
                  role="button"
                  data-paint-size={n}
                  style={SIZE_BTN}
                  onClick={() => setSizeSig(n)}
                  controllerRef={(c: BoxHandle) => createEffect(() => c.setAttribute("data-active", size() === n ? "" : null))}
                >
                  <Box style={{ ...SIZE_PIP, height: `${Math.min(9, n + 1)}px` }} />
                </Box>,
                `Size ${n}`,
              ))}
            </Box>
          </Box>

          <Box style={CANVAS_WRAP}>
            <Canvas
              width={CW}
              height={CH}
              style={CANVAS_STYLE}
              data-paint-canvas=""
              canvasRef={(c: CanvasController) => {
                ctl = c;
                untrack(() => { c.clear("#ffffff"); });
                createEffect(() => c.setStyle("cursor", cursorForTool(tool())));
                if (pendingPaint) { const fn = pendingPaint; pendingPaint = null; fn(); }
              }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onContextMenu={(e: MouseEvent) => e.preventDefault()}
            />
          </Box>

          <Box style={PALETTE_ROW}>
            <Box style={SWATCHES_ROW}>
              {withTooltip(
                <Box style={CURRENT} onClick={() => { const f = fg(); setFg(bg()); setBg(f); }}>
                  <Box style={SWATCH_BG} controllerRef={(c: BoxHandle) => createEffect(() => c.setStyle("background", bg()))} />
                  <Box style={SWATCH_FG} controllerRef={(c: BoxHandle) => createEffect(() => c.setStyle("background", fg()))} />
                </Box>,
                "Swap colors",
              )}
              <Box style={PALETTE_GRID}>
                {SWATCHES.map((color) => withTooltip(
                  <Box
                    role="button"
                    data-paint-swatch={color}
                    style={{ ...PALETTE_SWATCH, background: color }}
                    onClick={() => setFg(color)}
                    onContextMenu={(e: MouseEvent) => { e.preventDefault(); setBg(color); }}
                  />,
                  color,
                ))}
              </Box>
            </Box>
          </Box>
        </Box>
        <Statusbar>
          <Text style={STATUS_NAME}>{() => toolLabel()}</Text>
          <Text style={STATUS_COORDS}>{() => coords()}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
