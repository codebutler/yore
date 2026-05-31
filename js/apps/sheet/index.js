// Sheet — spreadsheet for the Work category. One window per VFS inode,
// JSON body, debounced save. Mirrors the Write app's lifecycle but the
// content surface is a <table> grid + an absolutely-positioned overlay
// for clipart/FancyText shapes that float on top of cells.
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Sheet drives mountWindow directly per
// file but builds each window's body declaratively via the pc-ui widget catalog.
// Reactive state (createMutable on entry.ui) drives the banner, status
// bar text, active cell-ref label, toolbar [is-active] flags, and the
// writable flag (which disables every chrome control via reactive
// `disabled`). The cell grid + overlay stay imperative inside a ref-
// captured host — they're a 2600-cell table with per-cell rebuild on
// edit, plus an absolutely-positioned image overlay manipulated by raw
// pointer events: exactly the shape the declarative layer is a poor
// fit for. `entry.state` (the sheet data model — cells/cols/rows/
// images) stays a plain object because overlay.js and share.js
// (intentionally cross-module APIs) read/write it directly.

import { createMutable } from "solid-js";
import {
  importCss,
  Statusbar,
  Box,
  Label,
  Icon,
  Button,
  TextField,
  Toolbar,
  ShareStatus,
  styled,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { tooltip } from "../../tooltip.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// Grid + overlay CSS — the spreadsheet table and its image overlay are
// built imperatively (per-cell <td>, per-image <div>) so the rules can't
// live on pc-ui widget call sites. We embed the CSS as a JS string and
// adopt it via a constructable stylesheet into each window's shadow
// root (the manifest's `styles:` array does the adoption).
const SHEET_GRID_CSS = `
.sheet-grid {
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  /* table-layout: fixed only takes effect when width is not auto;
     max-content sums the <col> widths so column resizing actually
     changes the rendered width instead of squishing to fit. */
  width: max-content;
  font-size: 12px;
  color: rgb(var(--c-fg));
  background: var(--bg-window);
}
.sheet-grid th,
.sheet-grid td {
  border-right: 1px solid rgb(var(--c-accent) / 0.15);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.15);
  padding: 0;
  min-width: 24px;
  height: 22px;
  box-sizing: border-box;
  overflow: hidden;
  white-space: nowrap;
}
.sheet-grid thead th {
  background: rgb(var(--c-accent) / 0.08);
  color: rgb(var(--c-fg));
  font-family: 'VT323', monospace;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  position: sticky;
  top: 0;
  z-index: 2;
  border-right: 1px solid rgb(var(--c-accent) / 0.3);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.sheet-grid tbody th {
  background: rgb(var(--c-accent) / 0.08);
  color: rgb(var(--c-fg));
  font-family: 'VT323', monospace;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  position: sticky;
  left: 0;
  z-index: 1;
  border-right: 1px solid rgb(var(--c-accent) / 0.3);
  width: 36px;
  min-width: 36px;
}
.sheet-grid thead th.sheet-corner {
  left: 0;
  z-index: 3;
  width: 36px;
  min-width: 36px;
}
.sheet-grid td.sheet-cell {
  cursor: var(--cursor-cell);
  background: var(--bg-window);
}
.sheet-grid td.sheet-cell .sheet-cell-text {
  display: block;
  padding: 2px 6px;
  min-height: 18px;
  line-height: 18px;
  box-sizing: border-box;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.sheet-grid td.sheet-cell.active {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: -2px;
  position: relative;
  z-index: 1;
}
.sheet-grid td.sheet-cell.in-range {
  background: rgb(var(--c-accent) / 0.12);
}
.sheet-grid td.sheet-cell.in-range.active {
  background: var(--bg-window);
}
.sheet-grid td.sheet-cell.active .sheet-fill-handle {
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 8px;
  height: 8px;
  background: rgb(var(--c-accent));
  border: 1px solid var(--bg-window);
  cursor: var(--cursor-crosshair);
  z-index: 2;
}
.sheet-grid td.sheet-cell.editing {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: -2px;
  background: var(--bg-window);
}
.sheet-grid td.sheet-cell[data-align="center"] .sheet-cell-text { text-align: center; }
.sheet-grid td.sheet-cell[data-align="right"]  .sheet-cell-text { text-align: right; }
.sheet-grid td.sheet-cell[data-bold="1"]   .sheet-cell-text { font-weight: 700; }
.sheet-grid td.sheet-cell[data-italic="1"] .sheet-cell-text { font-style: italic; }
.sheet-grid td.sheet-cell.error .sheet-cell-text { color: rgb(200, 60, 60); }
.sheet-grid thead th .sheet-resize-col {
  position: absolute;
  top: 0;
  right: 0;
  width: 4px;
  height: 100%;
  cursor: var(--cursor-col-resize);
}
.sheet-grid tbody th .sheet-resize-row {
  position: absolute;
  left: 0;
  bottom: 0;
  width: 100%;
  height: 4px;
  cursor: var(--cursor-row-resize);
}
.sheet-overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 4;
}
.sheet-overlay .sheet-image {
  position: absolute;
  pointer-events: auto;
  cursor: var(--cursor-grab);
  box-sizing: border-box;
}
.sheet-overlay .sheet-image.dragging { cursor: var(--cursor-grabbing); }
.sheet-overlay .sheet-image.selected {
  outline: 2px dashed rgb(var(--c-accent));
  outline-offset: 2px;
}
.sheet-overlay .sheet-image > img,
.sheet-overlay .sheet-image > svg {
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}
.sheet-overlay .sheet-handle {
  position: absolute;
  width: 8px;
  height: 8px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent));
  pointer-events: auto;
}
.sheet-overlay .sheet-handle.nw { top: -5px; left: -5px;     cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-handle.ne { top: -5px; right: -5px;    cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.sw { bottom: -5px; left: -5px;  cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.se { bottom: -5px; right: -5px; cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-image-popover {
  position: absolute;
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.5);
  z-index: 5;
  pointer-events: auto;
}
/* \`display: flex\` above outranks the UA \`[hidden]\` rule, so the JS
   \`el.hidden = true\` (deselect / delete) couldn't dismiss the popover —
   it stayed stuck on the grid after an image was inserted. */
.sheet-overlay .sheet-image-popover[hidden] { display: none; }
.sheet-overlay .sheet-image-btn {
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-button);
  color: rgb(var(--c-fg));
  width: 26px;
  height: 22px;
  font-size: 12px;
  cursor: var(--cursor-pointer);
}
.sheet-overlay .sheet-image-btn:hover { background: rgb(var(--c-accent) / 0.15); }
`;

// Build the constructable stylesheet once. Adopted into every sheet
// window's shadow root via mountWindow's `styles:` array.
const sheetGridSheet = (() => {
  if (typeof CSSStyleSheet !== "function") return Promise.resolve(null);
  const s = new CSSStyleSheet();
  try {
    s.replaceSync(SHEET_GRID_CSS);
  } catch {
    s.replace(SHEET_GRID_CSS).catch(() => {});
  }
  return Promise.resolve(s);
})();

// ── styled() shapes ─────────────────────────────────────────────────────
// Module-top styled() helpers for the sheet chrome. The body wraps a
// column-flex container fill the cb-window; the toolbar / formula bar /
// grid wrapper / statusbar stack vertically inside it.

const BodyShell = styled(Box, {
  width: "100%",
  height: "100%",
  minWidth: 0,
  minHeight: 0,
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
});

// Banner above the toolbar — visible only when a banner message is set
// (peer disconnected / read-only / connecting). Box + Text rather than
// the Label widget so the styled() base properly merges (Label doesn't
// expose a `style:` channel).
const Banner = styled(Box, {
  flex: "0 0 auto",
  padding: "4px 10px",
  background: "rgb(var(--c-accent) / 0.08)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  color: "rgb(var(--c-fg))",
  fontSize: "12px",
});

// 1-px vertical separator between toolbar groups.
const ToolbarDivider = styled(Box, {
  width: "1px",
  alignSelf: "stretch",
  background: "rgb(var(--c-accent) / 0.25)",
  margin: "2px 2px",
});

// "A1" cell-reference label on the left of the toolbar. Box + Text so
// the styled() base flows through (Label drops `style:` on the floor).
const CellRef = styled(Box, {
  minWidth: "48px",
  padding: "0 6px",
  height: "22px",
  lineHeight: "22px",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  fontFamily: "'VT323', monospace",
  fontSize: "14px",
  textAlign: "center",
});

// Formula bar wrapper — sits between the toolbar and the grid.
const FormulaBar = styled(Box, {
  flex: "0 0 auto",
  display: "flex",
  alignItems: "stretch",
  background: "var(--bg-window)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
});

// "fx" label on the left of the formula bar. Box + literal text child
// so the styled() base flows through.
const FormulaLabel = styled(Box, {
  width: "36px",
  textAlign: "center",
  lineHeight: "22px",
  fontSize: "12px",
  fontStyle: "italic",
  color: "rgb(var(--c-fg) / 0.7)",
  borderRight: "1px solid rgb(var(--c-accent) / 0.25)",
  background: "rgb(var(--c-accent) / 0.04)",
});

// TextField doesn't expose a `style:` channel; the formula input's
// look (flex, height, transparent bg) is set imperatively on the
// captured <input> ref — see the call site below.
const FORMULA_INPUT_STYLE = {
  flex: "1 1 auto",
  minWidth: "0",
  height: "22px",
  border: "0",
  padding: "0 6px",
  background: "transparent",
  color: "rgb(var(--c-fg))",
  fontSize: "12px",
  outline: "none",
};

// Grid wrapper provides the scroll region. min-width:0 / min-height:0
// break the default flex `min-content` rule so the table's intrinsic
// width can't inflate the parent past the cb-window's bounds.
const GridWrap = styled(Box, {
  flex: "1 1 auto",
  minWidth: 0,
  minHeight: 0,
  overflow: "hidden",
  position: "relative",
});

const GridScroller = styled(Box, {
  width: "100%",
  height: "100%",
  overflow: "auto",
  position: "relative",
});

// Statusbar — left-aligned summary + right-aligned path, ShareStatus
// chip at the far right.
const SheetStatusbar = styled(Statusbar, {
  justifyContent: "space-between",
  gap: 12,
});

// Statusbar path label — ellipsizes when the path is too long. Box +
// reactive text-child so the styled() base actually applies (Label
// drops `style:`); behaves like a Label call site otherwise.
const PathLabel = styled(Box, {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
});

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { restoreRange } from "../../shadow-selection.js";
import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { recalc } from "./formula.js";
import { markDocumentEdited } from "../../document-window.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";
import { createHistory, historyKeydown } from "../../undo-history.js";

const SAVE_DEBOUNCE_MS = 400;

const DEFAULT_COLS = 26;
const DEFAULT_ROWS = 100;
const DEFAULT_COL_WIDTH = 80;
const DEFAULT_ROW_HEIGHT = 22;
const HEADER_COL_WIDTH = 36;

// Number-format buttons rendered into the toolbar. Each spec drives a
// single applyCellMutation toggling `cell.fmt` on the active cell /
// selection. The is-active class on the rendered button reflects
// entry.ui.activeFmt.
const NUMFMT_BTNS = [
  { fmt: "number", icon: "hash", title: "Number" },
  { fmt: "currency", icon: "pixelarticons/v1:dollar", title: "Currency" },
  { fmt: "percent", icon: "pixelarticons/v1:percent", title: "Percent" },
];

// Style buttons (bold/italic). is-active reflects entry.ui.activeCmds.
const STYLE_BTNS = [
  { cmd: "bold", icon: "hackernoon/solid:bold-solid", title: "Bold" },
  { cmd: "italic", icon: "hackernoon/solid:italics-solid", title: "Italic" },
];

// Alignment buttons. is-active reflects entry.ui.activeCmds.
const ALIGN_BTNS = [
  { cmd: "alignLeft", icon: "text-align-left", title: "Align left" },
  { cmd: "alignCenter", icon: "text-align-center", title: "Align center" },
  { cmd: "alignRight", icon: "text-align-right", title: "Align right" },
];

const STYLE_MUTATORS = {
  bold: (c) => {
    c.bold = !c.bold;
  },
  italic: (c) => {
    c.italic = !c.italic;
  },
  alignLeft: (c) => {
    c.align = c.align === "left" ? undefined : "left";
  },
  alignCenter: (c) => {
    c.align = c.align === "center" ? undefined : "center";
  },
  alignRight: (c) => {
    c.align = c.align === "right" ? undefined : "right";
  },
};

// Per-window state lives on `win._instance`. Framework caches by
// (app, instanceKey=id).

function liveSheets() {
  return getAllInstanceWindows("sheet");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

export function create() {
  const sheetDocumentCfg = {
    type: "sheet",
    appLabel: "Sheet",
    fileIcon: "px-grid-2x2",
    folderIcon: "px-grid-2x2",
    draftBody: () => ({
      type: "sheet",
      creator: "sheet",
      body: emptyBodyJson(),
    }),
    open: (p) => show(p),
    exporter: {
      formats: ["pdf", "csv"],
      async build(win, format) {
        const entry = win._instance;
        if (!entry) return null;
        if (format === "csv") return toCsv(entry);
        const { pdfFromTallElement } = await import("../../export-pdf.js");
        return pdfFromTallElement(buildExportTable(entry), { background: "#ffffff" });
      },
    },
    extraMenuItems: (win) => [
      { type: "separator" },
      {
        label: win._instance?.shareMod?.isSharing(win._instance) ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  // Collab module is lazy — the network stack stays offline until the user
  // actually starts a collab. Cached for this app instance's lifetime.
  let _share = null;
  async function shareModule() {
    if (!_share) _share = await import("./share.js");
    return _share;
  }

  async function onShareClick(entry) {
    if (!entry) return;
    const mod = await shareModule();
    entry.shareMod = mod;
    if (mod.isSharing(entry)) {
      await mod.stopSharing(entry);
      return;
    }
    const link = await mod.startHost(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "sheet",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  function onShareStatus(entry, s) {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.shareStatusEl?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
    const editable = state === "connected";
    setPeerEditable(entry, editable);
    entry.ui.bannerText =
      state === "connecting"
        ? "Connecting to host…"
        : editable
          ? null
          : "Host disconnected — this session is read only.";
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatusEl?.clear();
    if (!entry.isPeer) applyWritability(entry);
  }

  function setPeerTitle(entry, name) {
    if (!entry.win || !name) return;
    entry.win.setTitle(String(name));
  }

  // Toggle a peer window between editable and read-only as the session
  // connects / drops. Flipping entry.ui.writable cascades through every
  // chrome control's `disabled` thunk via Solid.
  function setPeerEditable(entry, editable) {
    // Mirror BOTH: ui.writable drives chrome reactivity (toolbar
    // disabled / formula-bar readOnly), entry.writable is the legacy
    // gate read by the imperative cell-mutation paths
    // (applyCellMutation / setCellValue / enterEdit / flushSave /
    // start*Resize / dblclick). Updating only ui would unlock the
    // chrome but silently drop every write.
    entry.writable = editable;
    entry.ui.writable = editable;
  }

  // Mount a transient fileless window for a joining peer. No instanceKey →
  // fresh window; no document config → no draft/rename/recents.
  async function mountPeerWindow(descriptor) {
    bindLifecycleListeners();
    const win = await mountWindow({
      app: "sheet",
      title: "sheet-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      width: 720,
      height: 460,
      isolated: true,
      styles: [appBodySheet, sheetGridSheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id: null, path: null, isPeer: true });
        mountedWin._instance = entry;
        mountBody(entry);
        entry.ready = wireSheetWindow(entry, { peer: true })
          .then(async () => {
            const mod = await shareModule();
            entry.shareMod = mod;
            entry.shareInfo = makeShareInfo({
              app: "sheet",
              role: "peer",
              parentWin: entry.win,
              link: buildJoinUrl({
                scheme: "sheet",
                secret: descriptor.secret,
                hostPubkey: descriptor.hostPubkey,
              }),
              onStop: () => mod.stopSharing(entry),
            });
            await mod.startPeer(entry, descriptor, {
              onStatus: (s) => onShareStatus(entry, s),
              onStop: () => {
                try {
                  entry.shareInfo?.close();
                } catch {}
                entry.shareInfo = null;
                try {
                  entry.win.dataset.closed = "1";
                } catch {}
                hideWindowGroup(entry.win);
              },
            });
          })
          .catch((e) => console.error("[sheet] peer join failed:", e));
      },
    });
    showWindowGroup(win);
  }

  async function openUrl(url) {
    const u = url instanceof URL ? url : null;
    if (!u) {
      show();
      return;
    }
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.js");
    const params = parseJoinParams(u);
    if (!params) {
      show();
      return;
    }
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveSheets()) flushSave(win._instance);
  };

  function isVisible() {
    return liveSheets().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "sheet") return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      // Stop any active collab so peers are notified when the owner closes.
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
      // Tear down the Solid root so reactive bindings / effects are GC'd
      // along with the cb-window.
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
    });
    window.addEventListener("pagehide", onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (getAllInstanceWindows("sheet").length === 0) {
        const opened = await restoreDrafts(sheetDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(sheetDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[sheet] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, {
        type: "sheet",
        creator: "sheet",
        body: emptyBodyJson(),
      });
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "sheet",
      instanceKey: id,
      title: "sheet:" + id,
      label: pathLabel(entryStat.path),
      document: sheetDocumentCfg,
      minimized: true,
      width: 720,
      height: 460,
      isolated: true,
      styles: [appBodySheet, sheetGridSheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id, path: entryStat.path });
        mountedWin._instance = entry;
        mountBody(entry);
        entry.ready = wireSheetWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
  }

  function hide() {
    for (const win of liveSheets()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try {
      _share?.stopActive();
    } catch {}
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  // ── declarative body component ────────────────────────────────────────

  function SheetBody(entry) {
    const ui = entry.ui;

    return BodyShell(
      {
        ref: (el) => {
          entry.bodyEl = el;
        },
      },
      Banner(
        { hidden: () => ui.bannerText == null },
        () => ui.bannerText || "",
      ),
      Toolbar(
        {
          // The renderer's writeStyleProp() resets `el.className` after
          // the class attr was stamped, dropping `pcui-toolbar`. We
          // restate the must-have defaults (the toolbar widget's
          // baseline display/gap/padding/etc) here so the chrome looks
          // right, plus the sheet-specific flexWrap/rowGap/font-size.
          style: {
            display: "flex",
            alignItems: "center",
            flex: "0 0 auto",
            minHeight: "30px",
            gap: 4,
            padding: "4px 6px",
            borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
            background: "rgb(var(--c-accent) / 0.04)",
            boxSizing: "border-box",
            minWidth: 0,
            overflow: "hidden",
            flexWrap: "wrap",
            rowGap: "4px",
            fontSize: "12px",
          },
        },
        CellRef(null, () => ui.cellRef),
        ToolbarDivider(null),
        ...STYLE_BTNS.map((spec) => cmdBtn(entry, spec)),
        ToolbarDivider(null),
        ...ALIGN_BTNS.map((spec) => cmdBtn(entry, spec)),
        ToolbarDivider(null),
        ...NUMFMT_BTNS.map((spec) => fmtBtn(entry, spec)),
        ToolbarDivider(null),
        iconBtn({
          icon: "sparkles",
          title: "Insert FancyText",
          disabled: () => !ui.writable,
          onClick: async () => {
            const { insertFancyText } = await import("./overlay.js");
            insertFancyText(entry);
          },
        }),
        iconBtn({
          icon: "image",
          title: "Insert Clipart",
          disabled: () => !ui.writable,
          onClick: async () => {
            const { insertClipart } = await import("./overlay.js");
            insertClipart(entry);
          },
        }),
      ),
      FormulaBar(
        null,
        FormulaLabel(null, "fx"),
        TextField({
          placeholder: "",
          readOnly: () => !ui.writable,
          // The input's .value is driven imperatively from setActive
          // (single source of truth for "what's in the active cell").
          // Not bound back here so the user's in-progress typing isn't
          // clobbered by a re-render.
          // TextField doesn't expose a `style:` channel; we set the
          // inline look on the captured <input> ref.
          ref: (el) => {
            entry.formulaInput = el;
            Object.assign(el.style, FORMULA_INPUT_STYLE);
          },
        }),
      ),
      GridWrap(
        null,
        GridScroller({
          ref: (el) => {
            // The grid (2.6k cells, per-cell paint on edit) and the
            // image overlay stay imperative inside this host. We stamp
            // the bones here so the refs are captured on first render;
            // renderGrid() / overlay.mountOverlay() fill them in later.
            // The `.sheet-grid` / `.sheet-overlay` selectors used here
            // are styled by SHEET_GRID_CSS (constructable stylesheet
            // adopted into the shadow root via mountWindow `styles:`).
            entry.gridHost = el;
            const table = document.createElement("table");
            table.className = "sheet-grid";
            table.appendChild(document.createElement("thead"));
            table.appendChild(document.createElement("tbody"));
            el.appendChild(table);
            const overlay = document.createElement("div");
            overlay.className = "sheet-overlay";
            el.appendChild(overlay);
            entry.grid = table;
            entry.overlay = overlay;
          },
        }),
      ),
      SheetStatusbar(
        null,
        Label({ text: () => ui.statusSummary }),
        PathLabel(null, () => ui.statusPath),
        ShareStatus({
          hidden: true,
          ref: (el) => {
            entry.shareStatusEl = el;
            el.addEventListener("click", () => entry.shareInfo?.toggle());
          },
        }),
      ),
    );
  }

  // Toolbar button bound to a number-format toggle (number/currency/
  // percent). `data-active` reflects entry.ui.activeFmt — the global
  // `.cb-toolbar-btn[data-active="true"]` rule in the toolbar widget's
  // stylesheet (toolbar.js's TOOLBAR_CSS) gives it the pressed look.
  function fmtBtn(entry, { fmt, icon, title }) {
    return iconBtn({
      icon,
      title,
      "data-fmt": fmt,
      active: () => entry.ui.activeFmt === fmt,
      disabled: () => !entry.ui.writable,
      onClick: () => {
        applyCellMutation(entry, (cell) => {
          cell.fmt = cell.fmt === fmt ? undefined : fmt;
        });
      },
    });
  }

  // Toolbar button bound to a style/align toggle (bold/italic/align*).
  function cmdBtn(entry, { cmd, icon, title }) {
    return iconBtn({
      icon,
      title,
      "data-cmd": cmd,
      active: () => !!entry.ui.activeCmds[cmd],
      disabled: () => !entry.ui.writable,
      onClick: () => applyCellMutation(entry, STYLE_MUTATORS[cmd]),
    });
  }

  // Toolbar icon button. Wraps the Button widget — the `active` prop
  // flips the shared `is-active` class via Button's state hook. Since
  // passing `style:` to Button would override its recipe-derived style
  // (Button's `...passthrough` spreads after its own `style` in h's
  // props bag), we apply the sheet-specific sizing imperatively on the
  // captured ref.
  function iconBtn(opts) {
    const { icon, title, onClick, disabled, active, ref, ...rest } = opts;
    return Button({
      onClick,
      disabled,
      active,
      ref: (el) => {
        // Compact toolbar sizing — 22px high to match the cell-ref pill.
        el.style.height = "22px";
        el.style.minWidth = "22px";
        el.style.fontSize = "12px";
        if (title) tooltip(el, title);
        if (typeof ref === "function") ref(el);
      },
      label: Icon({ name: icon, size: 14 }),
      ...rest,
    });
  }

  // Construct the per-window state container. `state` is the sheet's
  // plain-object data model (cells/cols/rows/images) — overlay.js and
  // share.js read/write `entry.state` directly, so it stays non-reactive.
  // `ui` is the reactive Solid mutable that drives the body component's
  // bindings (banner, statusbar, toolbar [is-active], formula readOnly).
  function makeEntry(win, root, { id, path, isPeer = false }) {
    const ui = createMutable({
      /** @type {string|null} */
      bannerText: null,
      writable: true,
      cellRef: "A1",
      statusPath: path || "",
      statusSummary: "",
      // Active number-format on the focused cell ("number" | "currency" |
      // "percent" | null).
      /** @type {string | null} */
      activeFmt: null,
      // Active style/align toggles on the focused cell, keyed by the
      // button's `cmd` string.
      /** @type {Record<string, boolean>} */
      activeCmds: {},
    });
    return {
      win,
      root,
      ui,
      id,
      isPeer,
      // Path is a plain field — only changes from the followById hook
      // (rename) and the initial mount; not a hot reactive read.
      path,
      // Refs captured by ref-callbacks during mountBody.
      bodyEl: null,
      formulaInput: null,
      gridHost: null,
      grid: null,
      overlay: null,
      shareStatusEl: null,
      // Imperative state populated by wireSheetWindow.
      saveTimer: null,
      disposeRoot: null,
      // Per-window sheet data model — `state` to preserve the legacy
      // shape that overlay.js / share.js read directly.
      state: emptyBody(),
      active: { col: 1, row: 1 },
      // Mirror writable on the entry root so legacy helpers that read
      // entry.writable keep working without churn (the source of truth
      // is ui.writable; applyWritability + setPeerEditable update both).
      writable: true,
    };
  }

  // Render the declarative shell into the .pcui-app-body container. The
  // active emotion css instance lives on the per-window shadow root so
  // emotion's generated classes land in the right sheet.
  function mountBody(entry) {
    activeWin.current = entry.win;
    activeCss.current = makeEmotionInstance(/** @type {any} */ (entry.win).$root);
    try {
      const container = entry.root.querySelector(".pcui-app-body");
      entry.disposeRoot = render(() => SheetBody(entry), container);
    } finally {
      activeWin.current = null;
      activeCss.current = null;
    }
  }

  async function wireSheetWindow(entry, opts = {}) {
    // Explicit initial size — without this the table's intrinsic width
    // (26 cols × default 80 px = >2000 px) inflates the window past the
    // viewport and makes dragging feel like resize. On mobile the
    // auto-maximize from app-mount fills the viewport instead.
    if (!isMobile()) {
      entry.win.style.width = "720px";
      entry.win.style.height = "460px";
    }

    if (!opts.peer) await loadInto(entry);
    applyWritability(entry);
    entry.history = createHistory({
      snapshot: () => serializeBody(entry),
      restore: (snap) => restoreFromSnapshot(entry, snap),
      // Disabled during a live collab session — a whole-state restore would
      // clobber peers' concurrent edits; the Yjs binding owns undo then.
      enabled: () => !entry.shareMod?.isSharing(entry),
      max: UNDO_MAX,
    });
    entry.win._history = entry.history;
    renderGrid(entry);
    setActive(entry, entry.active.col, entry.active.row);
    updateStatus(entry);
    wireGrid(entry);
    wireFormulaBar(entry);
    wireOverlay(entry);
    refreshToolbarActiveState(entry);

    if (opts.peer) {
      // Peer window: no file. Starts read-only until the session connects;
      // sync brings down the host's cells and onShareStatus flips editing.
      entry.writable = false;
      entry.ui.writable = false;
      return;
    }

    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.path = newPath;
          updateTitle(entry);
          applyWritability(entry);
          updateStatus(entry);
        },
        onGone: () => {
          hideWindowGroup(entry.win);
          entry.unfollow?.();
        },
      }),
    );
  }

  function wireGrid(entry) {
    // Grid must be focusable to receive keydown when no cell is being
    // edited. Editing puts focus on the contenteditable span instead.
    entry.grid.setAttribute("tabindex", "0");
    wireResize(entry);

    // Cell click / drag-select. Resize handles consume their own
    // pointerdown via the wireResize path above; we treat anything not
    // a handle as a cell selection start.
    entry.grid.addEventListener("pointerdown", (e) => {
      if (
        e.target.classList.contains("sheet-resize-col") ||
        e.target.classList.contains("sheet-resize-row")
      )
        return;
      const td = e.target.closest("td.sheet-cell");
      if (!td) return;
      if (entry.editingTd && entry.editingTd !== td) commitEdit(entry, 0, 0);
      const col = +td.dataset.col;
      const row = +td.dataset.row;
      if (e.shiftKey && entry.active) {
        // Extend selection from current active to clicked cell.
        setSelection(entry, entry.active.col, entry.active.row, col, row);
        entry.grid.focus();
        return;
      }
      clearSelection(entry);
      setActive(entry, col, row);
      entry.grid.focus();
      // Drag to extend.
      const startCol = col,
        startRow = row;
      let _dragged = false;
      const move = (mv) => {
        const t = document.elementFromPoint(mv.clientX, mv.clientY);
        const otd = /** @type {HTMLElement | null} */ (
          t && t.closest && t.closest("td.sheet-cell")
        );
        if (!otd || otd === entry.grid) return;
        const oc = +otd.dataset.col,
          or = +otd.dataset.row;
        if (oc === startCol && or === startRow) return;
        _dragged = true;
        setSelection(entry, startCol, startRow, oc, or);
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
    });

    entry.grid.addEventListener("dblclick", (e) => {
      const td = e.target.closest("td.sheet-cell");
      if (!td || entry.writable === false) return;
      enterEdit(entry, +td.dataset.col, +td.dataset.row);
    });

    entry.grid.addEventListener("keydown", (e) => {
      if (historyKeydown(entry.history, e)) return;
      handleGridKey(entry, e);
    });
  }

  async function wireOverlay(entry) {
    const overlay = await import("./overlay.js");
    overlay.mountOverlay(entry);
    // Clicks inside the overlay are handled by overlay.js (per-image
    // pointerdown). Clicks elsewhere in the grid drop the selection.
    entry.grid.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".sheet-image")) return;
      overlay.clearOverlaySelection(entry);
    });
  }

  function wireFormulaBar(entry) {
    const input = entry.formulaInput;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const { col, row } = entry.active;
        setCellValue(entry, col, row, input.value);
        entry.grid.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        const ref = cellRef(entry.active.col, entry.active.row);
        const cell = entry.state.cells[ref];
        input.value = cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v);
        entry.grid.focus();
      }
    });
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    entry.writable = writable;
    entry.ui.writable = writable;
    if (entry.isPeer) return;
    entry.ui.bannerText = writable
      ? null
      : "Read only — this file lives on another machine.";
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}

