// Widget Gallery entries — one builder per KEPT visual manifest widget id (the
// 51-entry §WIDGETS list in scripts/visual/widgets/manifest.mjs, re-based to v1
// reality: app-bar / color-picker / date-picker were DROPPED as hallucinations,
// so no builder for them exists here and nothing imports the deleted
// color-picker widget).
//
// HONESTY RULE (Eric, 2026-06-01 — no fabricated approximations): a builder
// renders the REAL v2 widget ONLY when one is actually built and exported from
// `pc-ui`. For a kept widget that has no real v2 export yet, the builder is
// `notBuilt(id)` — an explicit "(not built)" placeholder filling the manifest-
// sized cell. An empty v2 cell is honest; a hand-rolled emotion mock of an
// unbuilt widget is not, so we never approximate one. As each widget is
// extracted into js/lib/pc-ui/widgets/<id>.ts and exported from `pc-ui`, swap
// its placeholder for the real render below.
//
// EMOTION-ONLY (the v2 CSS model): every real render is `style:{}` on a
// primitive or a pc-ui widget — NO `.cb-*` / `px-*` class hooks, token colors
// only (rgb(var(--c-*) / α)), cursors via var(--cursor-*). The `sample` for each
// matches the manifest's corrected recommendedSample verbatim.
//
// SANDBOX: this is app code (runs in the SES compartment) — it imports only
// `pc-ui`. No DOM, no host reach.
import {
  Box, Text, Label, Icon, Button, Tooltip, Input, TextArea, Checkbox, Radio,
  Range, NativeSelect, Image, Canvas, HStack,
  Sidebar, SidebarSection, SidebarItem, Toolbar, Statusbar,
  ListTile, ListView, Table, Tree, FormField, Autocomplete, TokenField, Video,
  Dialog, Spreadsheet, Progress, Identicon, DocumentWindow,
} from "pc-ui";
import type { ElementSpec, StyleObject, WidgetTree } from "pc-ui";

// ── Shared tokens (the v1 form aesthetic, in emotion) ─────────────────────────
const FONT: StyleObject = { fontFamily: '"VT323", monospace', fontSize: "14px", letterSpacing: "0.03em" };
const INPUT_STYLE: StyleObject = {
  ...FONT,
  color: "rgb(var(--c-fg) / 0.9)",
  background: "var(--bg-input)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  padding: "4px 6px",
  boxSizing: "border-box",
};
// A bare flex pad so a swatch sits with a little breathing room inside its cell
// (used by single-control entries; multi-row entries lay out their own flow).
function pad(children: WidgetTree, extra?: StyleObject): ElementSpec {
  return Box({ style: { padding: "8px", display: "flex", flexDirection: "column", gap: "8px", ...extra }, children });
}

// ── Placeholder for KEPT-but-not-yet-built widgets ────────────────────────────
// Returns a BUILDER (() => ElementSpec, matching the real entry builders' shape)
// that fills the manifest-sized [data-widget] cell with an explicit, honest
// "(not built)" marker — NOT a fabricated approximation of the unbuilt widget.
// The id is shown as a small dim line so the human gallery still says which
// widget the empty cell is for; the cell reads as deliberately blank in the diff.
export function notBuilt(id: string): () => ElementSpec {
  return () =>
    Box({
      style: {
        width: "100%", height: "100%", boxSizing: "border-box",
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        gap: "4px", padding: "6px",
        color: "rgb(var(--c-fg) / 0.4)",
        background: "rgb(var(--c-fg) / 0.03)",
        border: "1px dashed rgb(var(--c-fg) / 0.2)",
      },
      children: [
        Text({ style: { ...FONT, fontSize: "13px", color: "rgb(var(--c-fg) / 0.5)" }, children: "not built" }),
        Text({ style: { ...FONT, fontSize: "11px", color: "rgb(var(--c-fg) / 0.35)" }, children: id }),
      ],
    });
}

