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
  Box, Text, Label, Icon, Button, TooltipBubble, Input, TextArea, Checkbox, Radio,
  Range, NativeSelect, Image, Canvas, HStack,
  Sidebar, SidebarSection, SidebarItem, Toolbar, Statusbar,
  ListTile, ListView, Table, Tree, FormField, Autocomplete, TokenField, Img, Video, Webview, CodeEditor, RichTextEditor,
  Dialog, Spreadsheet, Progress, Identicon, DocumentWindow, windowPreview,
  TextField, Slider, Select, TimePicker, Badge, Banner, Chip, Card, Expander, Splitter,
  Divider, Menu, ContextMenu, Popover, Empty, Tabs, Tab,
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
  // v1's textarea renders EMPTY with just the placeholder: boot.js sets the
  // textarea's `value` via setAttribute("value", …), but a <textarea>'s displayed
  // text comes from child text nodes — NOT a `value` attribute — so v1 shows the
  // bare "Notes…" placeholder, no content. Match that: empty value + same
  // placeholder (the 2-line value was a v2-only divergence).
  return pad(TextArea({ value: "", placeholder: "Notes…", rows: 3, style: { width: "200px", resize: "none", ...INPUT_STYLE } }));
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
  // v1's chrome is the trigger Button (the native <input type=file> is hidden):
  // a bare base.css <button> with NO leading glyph — just the trigger label. The
  // default+md Button already matches v1's box model (3px 12px padding, 14px /
  // 0.05em / 18px-line VT323, 1px α0.4 accent border, --bg-button fill), so the
  // ONLY divergence to kill is the upload icon (+ its 6px gap), which v1 has no
  // counterpart for — dropping it shrinks the chrome to v1's content width and
  // collapses the row back to the single 18px line box (no 16px glyph inflating
  // the height). The native picker glyph itself is the hidden-input's territory
  // (chrome-only widget), not ours to draw.
  return pad(Button({ children: "Choose File…" }));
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
  // Mirror the v1 gallery's `label` cell exactly: one row per variant, every row
  // the SAME "Sample text" string, stacked in a gap:8px flex column with no extra
  // wrapper padding (the cell's wstage supplies the 6px + centering). v1 does NOT
  // vary the text per variant, so neither do we — the styling is the only signal.
  return Box({
    style: { display: "flex", flexDirection: "column", gap: "8px" },
    children: LABEL_VARIANTS.map((v) => Label({ variant: v, children: "Sample text" })),
  });
}
export function button(): ElementSpec {
  // MIRROR the v1 gallery's button cell EXACTLY (scripts/visual/widgets/
  // v1-gallery/boot.js `button`): FIVE buttons stacked in a
  // `display:flex; flex-direction:column; gap:8px; align-items:flex-start`
  // column with NO wrapper padding (the .wstage / Cell supplies the 6px stage
  // pad + flex-start). The set is the DEFAULT base button in its four states
  // (rest / hover / active / disabled) PLUS v1's real "primary" — which is
  // `.cb-dialog-btn.primary` (css/cb-dialog.css:89), rendered here as our Button
  // `variant="primary"` (the recipe now matches that look exactly). hover/active
  // can't be :hover-forced in a static shot, so we replay their look via a bg
  // override + the `active` prop, matching the v1 gallery's forced-state replays.
  return Box({
    style: { display: "flex", flexDirection: "column", gap: "8px", alignItems: "flex-start" },
    children: [
      Button({ children: "Button" }),                                              // rest
      Button({ children: "Button", style: { background: "rgb(var(--c-accent) / 0.1)" } }),  // hover (button:hover)
      Button({ children: "Button", style: { background: "rgb(var(--c-accent) / 0.18)" } }), // active (button:active — bg only, matching v1's rule)
      Button({ children: "Button", disabled: true }),                              // disabled
      Button({ variant: "primary", children: "Button" }),                          // v1's .cb-dialog-btn.primary
    ],
  });
}
export function icon(): ElementSpec {
  // Mirror the v1 gallery's icon cell EXACTLY (scripts/visual/widgets/
  // v1-gallery/boot.js): a flex row, `gap:10px`, `align-items:center`,
  // `font-size:16px`, tinted `rgb(var(--c-accent) / 0.9)` — every glyph follows
  // that accent color via currentColor. `px-file` has NO --icon in v1's
  // icons.css, so it renders as a solid accent square (the resolver returns null
  // for "file" → the Icon emits no mask → a filled box). Names match v1's row.
  const names = ["folder", "file", "check", "close", "trash", "search"];
  return Box({
    style: {
      display: "flex",
      gap: "10px",
      alignItems: "center",
      fontSize: "16px",
      color: "rgb(var(--c-accent) / 0.9)",
    },
    children: names.map((n) => Icon({ name: n, size: 16 })),
  });
}
export function tooltip(): ElementSpec {
  // Mirror the v1 gallery's tooltip cell EXACTLY (scripts/visual/widgets/
  // v1-gallery/boot.js): a `position:relative; display:inline-block` wrapper with
  // 34px of top padding, the real `.cb-tooltip.open` bubble pinned absolutely at
  // top:0 (centered), and the plain "hover" anchor button below. The widget's own
  // `TooltipBubble` builder renders the authentic bubble chrome (border / bg /
  // shadow / VT323) — no hand-rolled look-alike — and the centering cell lands
  // the whole wrapper at the cell center the same way v1's `.wstage` does.
  return Box({
    style: { position: "relative", display: "inline-block", paddingTop: "34px" },
    children: [
      TooltipBubble({
        text: "Tooltip text",
        style: { position: "absolute", top: "0", left: "50%", transform: "translateX(-50%)" },
      }),
      Button({ children: "hover" }),
    ],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Form — text-field / slider / select / time-picker / autocomplete /
// token-field / form-field are all real exports.
// ════════════════════════════════════════════════════════════════════════════
export function textField(): ElementSpec {
  // The extracted v2 widget (js/lib/pc-ui/widgets/text-field.tsx). Manifest
  // sample: a default bare input (value "query") stacked above the search
  // variant (leading px-search glyph + borderless input placeholder
  // "Find in document…" + trailing px-close clear), both 180px wide — mirrors
  // the v1 gallery's two-row text-field cell (column flow, 10px gap). No own
  // padding — the gallery Cell centers + pads (6px) exactly like v1's .wstage.
  return Box({
    style: { display: "flex", flexDirection: "column", gap: "10px" },
    children: [
      TextField({ value: "query", width: 180 }),
      TextField({
        variant: "search",
        placeholder: "Find in document…",
        searchGlyph: "px-search",
        clearGlyph: "px-close",
        width: 180,
      }),
    ],
  });
}
export function slider(): ElementSpec {
  // The extracted v2 widget: the Range primitive (v1 pixel-art track + square
  // accent thumb) wrapped in v1's .cam-density label-plus-value row chrome.
  // Manifest sample: value 60 / 0–100, value readout shown, 160px track.
  return pad(Slider({ value: 60, min: 0, max: 100, showValue: true, width: 160 }));
}
export function select(): ElementSpec {
  // Manifest sample: value "two", 3 options, 160px — closed/rest surface showing
  // the selected label "Two" with the chevron-down glyph, accent-tinted border.
  return pad(Select({
    value: "two",
    options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }],
    width: 160,
  }));
}
export function timePicker(): ElementSpec {
  // The extracted v2 widget (js/lib/pc-ui/widgets/time-picker.tsx). chrome-only
  // match: v1's two-field time entry (hour : minute text boxes carrying the
  // form-control reset chrome, recipes/form-control.ts) — NOT a native
  // <input type="time"> (v1 never renders the UA spinner in this surface). The
  // widget shrinks to its content, so center it the way v1's .wstage does (the
  // Cell already centers; no extra padding/height that would shift it).
  return TimePicker({ value: "14:30" });
}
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
// Content — badge / banner / chip / identicon are all real exports.
// ════════════════════════════════════════════════════════════════════════════
export function badge(): ElementSpec {
  // Sample mirrors the manifest modes: [{count:3},{count:42},{dot:true}] — two
  // accent-tint count pills + the red attention dot, laid out on the neutral cell
  // so both read clearly.
  // v1's gallery row uses gap:18px between the pills + dot — match it so the
  // centered group lines up element-for-element (not just the box geometry).
  return pad(
    HStack({
      gap: 18, align: "center",
      children: [
        Badge({ count: 3 }),
        Badge({ count: 42 }),
        Badge({ variant: "dot" }),
      ],
    }),
  );
}
export function banner(): ElementSpec {
  // readonly + info + warning, stacked to mirror the v1 gallery banner cell
  // (scripts/visual/widgets/v1-gallery/boot.js): a 240px-wide flex column with
  // an 8px gap and NO height fill, and the exact per-variant v1 sample strings
  // (readonly = the literal manifest text; info/warning = the server notices),
  // so the v1↔v2 banner pixels line up character-for-character.
  return Box({
    style: { display: "flex", flexDirection: "column", gap: "8px", width: "240px" },
    children: [
      Banner({ variant: "readonly", children: "Read only — this file lives on another machine." }),
      Banner({ variant: "info", children: "Listening on port 8080." }),
      Banner({ variant: "warning", children: "This server is reachable by anyone on your network." }),
    ],
  });
}
export function chip(): ElementSpec {
  // The extracted v2 widget (js/lib/pc-ui/widgets/chip.tsx) re-creates v1's
  // calendar attendee chip (.cal-editor-attendee-chip). Manifest sample:
  // [{label:"Alice"},{label:"Bob"},{label:"Carol"}]. onRemove is a no-op so the
  // trailing × renders (v1's renderChips always appends it).
  const sample = [{ label: "Alice" }, { label: "Bob" }, { label: "Carol" }];
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: HStack({
      style: { gap: "4px", flexWrap: "wrap" },
      children: sample.map((c) => Chip({ label: c.label, onRemove: () => {} })),
    }),
  });
}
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
// Layout / chrome — card / expander / splitter / divider / sidebar / toolbar /
// statusbar are all real exports.
// ════════════════════════════════════════════════════════════════════════════
export function card(): ElementSpec {
  // Manifest sample: uppercase dim title row over a two-line content body —
  // mirrors v1's Internals .cb-panel Storage-usage render.
  return Card({
    // v1's `.cb-panel` Storage-usage render is fixed at width:220px (the
    // v1-gallery card() builder), centered in the cell — NOT cell-filling. Match
    // that intrinsic width so the panel box + every text run land on the v1
    // pixels (width:100% pushed the panel 4px left + 8px wider → all-red diff).
    title: "Storage usage",
    style: { width: "220px", boxSizing: "border-box" },
    children: Text({
      style: { ...FONT, color: "rgb(var(--c-fg) / 0.85)", whiteSpace: "pre-line" },
      children: "VFS footprint\n12.4 MB / 50 MB",
    }),
  });
}
export function expander(): ElementSpec {
  // Manifest sample: title "Online Now", expanded, body "3 buddies online".
  // The body text is dropped straight in — the widget's own 8px-padded body
  // box (matching v1's disclosure body) provides the spacing/color.
  return Expander({
    title: "Online Now",
    expanded: true,
    children: "3 buddies online",
  });
}
export function splitter(): ElementSpec {
  // The divider at REST between a "Sidebar" pane and a "Content" pane
  // (orientation: vertical), mirroring v1's gallery render of the mail splitter:
  // a 220×90 bordered frame holding a fixed 90px left pane (top-left label, faint
  // accent wash, accent border-right) + the 4px col-resize seam + a flexible
  // right pane (top-left label). The frame is shrink-to-content (220×90) so the
  // cell's flex centering lands it exactly where v1 sits — NOT a 100%-fill box.
  // The seam advertises its rest-state via the gallery's display tint
  // (rgb(var(--c-accent) / 0.2)), applied as a style override on the widget; the
  // Splitter itself stays transparent at rest, faithful to the live mail gutter.
  return HStack({
    style: {
      width: "220px",
      height: "90px",
      alignItems: "stretch",
      border: "1px solid rgb(var(--c-accent) / 0.3)",
      boxSizing: "border-box",
    },
    children: [
      Box({
        style: {
          ...FONT,
          // v1's left pane is border-box (the cb-split pane sizes its 90px
          // flex-basis INCLUSIVE of its 8px padding + 1px border-right). Without
          // border-box the pane grows to 107px content-box and shoves the seam
          // ~17px right of v1. Match v1 exactly.
          boxSizing: "border-box",
          flex: "0 0 90px",
          padding: "8px",
          background: "rgb(var(--c-accent) / 0.04)",
          borderRight: "1px solid rgb(var(--c-accent) / 0.25)",
          color: "rgb(var(--c-fg) / 0.8)",
        },
        children: Text({ children: "Sidebar" }),
      }),
      Splitter({
        orientation: "vertical",
        style: { background: "rgb(var(--c-accent) / 0.2)", marginLeft: "0" },
      }),
      Box({
        style: {
          ...FONT,
          flex: "1 1 auto",
          padding: "8px",
          color: "rgb(var(--c-fg) / 0.8)",
        },
        children: Text({ children: "Content" }),
      }),
    ],
  });
}
export function divider(): ElementSpec {
  // Canonical 1px context-menu separator, vertically centered in the cell so the
  // hairline is visible against the manifest's 200×80 frame.
  return Box({
    style: {
      width: "100%", height: "100%", boxSizing: "border-box",
      display: "flex", flexDirection: "column", justifyContent: "center", padding: "12px",
    },
    children: Divider({ orientation: "horizontal" }),
  });
}
export function sidebar(): ElementSpec {
  // Mirror v1's gallery render (cb-sidebar style="width:160px;height:100%"): a
  // fixed 160px rail in the 180px cell, the recipe's own 0.3-alpha border-right
  // (do NOT re-declare it at a different alpha here, or the border column drifts
  // off v1). Without the explicit width the rail shrinks-to-content (flex 0 0
  // auto) and reads as a centered narrow box vs v1's 160px → a width/offset diff.
  return Sidebar({
    style: { width: "160px", height: "100%", boxSizing: "border-box" },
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
  // Fixture mirrors v1's gallery toolbar (boot.js: `el("cb-toolbar",
  // { style: "width:240px" })`) — a fixed 240px strip the Cell centers, NOT a
  // wrapper-collapsed width:100% (which shrank to ~232px content width and read
  // as a 4px horizontal shift in the diff against v1's 240px box).
  return Toolbar({
    style: { width: "240px" },
    children: [
      Button({ variant: "toolbar", icon: "folder", children: "New" }),
      Button({ variant: "toolbar", icon: "trash", children: "Delete" }),
      Button({ variant: "toolbar", icon: "search", children: "Find" }),
    ],
  });
}
export function statusbar(): ElementSpec {
  // Fixture mirrors v1's gallery statusbar (boot.js: `el("cb-statusbar",
  // { style: "width:220px" })`) — a fixed 220px footer the Cell centers BOTH
  // axes (v1's `.wstage` is `align-items:center; justify-content:center`). The
  // prior column-wrapper (`flex-direction:column; justify-content:flex-end;
  // height:100%`) pinned the bar to the cell bottom AND collapsed it to content
  // width, so its left-aligned text read as centered + vertically-offset against
  // v1's centered 220px box. Render the bar directly, matching v1's markup.
  return Statusbar({ selectable: true, style: { width: "220px" }, children: "12 items" });
}

// ════════════════════════════════════════════════════════════════════════════
// Navigation / selection — menu / context-menu / popover / list-tile /
// list-view / virtual-grid / tree / tabs are real exports.
// ════════════════════════════════════════════════════════════════════════════
export function tabs(): ElementSpec {
  // Manifest sample: a default-variant strip of three tabs with "Inbox" active.
  // The v1 gallery renders the strip at a FIXED width:240px (boot.js tabs()), so
  // the centering cell lands it the same way — match that width here, or the
  // flex:0 0 auto strip shrinks to its tabs and reads as a width/offset diff.
  return Tabs({
    value: "a",
    style: { width: "240px" },
    children: [
      Tab({ value: "a", children: "Inbox" }),
      Tab({ value: "b", children: "Sent" }),
      Tab({ value: "c", children: "Drafts" }),
    ],
  });
}
export function menu(): ElementSpec {
  // The extracted v2 panel (js/lib/pc-ui/widgets/menu.tsx) re-creates v1's
  // .cb-context-menu surface (cb-menu.css) exactly. Manifest sample: a flat
  // accelerator-bearing menu with a separator, rendered open/settled.
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%", padding: "8px", boxSizing: "border-box" },
    children: Menu({
      items: [
        { label: "New", accel: "Ctrl+N", onSelect: () => {} },
        { label: "Open…", accel: "Ctrl+O", onSelect: () => {} },
        { separator: true },
        { label: "Quit", accel: "Ctrl+Q", onSelect: () => {} },
      ],
    }),
  });
}
export function contextMenu(): ElementSpec {
  // Manifest sample: Filer's openFileMenu (js/icon-menu.js:184) — the canonical
  // v1 file-icon context menu. Rendered statically (the floating host owns
  // anchoring/animation). Centered in the ~200x140 cell to mirror v1's
  // `.wstage` (flex center + padding) EXACTLY — same as the sibling menu()/
  // popover() entries. A top-left wrapper lands the panel at a fractional x so
  // its accent border + every glyph misregister by ~1px against v1's centered
  // reference (a harness-fairness artifact, not a widget defect): that drove the
  // whole-panel offset diff. Integer-centered, border + text land pixel-exact.
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%", padding: "8px", boxSizing: "border-box" },
    children: ContextMenu({
      items: [
        { label: "Open", onSelect: () => {} },
        { label: "Quick Look", onSelect: () => {} },
        { separator: true },
        { label: "Rename", onSelect: () => {} },
        { label: "Move to Trash", onSelect: () => {} },
      ],
    }),
  });
}
export function popover(): ElementSpec {
  // Manifest sample: open, placement "above", arrow false (v1 has NO tail),
  // a small text body — rendered centered in the 220×120 cell.
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%", padding: "8px", boxSizing: "border-box" },
    children: Popover({ open: true, placement: "above", arrow: false, body: "Popover body content." }),
  });
}
export function listTile(): ElementSpec {
  // Manifest sample: grid layout, px-file glyph, "report.txt", unselected, 80px.
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: ListTile({ layout: "grid", icon: "file", label: "report.txt", selected: false }),
  });
}
export function listView(): ElementSpec {
  // Feed the SAME glyph names v1's gallery list-view rows use (manifest sample:
  // glyph "px-folder" / "px-file", piped through v1's glyphWrap). px-folder paints
  // the folder outline; px-file has no --icon → the glyph box fills as the solid
  // accent square (v1's undefined-glyph file render) — NOT a placeholder swatch.
  const rows = [
    { icon: "px-folder", label: "Documents", selected: false },
    { icon: "px-folder", label: "Pictures", selected: false },
    { icon: "px-file", label: "notes.txt", selected: true },
  ];
  // v1 renders list mode through a cb-table whose tbody rows have a ~30px pitch
  // (4px/10px td padding + 15px VT323 line) in a 120px-tall wrap with a 0.3-alpha
  // accent border, centered in the cell. v1's box renders 228px OUTER (the
  // cb-table's intrinsic content forces the nominal 220px wrap wider), so it lands
  // at left=6 in the 240px cell — NOT the 220px box v2 was producing (left=10, a
  // 4px shift). Match v1's outer width (228px) so the centering lands the box at
  // v1's left=6. The Cell centers + applies the 6px stage pad.
  return ListView({
    items: rows,
    layout: "list",
    header: "Name",
    itemHeight: 30,
    isSelected: (r: { icon: string; label: string; selected: boolean }) => r.selected,
    style: { width: "228px", height: "120px", border: "1px solid rgb(var(--c-accent) / 0.3)" },
    renderItem: (r: { icon: string; label: string; selected: boolean }) =>
      ListTile({
        layout: "list",
        icon: r.icon,
        label: r.label,
        // v1 paints selection on the table ROW (cb-table `tr.is-selected`, 0.22),
        // NOT the name cell — so the wash comes from ListView's `isSelected` and
        // the tile stays unselected (no extra cell tint to double up). v1's `td`
        // owns the 10px left inset — now supplied by ListView's ROW (the
        // td-equivalent) — so the tile adds NO horizontal padding (v1's
        // `.cb-folder-view-list-name` has none); `padding: 0` clears the list
        // recipe's nominal inset so the row's 10px is the sole inset. Just the
        // 15px VT323 cell text remains app-specific here.
        selected: false,
        style: { width: "100%", padding: 0, fontSize: "15px" },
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
  // MIRROR the v1 gallery (scripts/visual/widgets/v1-gallery/boot.js `virtual-grid`):
  // v1 renders `.cb-folder-view-grid` DIRECTLY into the centered cell at a fixed
  // 160px height, where it fills the cell width as the `flex: 1 1 auto` child of
  // the centering `.wstage` (and carries NO border — only the graph-paper bg). So
  // the v2 grid is the cell's direct flex child too — `flex: 1 1 auto` (fills the
  // cell width → the auto-fill track lays the 4 tiles out as a 2-col grid, just
  // like v1) + `alignSelf: stretch` + the same fixed 160px height, NO border, and
  // NO extra wrapper padding. The round-3 swap to `flex: none` (dropping
  // `alignSelf: stretch`) collapsed the grid to its natural single-column width
  // and REGRESSED the diff 4.08% → 18.52%; reverted here to the ~4% config.
  // The 80px tiles + 8px gap + 10px padding come from the widget; cellWidth seeds
  // the auto-fill track.
  return ListView({
    items: tiles,
    layout: "grid",
    cellWidth: 72,
    cellHeight: 72,
    style: { flex: "1 1 auto", alignSelf: "stretch", height: "160px", maxHeight: "100%" },
    renderItem: (t: { icon: string; label: string; selected: boolean }) =>
      ListTile({ layout: "grid", icon: t.icon, label: t.label, selected: t.selected }),
  });
}
export function tree(): ElementSpec {
  // Manifest sample: PC > Home > {Documents(sel), Pictures}, Network > Shared.
  // MIRROR the v1 gallery (scripts/visual/widgets/v1-gallery/boot.js `tree`): it
  // renders `<cb-tree style="width:200px;height:110px">` directly into the
  // centered cell (NO extra wrapper padding) and its `toNodes` forces
  // `icon: "px-folder"` on EVERY node — branches AND leaves. So the v2 cell uses
  // a fixed 200×110 box (not height:100% fill) and folder glyphs everywhere, or
  // the icons/offset read as a whole-widget diff that's a harness-input artifact,
  // not a widget defect (the Tree widget itself renders whatever icons it's fed).
  return Box({
    style: { width: "200px", height: "110px", boxSizing: "border-box" },
    children: Tree({
      nodes: [
        { id: "/", label: "PC", icon: "px-folder", children: [
          { id: "home", label: "Home", icon: "px-folder", children: [
            { id: "docs", label: "Documents", icon: "px-folder" },
            { id: "pics", label: "Pictures", icon: "px-folder" },
          ] },
          { id: "net", label: "Network", icon: "px-folder", children: [{ id: "shared", label: "Shared", icon: "px-folder" }] },
        ] },
      ],
      expanded: new Set(["/", "home"]),
      value: "docs",
      style: { height: "100%" },
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Data — empty / table / spreadsheet / progress are all real exports.
// ════════════════════════════════════════════════════════════════════════════
export function empty(): ElementSpec {
  return Box({
    style: { padding: "8px", width: "240px", height: "80px", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" },
    children: Empty({ text: "No messages yet", size: "md" }),
  });
}
export function table(): ElementSpec {
  const rows = [
    { name: "report.txt", size: "12 KB" },
    { name: "photo.png", size: "1.2 MB" },
    { name: "notes.md", size: "3 KB" },
  ];
  // Match the v1 gallery render of this sample EXACTLY: v1's cb-table cell
  // (scripts/visual/widgets/v1-gallery/boot.js) sets the sample's sortCol/sortDir
  // but the in-place tanstack state mutation never re-sorts the row model, so v1
  // ships the rows in DATA ORDER with no sort chevron. Pass no `initialSort` so v2
  // renders the same unsorted, chevron-free header → pixel parity (the widget's
  // box/typography/stripes already match perfectly; the only residual diff was the
  // chevron + the asc reorder this initialSort introduced).
  // v1's table cell wrapper is a bare `width:260px;height:120px;overflow:auto` div
  // with ZERO padding (boot.js `table`), centered by the cell. The v2 wrapper must
  // mirror that box EXACTLY — no padding AND the same fixed 120px height. The prior
  // `height:100%` filled the cell-inner (128px) so the table sat ~4px higher than
  // v1's centered 120px box; pinning the wrapper to 260×120 makes the centering
  // land the table on v1's pixels.
  return Box({
    style: { width: "260px", height: "120px", overflow: "auto", boxSizing: "border-box" },
    children: Table({
      columns: [
        // Mirror the v1 gallery's explicit column widths (name=180, size=80, sum
        // 260 = container) so the fixed-layout column boundaries land on the same
        // integer pixels as v1 instead of an auto 130/130 split.
        { id: "name", header: "Name", accessor: (r: { name: string }) => r.name, width: 180 },
        { id: "size", header: "Size", accessor: (r: { size: string }) => r.size, align: "right", width: 80 },
      ],
      data: rows,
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
// Window / app root — `window` renders the REAL Window chrome via windowPreview
// (the live Window self-registers with the WM, so its inert twin — same
// titlebar/body/resize pixels, no WM registration — fills the cell). The Cell
// flex-centers + 6px-pads the 240×140 frame, mirroring v1's gallery stage.
// document-window / dialog are pure inert builders → real renders.
// ════════════════════════════════════════════════════════════════════════════
export function window(): ElementSpec {
  // Manifest sample: title "Untitled" (uppercased into the OS-9 title chip),
  // 240×140 frame, body "Window body content.".
  return windowPreview({ title: "Untitled", width: 240, height: 140, children: "Window body content." });
}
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
// Media / DOM-only — webview NOT built (placeholder); img + video + code-editor
// + rich-text-editor are real exports.
// ════════════════════════════════════════════════════════════════════════════
export function richTextEditor(): ElementSpec {
  // Delegate to the extracted RichTextEditor widget (js/lib/pc-ui-dom/widgets/
  // rich-text-editor.tsx). v1's gallery renders the contenteditable surface as a
  // bordered 220×90 Cairo box centered in the 260×130 cell (.wstage: flex center
  // + 6px padding), so the v2 builder hands the widget the same 220×90 + the
  // sample content and lets the cell's center+pad place it identically to v1.
  return RichTextEditor({ width: 220, height: 90, content: "Editable text." });
}

export function codeEditor(): ElementSpec {
  // Delegate to the extracted CodeEditor widget (js/lib/pc-ui-dom/widgets/
  // code-editor.tsx). v1's gallery renders the CodeMirror chrome as a 220×90
  // gutter + code box centered in the 260×130 cell (.wstage: flex center + 6px
  // padding), so the v2 builder hands the widget the same 220×90 + the sample
  // source and lets the cell's center+pad place it identically to v1.
  return CodeEditor({ width: 220, height: 90, content: "const x = 1;\nconsole.log(x);" });
}

export function img(): ElementSpec {
  // The extracted Img widget (js/lib/pc-ui/widgets/img.tsx) renders v1's bare
  // <img object-fit:contain; image-rendering:pixelated> at the sample's 64×64
  // box. The cell's flex-center + 6px padding mirrors v1's `.wstage`, so no
  // extra wrapper — the 64×64 image lands centered in the 100×100 cell exactly
  // like the v1 reference. chrome-only: the bitmap pixels are the browser's.
  return Img({ src: "img/icons/pixelarticons/image.svg", fit: "contain", width: 64, height: 64, alt: "image" });
}
export function video(): ElementSpec {
  // Delegate to the extracted Video widget (js/lib/pc-ui-dom/widgets/video.ts).
  // The 200×120 stage is centered in the 240×160 cell exactly like the v1 gallery
  // stage (.wstage: flex center + 6px padding) so the v2 shot aligns with v1.
  return Box({
    style: { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", padding: "6px" },
    children: Video({ width: 200, height: 120 }),
  });
}
export function webview(): ElementSpec {
  // Delegate to the extracted Webview widget (js/lib/pc-ui-dom/widgets/webview.tsx).
  // v1's gallery renders the bordered frame at the sample's 200×120 (boot.js
  // `webview(s)`: 1px accent/0.5 border + bg-input + inset accent/0.12 hairline),
  // centered in the 240×160 cell by .wstage (flex center + 6px padding). The v2
  // builder hands the widget the same 200×120 and mirrors that center+pad so the
  // shot aligns with v1. chrome-only: the native <iframe> pixels are the browser's.
  return Box({
    style: { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", padding: "6px" },
    children: Webview({ width: 200, height: 120 }),
  });
}