// Re-render the whole grid after entry.state was replaced from outside
// the normal edit path (a collab remote apply). Recomputes formulas,
// refreshes column/row sizes and cell contents in place (preserving the
// active cell and any cell being edited locally), and re-renders floating
// images. Never schedules a save — the change came from a peer.
export function applyCollabState(entry) {
  try {
    recalc(entry.state);
  } catch (err) {
    console.error("[sheet] recalc on collab apply failed:", err);
  }
  for (const colEl of entry.grid.querySelectorAll("colgroup col[data-col]")) {
    colEl.style.width = colWidth(entry, +(/** @type {HTMLElement} */ (colEl).dataset.col)) + "px";
  }
  for (const tr of entry.grid.querySelectorAll("tbody tr[data-row]")) {
    /** @type {HTMLElement} */ (tr).style.height =
      rowHeight(entry, +(/** @type {HTMLElement} */ (tr).dataset.row)) + "px";
  }
  const tbody = entry.grid.querySelector("tbody");
  if (tbody) {
    for (const td of tbody.querySelectorAll("td.sheet-cell")) {
      if (td === entry.editingTd) continue; // don't clobber an in-progress edit
      paintCell(
        entry,
        td,
        +(/** @type {HTMLElement} */ (td).dataset.col),
        +(/** @type {HTMLElement} */ (td).dataset.row),
      );
    }
  }
  import("./overlay.js").then((o) => o.renderAll(entry)).catch(() => {});
  if (!entry.editingTd) setActive(entry, entry.active.col, entry.active.row);
  updateStatus(entry);
}