// ════════════════════════════════════════════════════════════════════════════
// Primitives (all 9 are real exports)
// ════════════════════════════════════════════════════════════════════════════
export function input(): ElementSpec {
  return pad(Input({ value: "Untitled", placeholder: "Enter name", style: { width: "180px", ...INPUT_STYLE } }));
}
export function textarea(): ElementSpec {
  return pad(TextArea({ value: "Line one\nLine two", placeholder: "Notes…", rows: 3, style: { width: "200px", resize: "none", ...INPUT_STYLE } }));
}
export function checkbox(): ElementSpec {
  return pad(
    HStack({
      gap: 14, align: "center",
      children: [
        Checkbox({}),
        Checkbox({ checked: true }),
        Checkbox({ checked: true, disabled: true }),
      ],
    }),
  );
}
export function radio(): ElementSpec {
  return pad(
    HStack({
      gap: 14, align: "center",
      children: [
        Radio({ name: "g", checked: true }),
        Radio({ name: "g" }),
        Radio({ name: "g" }),
      ],
    }),
  );
}
export function range(): ElementSpec {
  return pad(Range({ value: 40, min: 0, max: 100, style: { width: "180px" } }));
}
export function nativeSelect(): ElementSpec {
  return pad(NativeSelect({
    value: "two",
    options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }],
    style: { width: "160px", ...INPUT_STYLE, padding: "4px 6px" },
  }));
}
export function fileInput(): ElementSpec {
  // v1's chrome is the trigger Button (the native <input type=file> is hidden).
  return pad(Button({ icon: "upload", children: "Choose File…" }));
}
export function canvas(): ElementSpec {
  // v1 parity: a BARE <canvas> (no border / padding / background — the widget
  // owns no chrome; v1's gallery renders `el("canvas")` straight) centered in
  // its cell, drawing the IDENTICAL deterministic shapes the v1 gallery draws
  // (boot.js `canvas(s)`): an accent rect filled at α0.4 inset 8px on all sides,
  // plus a 2px accent diagonal corner-to-corner.
  //
  // The accent is the resolved `--c-accent` token (light theme = `40 70 140`,
  // the value the parity capture renders): v1 reads the token via
  // getComputedStyle and bakes literal rgb() into the 2D context, but the v2
  // draw surface is a frozen method/prop proxy (no `.canvas`, no DOM reach), so
  // we use the resolved token literal here — the SAME pixels v1 produces, not a
  // separate palette.
  const W = 120, H = 80;
  const ACCENT = "rgb(40,70,140)"; // resolved --c-accent (light), per css/tokens.css
  return pad(
    Canvas({
      width: W, height: H,
      style: { width: `${W}px`, height: `${H}px`, display: "block" },
      draw: (ctx: unknown) => {
        const c = ctx as {
          fillStyle: string; strokeStyle: string; lineWidth: number; globalAlpha: number;
          fillRect: (x: number, y: number, w: number, h: number) => void;
          beginPath: () => void; moveTo: (x: number, y: number) => void;
          lineTo: (x: number, y: number) => void; stroke: () => void;
        };
        c.fillStyle = ACCENT;
        c.globalAlpha = 0.4;
        c.fillRect(8, 8, W - 16, H - 16);
        c.globalAlpha = 1;
        c.strokeStyle = ACCENT;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(W, H);
        c.stroke();
      },
    }),
    // Center the canvas in its cell exactly as the v1 gallery's `.wstage`
    // (flex-center) does → identical 10px margin on all sides → clean diff.
    { alignItems: "center", justifyContent: "center", height: "100%" },
  );
}
export function image(): ElementSpec {
  return pad(
    Image({ src: "img/icons/pixelarticons/folder.svg", width: 48, height: 48, alt: "folder", style: { width: "48px", height: "48px" } }),
    { alignItems: "center", justifyContent: "center", height: "100%" },
  );
}