function emptyBody() {
  return { version: 1, cells: {}, cols: {}, rows: {}, images: [] };
}

function emptyBodyJson() {
  return JSON.stringify(emptyBody());
}

async function loadInto(entry) {
  try {
    const rec = await readById(entry.id);
    const raw = rec?.body || emptyBodyJson();
    const parsed = JSON.parse(raw);
    entry.state = normalizeState(parsed);
  } catch (err) {
    console.error("[sheet] body parse failed:", err);
    entry.state = emptyBody();
  }
  // Refresh computed values from formula sources. Stored `v` survives
  // for peers that can't recalc, but local opens always recompute.
  try {
    recalc(entry.state);
  } catch (err) {
    console.error("[sheet] recalc on load failed:", err);
  }
}

function normalizeState(s) {
  return {
    version: 1,
    cells: isObject(s?.cells) ? s.cells : {},
    cols: isObject(s?.cols) ? s.cols : {},
    rows: isObject(s?.rows) ? s.rows : {},
    images: Array.isArray(s?.images) ? s.images : [],
  };
}

function isObject(v) {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

export function colLetter(idx) {
  let s = "";
  let n = idx;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function letterCol(letters) {
  let n = 0;
  for (const c of letters.toUpperCase()) {
    if (c < "A" || c > "Z") return 0;
    n = n * 26 + (c.charCodeAt(0) - 64);
  }
  return n;
}

export function cellRef(col, row) {
  return colLetter(col) + row;
}

export function parseRef(ref) {
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(String(ref || "").toUpperCase());
  if (!m) return null;
  const col = letterCol(m[1]);
  const row = Number(m[2]);
  if (!col || !row) return null;
  return { col, row };
}

function colWidth(entry, col) {
  const letter = colLetter(col);
  return entry.state.cols[letter] || DEFAULT_COL_WIDTH;
}

function rowHeight(entry, row) {
  return entry.state.rows[String(row)] || DEFAULT_ROW_HEIGHT;
}

function renderGrid(entry) {
  const thead = entry.grid.querySelector("thead");
  const tbody = entry.grid.querySelector("tbody");
  while (thead.firstChild) thead.removeChild(thead.firstChild);
  while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

  const cols = DEFAULT_COLS;
  const rows = DEFAULT_ROWS;

  let colgroup = entry.grid.querySelector("colgroup");
  if (!colgroup) {
    colgroup = document.createElement("colgroup");
    entry.grid.insertBefore(colgroup, thead);
  }
  while (colgroup.firstChild) colgroup.removeChild(colgroup.firstChild);
  const corner = document.createElement("col");
  corner.style.width = HEADER_COL_WIDTH + "px";
  colgroup.appendChild(corner);
  for (let c = 1; c <= cols; c++) {
    const colEl = document.createElement("col");
    colEl.style.width = colWidth(entry, c) + "px";
    colEl.dataset.col = String(c);
    colgroup.appendChild(colEl);
  }

  const headRow = document.createElement("tr");
  const cornerTh = document.createElement("th");
  cornerTh.className = "sheet-corner";
  headRow.appendChild(cornerTh);
  for (let c = 1; c <= cols; c++) {
    const th = document.createElement("th");
    th.textContent = colLetter(c);
    th.dataset.col = String(c);
    const grip = document.createElement("span");
    grip.className = "sheet-resize-col";
    grip.dataset.col = String(c);
    th.appendChild(grip);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);

  for (let r = 1; r <= rows; r++) {
    const tr = document.createElement("tr");
    tr.dataset.row = String(r);
    tr.style.height = rowHeight(entry, r) + "px";
    const rowTh = document.createElement("th");
    rowTh.textContent = String(r);
    rowTh.dataset.row = String(r);
    const grip = document.createElement("span");
    grip.className = "sheet-resize-row";
    grip.dataset.row = String(r);
    rowTh.appendChild(grip);
    tr.appendChild(rowTh);
    for (let c = 1; c <= cols; c++) {
      const td = document.createElement("td");
      td.className = "sheet-cell";
      td.dataset.col = String(c);
      td.dataset.row = String(r);
      const span = document.createElement("span");
      span.className = "sheet-cell-text";
      td.appendChild(span);
      paintCell(entry, td, c, r);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function paintCell(entry, td, col, row) {
  const ref = cellRef(col, row);
  const cell = entry.state.cells[ref];
  const span = td.querySelector(".sheet-cell-text");
  if (!cell) {
    span.textContent = "";
    delete td.dataset.bold;
    delete td.dataset.italic;
    delete td.dataset.align;
    td.classList.remove("error");
    return;
  }
  span.textContent = formatValue(cell);
  td.dataset.bold = cell.bold ? "1" : "";
  td.dataset.italic = cell.italic ? "1" : "";
  if (cell.align) td.dataset.align = cell.align;
  else delete td.dataset.align;
  td.classList.toggle("error", typeof cell.v === "string" && cell.v.startsWith("#"));
}

// Render `cell.v` for display. Errors and explicit strings pass
// through unchanged; numeric values respect cell.fmt.
function formatValue(cell) {
  if (cell.v == null) return "";
  if (typeof cell.v === "string") return cell.v; // including '#...' errors
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  if (typeof cell.v !== "number" || !Number.isFinite(cell.v)) return String(cell.v);
  switch (cell.fmt) {
    case "currency":
      return (
        "$" +
        cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      );
    case "percent":
      return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%";
    case "number":
      return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
  }
  return String(cell.v);
}

function cellTd(entry, col, row) {
  return entry.grid.querySelector('td.sheet-cell[data-col="' + col + '"][data-row="' + row + '"]');
}

function setActive(entry, col, row) {
  col = Math.max(1, Math.min(DEFAULT_COLS, col));
  row = Math.max(1, Math.min(DEFAULT_ROWS, row));
  const prev = entry.active;
  if (prev) {
    const prevTd = cellTd(entry, prev.col, prev.row);
    if (prevTd) {
      prevTd.classList.remove("active");
      prevTd.querySelector(".sheet-fill-handle")?.remove();
    }
  }
  entry.active = { col, row };
  const td = cellTd(entry, col, row);
  td?.classList.add("active");
  if (td) ensureFillHandle(entry, td);
  entry.ui.cellRef = cellRef(col, row);
  if (entry.formulaInput) {
    const cell = entry.state.cells[cellRef(col, row)];
    entry.formulaInput.value = cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v);
  }
  td?.scrollIntoView({ block: "nearest", inline: "nearest" });
  refreshToolbarActiveState(entry);
}

// ── Multi-cell selection ──────────────────────────────────────────────
//
// entry.selection is null when only one cell is selected (the active
// cell). Otherwise it's a { startCol, startRow, endCol, endRow } rect;
// the active cell stays at (startCol, startRow). Range-aware ops
// (format / style buttons, Delete, fill-handle) iterate the cells
// inside the rect; everything else (edit, navigation) acts on `active`
// only.

function clearSelection(entry) {
  if (!entry.selection) return;
  for (const td of entry.grid.querySelectorAll("td.sheet-cell.in-range")) {
    td.classList.remove("in-range");
  }
  entry.selection = null;
}

function setSelection(entry, c0, r0, c1, r1) {
  // Highlight every cell in the rectangle. Active stays where it was.
  clearSelection(entry);
  if (c0 === c1 && r0 === r1) return;
  entry.selection = { startCol: c0, startRow: r0, endCol: c1, endRow: r1 };
  const cc0 = Math.min(c0, c1),
    cc1 = Math.max(c0, c1);
  const rr0 = Math.min(r0, r1),
    rr1 = Math.max(r0, r1);
  for (let r = rr0; r <= rr1; r++) {
    for (let c = cc0; c <= cc1; c++) {
      cellTd(entry, c, r)?.classList.add("in-range");
    }
  }
}

function selectionRange(entry) {
  if (!entry.selection) return null;
  const { startCol, startRow, endCol, endRow } = entry.selection;
  return {
    c0: Math.min(startCol, endCol),
    c1: Math.max(startCol, endCol),
    r0: Math.min(startRow, endRow),
    r1: Math.max(startRow, endRow),
  };
}

// Fill-handle — small square at the bottom-right of the active cell.
// Drag down/right to copy the active cell's value into the swept
// range. v1 is "smear": no pattern detection, no formula translation.
function ensureFillHandle(entry, td) {
  if (entry.writable === false) return;
  let h = td.querySelector(".sheet-fill-handle");
  if (h) return;
  h = document.createElement("div");
  h.className = "sheet-fill-handle";
  td.appendChild(h);
  h.addEventListener("pointerdown", (e) => startFill(entry, td, e));
}

function startFill(entry, sourceTd, e) {
  e.preventDefault();
  e.stopPropagation();
  const srcCol = +sourceTd.dataset.col,
    srcRow = +sourceTd.dataset.row;
  let lastCol = srcCol,
    lastRow = srcRow;
  const move = (mv) => {
    const t = document.elementFromPoint(mv.clientX, mv.clientY);
    const otd = /** @type {HTMLElement | null} */ (t && t.closest && t.closest("td.sheet-cell"));
    if (!otd) return;
    const c = +otd.dataset.col,
      r = +otd.dataset.row;
    if (c === lastCol && r === lastRow) return;
    lastCol = c;
    lastRow = r;
    // Constrain to a single axis — whichever direction moved further
    // from the source. Matches typical spreadsheet fill behaviour.
    let endCol = srcCol,
      endRow = srcRow;
    if (Math.abs(c - srcCol) >= Math.abs(r - srcRow)) endCol = c;
    else endRow = r;
    setSelection(entry, srcCol, srcRow, endCol, endRow);
  };
  const up = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    commitFill(entry, srcCol, srcRow);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
}

function commitFill(entry, srcCol, srcRow) {
  const range = selectionRange(entry);
  if (!range) return;
  const sourceCell = entry.state.cells[cellRef(srcCol, srcRow)];
  entry.history.record();
  for (let r = range.r0; r <= range.r1; r++) {
    for (let c = range.c0; c <= range.c1; c++) {
      if (c === srcCol && r === srcRow) continue;
      const ref = cellRef(c, r);
      if (sourceCell == null) delete entry.state.cells[ref];
      else entry.state.cells[ref] = { ...sourceCell };
    }
  }
  try {
    recalc(entry.state);
  } catch {}
  repaintAllCells(entry);
  scheduleSave(entry);
  updateStatus(entry);
}

function clearSelectionCells(entry) {
  if (entry.writable === false) return;
  // Scan first so an empty selection doesn't push a no-op undo step.
  const refs = [];
  for (const { col, row } of iterSelection(entry)) {
    const ref = cellRef(col, row);
    if (entry.state.cells[ref]) refs.push(ref);
  }
  if (!refs.length) return;
  entry.history.record();
  for (const ref of refs) delete entry.state.cells[ref];
  try {
    recalc(entry.state);
  } catch {}
  repaintAllCells(entry);
  if (entry.formulaInput) entry.formulaInput.value = "";
  scheduleSave(entry);
  updateStatus(entry);
}

function* iterSelection(entry) {
  const r = selectionRange(entry);
  if (!r) {
    yield { col: entry.active.col, row: entry.active.row };
    return;
  }
  for (let rr = r.r0; rr <= r.r1; rr++) {
    for (let cc = r.c0; cc <= r.c1; cc++) yield { col: cc, row: rr };
  }
}

// ── Undo / Redo ────────────────────────────────────────────────────────
// Snapshot-based history via the shared js/undo-history.js manager. The
// per-window manager lives on entry.history (and win._history for the
// document menu); record() is called before every mutation and restore()
// rehydrates a serialized body. Depth capped at UNDO_MAX.
const UNDO_MAX = 50;

// Exported (see the export block) for the overlay module's clipart /
// FancyText mutations so they share this window's history. Thin wrapper
// over the manager installed in wireSheetWindow.
function recordHistory(entry) {
  entry.history?.record();
}

function restoreFromSnapshot(entry, snapshot) {
  try {
    entry.state = normalizeState(JSON.parse(snapshot));
    recalc(entry.state);
  } catch (err) {
    console.error("[sheet] restore failed:", err);
    return;
  }
  renderGrid(entry);
  setActive(entry, entry.active.col, entry.active.row);
  import("./overlay.js").then((o) => o.renderAll(entry));
  scheduleSave(entry);
  updateStatus(entry);
}

// ── Cell editing + keyboard nav ───────────────────────────────────────

function handleGridKey(entry, e) {
  if (entry.editingTd) {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit(entry);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit(entry, 0, e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      commitEdit(entry, e.shiftKey ? -1 : 1, 0);
      return;
    }
    return; // arrows + typing belong to the contenteditable span
  }
  const { col, row } = entry.active;
  // Shift+arrows extend the selection from the active cell instead of
  // moving the active cell itself.
  if (e.shiftKey && e.key.startsWith("Arrow")) {
    e.preventDefault();
    const sel = entry.selection || { startCol: col, startRow: row, endCol: col, endRow: row };
    let { endCol, endRow } = sel;
    if (e.key === "ArrowLeft") endCol = Math.max(1, endCol - 1);
    if (e.key === "ArrowRight") endCol = Math.min(DEFAULT_COLS, endCol + 1);
    if (e.key === "ArrowUp") endRow = Math.max(1, endRow - 1);
    if (e.key === "ArrowDown") endRow = Math.min(DEFAULT_ROWS, endRow + 1);
    setSelection(entry, sel.startCol || col, sel.startRow || row, endCol, endRow);
    return;
  }
  switch (e.key) {
    case "ArrowLeft":
      e.preventDefault();
      clearSelection(entry);
      setActive(entry, col - 1, row);
      return;
    case "ArrowRight":
      e.preventDefault();
      clearSelection(entry);
      setActive(entry, col + 1, row);
      return;
    case "ArrowUp":
      e.preventDefault();
      clearSelection(entry);
      setActive(entry, col, row - 1);
      return;
    case "ArrowDown":
      e.preventDefault();
      clearSelection(entry);
      setActive(entry, col, row + 1);
      return;
    case "Tab":
      e.preventDefault();
      setActive(entry, col + (e.shiftKey ? -1 : 1), row);
      return;
    case "Home":
      e.preventDefault();
      setActive(entry, 1, row);
      return;
    case "End":
      e.preventDefault();
      setActive(entry, DEFAULT_COLS, row);
      return;
    case "Enter":
      e.preventDefault();
      enterEdit(entry, col, row);
      return;
    case "F2":
      e.preventDefault();
      enterEdit(entry, col, row);
      return;
    case "Delete":
    case "Backspace":
      e.preventDefault();
      if (entry.writable === false) return;
      import("./overlay.js").then((overlay) => {
        if (overlay.hasSelectedImage(entry)) overlay.deleteSelectedImage(entry);
        else clearSelectionCells(entry);
      });
      return;
  }
  // Printable single character — start editing with that character.
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (entry.writable === false) return;
    e.preventDefault();
    enterEdit(entry, col, row, e.key);
  }
}

function enterEdit(entry, col, row, initialText) {
  if (entry.writable === false) return;
  if (entry.editingTd) commitEdit(entry, 0, 0);
  setActive(entry, col, row);
  const td = cellTd(entry, col, row);
  if (!td) return;
  const span = td.querySelector(".sheet-cell-text");
  const ref = cellRef(col, row);
  const cur = entry.state.cells[ref];
  const text =
    initialText != null
      ? initialText
      : cur?.f != null
        ? cur.f
        : cur?.v == null
          ? ""
          : String(cur.v);
  span.textContent = text;
  span.contentEditable = "true";
  td.classList.add("editing");
  span.focus();
  // span lives in the window's shadow root, so place the caret via the
  // selection helper (document.getSelection() reports the shadow host on
  // Safari/Firefox, so a direct removeAllRanges/addRange would no-op there).
  const range = document.createRange();
  range.selectNodeContents(span);
  range.collapse(false);
  restoreRange(entry.root, range);
  entry.editingTd = td;
  entry.editingPrev = cur ? { ...cur } : null;
  const onBlur = () => {
    span.removeEventListener("blur", onBlur);
    if (entry.editingTd === td) commitEdit(entry, 0, 0);
  };
  span.addEventListener("blur", onBlur);
}

function commitEdit(entry, dCol, dRow) {
  const td = entry.editingTd;
  if (!td) return;
  const span = td.querySelector(".sheet-cell-text");
  const text = span.textContent;
  const col = +td.dataset.col;
  const row = +td.dataset.row;
  span.contentEditable = "false";
  td.classList.remove("editing");
  entry.editingTd = null;
  entry.editingPrev = null;
  setCellValue(entry, col, row, text);
  if (dCol !== 0 || dRow !== 0) {
    setActive(entry, col + dCol, row + dRow);
  }
  entry.grid.focus();
}

function cancelEdit(entry) {
  const td = entry.editingTd;
  if (!td) return;
  const col = +td.dataset.col;
  const row = +td.dataset.row;
  if (entry.editingPrev) entry.state.cells[cellRef(col, row)] = entry.editingPrev;
  else delete entry.state.cells[cellRef(col, row)];
  const span = td.querySelector(".sheet-cell-text");
  span.contentEditable = "false";
  td.classList.remove("editing");
  paintCell(entry, td, col, row);
  entry.editingTd = null;
  entry.editingPrev = null;
  // Re-sync the formula bar with the restored value.
  if (entry.formulaInput && entry.active.col === col && entry.active.row === row) {
    const cur = entry.state.cells[cellRef(col, row)];
    entry.formulaInput.value = cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v);
  }
  entry.grid.focus();
}

// Persist a value into a cell. Three cases:
//   1. Empty → delete the entry.
//   2. Source starts with '='  → store as formula (`f`), then recalc
//      the whole sheet (cheap for our grid size, simpler than tracking
//      reverse dependencies).
//   3. Otherwise → numeric strings become numbers, rest stay strings.
function setCellValue(entry, col, row, rawText) {
  const ref = cellRef(col, row);
  const text = rawText == null ? "" : String(rawText);
  const trimmed = text.trim();
  const existing = entry.state.cells[ref];
  const sameAsBefore =
    (trimmed === "" && !existing) ||
    (existing &&
      (existing.f === trimmed || (existing.f == null && String(existing.v ?? "") === trimmed)));
  if (!sameAsBefore) entry.history.record();
  if (trimmed === "") {
    if (existing) delete entry.state.cells[ref];
  } else if (trimmed.startsWith("=")) {
    entry.state.cells[ref] = { ...existing, f: trimmed, v: 0 };
  } else {
    const numeric = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(trimmed);
    const v = numeric ? Number(trimmed) : trimmed;
    const next = { ...existing, v };
    delete next.f;
    entry.state.cells[ref] = next;
  }
  try {
    recalc(entry.state);
  } catch (err) {
    console.error("[sheet] recalc failed:", err);
  }
  repaintAllCells(entry);
  if (entry.formulaInput && entry.active.col === col && entry.active.row === row) {
    const cur = entry.state.cells[ref];
    entry.formulaInput.value = cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v);
  }
  scheduleSave(entry);
  updateStatus(entry);
}

// After a recalc, every formula cell may have changed — repaint the
// whole grid. Cheap at the current grid size (~2.6k cells).
function repaintAllCells(entry) {
  const tbody = entry.grid.querySelector("tbody");
  if (!tbody) return;
  for (const td of tbody.querySelectorAll("td.sheet-cell")) {
    paintCell(entry, td, +td.dataset.col, +td.dataset.row);
  }
}

// ── Column/row resize ─────────────────────────────────────────────────
//
// Drag the small grip on a header's right (or bottom) edge to change
// the column's width (or row's height). Persists into state.cols /
// state.rows; defaults stay implicit. Min sizes prevent the column
// from collapsing past the grip itself.

const MIN_COL_WIDTH = 28;
const MIN_ROW_HEIGHT = 16;

function wireResize(entry) {
  entry.grid.addEventListener("pointerdown", (e) => {
    if (entry.writable === false) return;
    if (e.target.classList.contains("sheet-resize-col")) {
      e.preventDefault();
      startColResize(entry, +e.target.dataset.col, e);
    } else if (e.target.classList.contains("sheet-resize-row")) {
      e.preventDefault();
      startRowResize(entry, +e.target.dataset.row, e);
    }
  });
}

function startColResize(entry, col, downEvent) {
  const letter = colLetter(col);
  const startX = downEvent.clientX;
  const startW = colWidth(entry, col);
  const colEl = entry.grid.querySelector(`colgroup col[data-col="${col}"]`);
  if (!colEl) return;
  document.body.style.cursor = "var(--cursor-col-resize)";
  const move = (e) => {
    const w = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
    colEl.style.width = w + "px";
  };
  const up = (e) => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.body.style.cursor = "";
    const finalW = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
    if (finalW !== startW) entry.history.record();
    if (finalW === DEFAULT_COL_WIDTH) delete entry.state.cols[letter];
    else entry.state.cols[letter] = finalW;
    scheduleSave(entry);
    entry.onColResize?.(col);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
}

function startRowResize(entry, row, downEvent) {
  const key = String(row);
  const startY = downEvent.clientY;
  const startH = rowHeight(entry, row);
  const tr = entry.grid.querySelector(`tbody tr[data-row="${row}"]`);
  if (!tr) return;
  document.body.style.cursor = "var(--cursor-row-resize)";
  const move = (e) => {
    const h = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
    tr.style.height = h + "px";
  };
  const up = (e) => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.body.style.cursor = "";
    const finalH = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
    if (finalH !== startH) entry.history.record();
    if (finalH === DEFAULT_ROW_HEIGHT) delete entry.state.rows[key];
    else entry.state.rows[key] = finalH;
    scheduleSave(entry);
    entry.onRowResize?.(row);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
}

// Apply a mutation to the active cell (creating it if missing), then
// repaint + refresh + save. Drops the cell record entirely if every
// meaningful field is empty so we don't accumulate { } husks.
function applyCellMutation(entry, fn) {
  if (entry.writable === false) return;
  entry.history.record();
  for (const { col, row } of iterSelection(entry)) {
    const ref = cellRef(col, row);
    const cell = entry.state.cells[ref] || {};
    fn(cell);
    for (const k of Object.keys(cell)) if (cell[k] === undefined) delete cell[k];
    if (Object.keys(cell).length === 0) delete entry.state.cells[ref];
    else entry.state.cells[ref] = cell;
    paintCell(entry, cellTd(entry, col, row), col, row);
  }
  refreshToolbarActiveState(entry);
  scheduleSave(entry);
}

// Update the reactive flags driving the toolbar's [is-active] visual
// state. Called from setActive (cursor moved → re-read the new cell)
// and from applyCellMutation (toggle landed → re-read the same cell).
function refreshToolbarActiveState(entry) {
  if (!entry.ui) return;
  const { col, row } = entry.active;
  const cell = entry.state.cells[cellRef(col, row)] || {};
  entry.ui.activeFmt = cell.fmt || null;
  entry.ui.activeCmds = {
    bold: !!cell.bold,
    italic: !!cell.italic,
    alignLeft: cell.align === "left",
    alignCenter: cell.align === "center",
    alignRight: cell.align === "right",
  };
}

function updateStatus(entry) {
  entry.ui.statusPath = entry.path || "";
  entry.ui.statusSummary = summarize(entry);
}

function summarize(entry) {
  const n = Object.keys(entry.state.cells).length;
  const imgs = entry.state.images.length;
  const parts = [];
  parts.push(n === 1 ? "1 cell" : n + " cells");
  if (imgs > 0) parts.push(imgs === 1 ? "1 image" : imgs + " images");
  return parts.join(" • ");
}

function updateTitle(entry) {
  if (!entry.win) return;
  entry.win.setTitle(pathLabel(entry.path));
}

function serializeBody(entry) {
  return JSON.stringify(entry.state);
}

function flushSave(entry) {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!entry.id) return;
  if (entry.writable === false) return;
  writeById(entry.id, { type: "sheet", creator: "sheet", body: serializeBody(entry) }).catch(
    (err) => {
      console.error("[sheet] save failed:", err);
      showSaveErrorToast(entry, err);
    },
  );
}

function showSaveErrorToast(entry, err) {
  const toast = document.createElement("div");
  toast.className = "cb-toast";
  const msg =
    err && err.code === "EROFS"
      ? '"' + pathLabel(entry.path) + '" is read-only — changes not saved.'
      : 'Could not save "' + pathLabel(entry.path) + '".';
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

function scheduleSave(entry) {
  // Push live edits to collab peers immediately (the file save below is
  // debounced; peers shouldn't wait on it). No-op unless a session is on.
  if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
  if (!entry.isPeer) markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function pathLabel(path) {
  if (!path) return "Sheet";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Sheet";
}

async function ensureParentFolders(path) {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
    }
  }
}

// Used-cell bounding box (1-based max col/row), {0,0} for an empty sheet.
// Shared by the CSV + PDF exporters.
function usedBounds(entry) {
  let maxCol = 0,
    maxRow = 0;
  for (const ref of Object.keys(entry.state.cells)) {
    const p = parseRef(ref);
    if (!p) continue;
    if (p.col > maxCol) maxCol = p.col;
    if (p.row > maxRow) maxRow = p.row;
  }
  return { maxCol, maxRow };
}

// CSV string — raw values only, no formulas/formats/images. Walks the
// used bounding box with RFC 4180 quoting. Empty sheets yield one blank
// line so the file isn't zero bytes.
function toCsv(entry) {
  const { maxCol, maxRow } = usedBounds(entry);
  if (maxCol === 0 || maxRow === 0) return "\n";
  const rows = [];
  for (let r = 1; r <= maxRow; r++) {
    const row = [];
    for (let c = 1; c <= maxCol; c++) {
      const cell = entry.state.cells[cellRef(c, r)];
      row.push(cell == null ? "" : csvField(cell.v));
    }
    rows.push(row.join(","));
  }
  return rows.join("\n") + "\n";
}