// ════════════════════════════════════════════════════════════════════════════
// Foundation (all 4 are real exports)
// ════════════════════════════════════════════════════════════════════════════
const LABEL_VARIANTS = ["default", "muted", "caption", "heading", "code", "link", "value", "error"] as const;
export function label(): ElementSpec {
  return Box({
    style: { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "5px" },
    children: LABEL_VARIANTS.map((v) =>
      Label({ variant: v, children: v === "value" ? "1,234.50" : v === "code" ? "code()" : "Sample text" }),
    ),
  });
}
export function button(): ElementSpec {
  // Manifest sample: the DEFAULT base button only, in its four states
  // (rest / hover / active / disabled) — the v1 gallery's button cell. The
  // data-kind/primary/subtle/ghost variants are DEAD CSS (no v1 render site), so
  // we render ONLY the default variant. hover/active can't be statically
  // :hover-forced in a screenshot, so we replay their look via the `active` prop
  // and a bg override, matching the v1 gallery's forced-state replays.
  return Box({
    style: { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "8px", alignItems: "flex-start" },
    children: [
      Button({ children: "Button" }),                                              // rest
      Button({ children: "Button", style: { background: "rgb(var(--c-accent) / 0.1)" } }),  // hover
      Button({ children: "Button", active: true }),                                // active
      Button({ children: "Button", disabled: true }),                              // disabled
    ],
  });
}
export function icon(): ElementSpec {
  const names = ["folder", "file", "check", "close", "trash", "search"];
  return Box({
    style: { padding: "12px 10px", display: "flex", gap: "12px", alignItems: "center" },
    children: names.map((n) => Icon({ name: n, size: 16 })),
  });
}
export function tooltip(): ElementSpec {
  // forceVisible: render the bubble statically above the anchor (the v1 gallery
  // freezes the same bubble visible — the live hover bubble can't be captured).
  return Box({
    style: { padding: "8px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "10px", height: "100%" },
    children: [
      // Static tooltip bubble (v1 .tooltip: dark surface, small, pointer arrow).
      Box({
        style: {
          position: "relative",
          background: "rgb(var(--c-fg) / 0.9)",
          color: "var(--bg-window)",
          fontSize: "12px",
          padding: "3px 7px",
          whiteSpace: "nowrap",
        },
        children: "Tooltip text",
      }),
      Tooltip({ text: "Tooltip text", children: Button({ children: "hover" }) }),
    ],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Form — text-field / slider / select / time-picker NOT built (placeholders);
// autocomplete / token-field / form-field are real exports.
// ════════════════════════════════════════════════════════════════════════════
export function autocomplete(): ElementSpec {
  // The extracted v2 widget (re-creates v1's input chrome + the popover-anchored
  // .cb-context-menu option list exactly). Manifest sample: value "ali", open,
  // 3 options, first row highlighted, 180px field.
  return Autocomplete({
    value: "ali",
    open: true,
    options: ["alice", "alicia", "alistair"],
    highlightedIndex: 0,
    width: 180,
  });
}
export function tokenField(): ElementSpec {
  // The extracted v2 widget (js/lib/pc-ui/widgets/token-field.ts) re-creates v1's
  // Calendar attendee-chip row. Manifest sample: ["Alice", "bob@cb…"] + add hint.
  return TokenField({ tokens: ["Alice", "bob@cb…"], placeholder: "+ Add invitee", width: 220 });
}
export function formField(): ElementSpec {
  // Manifest sample: label "User name", Run-dialog helper line, value "guest".
  return Box({
    style: { padding: "10px 12px" },
    children: FormField({
      label: "User name",
      helper: "Type an app name, VFS path, or URL.",
      children: Input({ value: "guest", style: { width: "200px", ...INPUT_STYLE } }),
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Content — badge / banner / chip NOT built (placeholders); identicon is real.
// ════════════════════════════════════════════════════════════════════════════
// Identicon — the extracted v2 widget (js/lib/pc-ui/widgets/identicon.ts)
// re-creates v1's seeded 5×5 symmetric avatar EXACTLY: it SHA-256s the seed (pure
// in-compartment JS, since SES has no crypto.subtle) and emits the byte-identical
// inline-SVG <img> v1 renders — so the pixels match v1's identiconSvg path.
export function identicon(): ElementSpec {
  const seed = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: Identicon({ seed, size: 48 }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Layout / chrome — card / expander / splitter / divider NOT built
// (placeholders); sidebar / toolbar / statusbar are real exports.
// ════════════════════════════════════════════════════════════════════════════
export function sidebar(): ElementSpec {
  return Sidebar({
    style: { height: "100%", boxSizing: "border-box", borderRight: "1px solid rgb(var(--c-accent) / 0.25)" },
    children: [
      SidebarSection({
        header: "Places",
        children: [
          SidebarItem({ value: "home", active: true, children: "Home" }),
          SidebarItem({ value: "docs", children: "Documents" }),
        ],
      }),
      SidebarSection({
        header: "Network",
        children: [SidebarItem({ value: "shared", children: "Shared" })],
      }),
    ],
  });
}
export function toolbar(): ElementSpec {
  return Box({
    style: { padding: "0", display: "flex", alignItems: "center", height: "100%" },
    children: Toolbar({
      style: { width: "100%" },
      children: [
        Button({ variant: "toolbar", icon: "folder", children: "New" }),
        Button({ variant: "toolbar", icon: "trash", children: "Delete" }),
        Button({ variant: "toolbar", icon: "search", children: "Find" }),
      ],
    }),
  });
}
export function statusbar(): ElementSpec {
  return Box({
    style: { display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" },
    children: Statusbar({ selectable: true, children: "12 items" }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Navigation / selection — tabs / menu / context-menu / popover NOT built
// (placeholders); list-tile / list-view / virtual-grid / tree are real exports.
// ════════════════════════════════════════════════════════════════════════════
export function listTile(): ElementSpec {
  // Manifest sample: grid layout, px-file glyph, "report.txt", unselected, 80px.
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: ListTile({ layout: "grid", icon: "file", label: "report.txt", selected: false }),
  });
}
export function listView(): ElementSpec {
  const rows = [
    { icon: "folder", label: "Documents", selected: false },
    { icon: "folder", label: "Pictures", selected: false },
    { icon: "file", label: "notes.txt", selected: true },
  ];
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: ListView({
      items: rows,
      layout: "list",
      itemHeight: 28,
      style: { width: "220px", height: "100%", border: "1px solid rgb(var(--c-accent) / 0.25)" },
      renderItem: (r: { icon: string; label: string; selected: boolean }) =>
        ListTile({ layout: "list", icon: r.icon, label: r.label, selected: r.selected, style: { width: "100%" } }),
    }),
  });
}
export function virtualGrid(): ElementSpec {
  const tiles = [
    { icon: "folder", label: "Apps", selected: false },
    { icon: "folder", label: "Home", selected: true },
    { icon: "folder", label: "Network", selected: false },
    { icon: "folder", label: "System", selected: false },
  ];
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: ListView({
      items: tiles,
      layout: "grid",
      cellWidth: 72,
      cellHeight: 72,
      style: { width: "100%", height: "100%", border: "1px solid rgb(var(--c-accent) / 0.25)" },
      renderItem: (t: { icon: string; label: string; selected: boolean }) =>
        ListTile({ layout: "grid", icon: t.icon, label: t.label, selected: t.selected }),
    }),
  });
}
export function tree(): ElementSpec {
  // Manifest sample: PC > Home > {Documents(sel), Pictures}, Network > Shared.
  return Box({
    style: { padding: "6px", height: "100%", boxSizing: "border-box" },
    children: Tree({
      nodes: [
        { id: "/", label: "PC", icon: "px-computer", children: [
          { id: "home", label: "Home", icon: "px-home", children: [
            { id: "docs", label: "Documents" },
            { id: "pics", label: "Pictures" },
          ] },
          { id: "net", label: "Network", icon: "px-network", children: [{ id: "shared", label: "Shared" }] },
        ] },
      ],
      expanded: new Set(["/", "home"]),
      value: "docs",
      style: { height: "100%" },
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Data — empty NOT built (placeholder); table / spreadsheet / progress are real.
// ════════════════════════════════════════════════════════════════════════════
export function table(): ElementSpec {
  const rows = [
    { name: "report.txt", size: "12 KB" },
    { name: "photo.png", size: "1.2 MB" },
    { name: "notes.md", size: "3 KB" },
  ];
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: Table({
      columns: [
        { id: "name", header: "Name", accessor: (r: { name: string }) => r.name },
        { id: "size", header: "Size", accessor: (r: { size: string }) => r.size, align: "right" },
      ],
      data: rows,
      initialSort: { columnId: "name", dir: "asc" },
      style: { width: "260px" },
    } as Parameters<typeof Table>[0]),
  });
}
export function spreadsheet(): ElementSpec {
  // Sheet-app editable grid: A/B/C columns × 3 rows, A2 active. Styling lives in
  // the Spreadsheet widget (re-creates the v1 sheet grid exactly).
  return Spreadsheet({
    cols: ["A", "B", "C"],
    rowCount: 3,
    cells: { A1: "Item", B1: "Qty", A2: "Apples", B2: "5" },
    activeCell: "A2",
  });
}
export function progress(): ElementSpec {
  // Manifest sample: a CENTERED column of a determinate (value 0.6) + an
  // indeterminate <progress>, both 180px wide, 8px tall (the "thin" variant has
  // no v1 basis and was dropped from the manifest).
  return Box({
    style: {
      width: "100%", height: "100%",
      display: "flex", flexDirection: "column", gap: "14px",
      alignItems: "center", justifyContent: "center",
    },
    children: [
      Progress({ value: 0.6, max: 1, width: 180 }),
      Progress({ width: 180 }),
    ],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Window / app root — `window` NOT renderable in-cell (the real Window widget
// self-registers with the WM; an inert chrome mock would be a fabrication →
// placeholder). document-window / dialog are pure inert builders → real renders.
// ════════════════════════════════════════════════════════════════════════════
export function documentWindow(): ElementSpec {
  // The extracted DocumentWindow widget (js/lib/pc-ui/widgets/document-window.ts)
  // re-creates v1's cb-window document chrome to ~0% diff — same sample as the
  // manifest entry (a solid-square file glyph matching v1's px-file fallback).
  return DocumentWindow({ title: "Draft", body: "Document body.", fileIcon: "px-file-text", dirty: true, width: 240, height: 140 });
}
export function dialog(): ElementSpec {
  // The extracted Dialog widget (js/lib/pc-ui/widgets/dialog.ts) re-creates v1's
  // cb-window.cb-dialog chrome to ~0% diff. Manifest sample: Cancel + a primary
  // affirmative button (v1 has no .danger dialog variant — the affirmative is
  // .cb-dialog-btn.primary).
  return Dialog({
    title: "Delete key",
    message: 'Delete key "foo"? This cannot be undone.',
    buttons: [{ label: "Cancel" }, { label: "Delete", kind: "primary" }],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Media / DOM-only — img / rich-text-editor / code-editor / webview NOT built
// (placeholders); video is a real export.
// ════════════════════════════════════════════════════════════════════════════
export function video(): ElementSpec {
  // Delegate to the extracted Video widget (js/lib/pc-ui-dom/widgets/video.ts).
  // The 200×120 stage is centered in the 240×160 cell exactly like the v1 gallery
  // stage (.wstage: flex center + 6px padding) so the v2 shot aligns with v1.
  return Box({
    style: { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", padding: "6px" },
    children: Video({ width: 200, height: 120 }),
  });
}