function csvField(v) {
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

// A self-styled HTML <table> of the used range for the PDF exporter to
// rasterize. Inline styles keep it independent of the app's scoped CSS
// (it renders detached). Shows displayed values + bold/italic/align;
// drops formulas + floating images (same data scope as CSV, plus style).
function buildExportTable(entry) {
  const { maxCol, maxRow } = usedBounds(entry);
  const table = document.createElement("table");
  table.style.cssText =
    "border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#111;background:#fff;";
  if (maxCol === 0 || maxRow === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.textContent = "(empty sheet)";
    td.style.cssText = "border:1px solid #ccc;padding:6px 10px;color:#777;";
    tr.appendChild(td);
    table.appendChild(tr);
    return table;
  }
  const head = document.createElement("tr");
  head.appendChild(headerCell(""));
  for (let c = 1; c <= maxCol; c++) head.appendChild(headerCell(colLetter(c)));
  table.appendChild(head);
  for (let r = 1; r <= maxRow; r++) {
    const tr = document.createElement("tr");
    tr.appendChild(headerCell(String(r)));
    for (let c = 1; c <= maxCol; c++) {
      const cell = entry.state.cells[cellRef(c, r)];
      const td = document.createElement("td");
      let css = "border:1px solid #ccc;padding:3px 8px;white-space:nowrap;";
      if (cell) {
        css +=
          "text-align:" + (cell.align || (typeof cell.v === "number" ? "right" : "left")) + ";";
        if (cell.bold) css += "font-weight:bold;";
        if (cell.italic) css += "font-style:italic;";
        td.textContent = formatValue(cell);
      }
      td.style.cssText = css;
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
}

function headerCell(text) {
  const th = document.createElement("th");
  th.textContent = text;
  th.style.cssText =
    "border:1px solid #999;padding:3px 8px;background:#eee;color:#111;font-weight:bold;text-align:center;";
  return th;
}

export {
  scheduleSave,
  paintCell,
  renderGrid,
  setActive,
  cellTd,
  colWidth,
  rowHeight,
  updateStatus,
  updateTitle,
  recordHistory,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
};
