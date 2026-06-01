// Widget Gallery entries — one builder per manifest widget id (the master list
// in scripts/visual/widgets/manifest.mjs). Each returns the V2 (emotion/recipe)
// render of the widget with the SAME sample content/props the v1 gallery uses,
// laid out to fill its [data-widget] cell so the v2 shot matches the v1 shot.
//
// EMOTION-ONLY (the v2 CSS model): every visual is `style:{}` on a primitive or
// a pc-ui widget — NO `.cb-*` / `px-*` class hooks, token colors only
// (rgb(var(--c-*) / α)), cursors via var(--cursor-*). Widgets exported from
// `pc-ui` are used directly; widgets without a dedicated v2 file yet are
// composed inline here from primitives + emotion (still the v2 emotion form —
// these inline compositions are the parity target the Stage-3 widget agents
// extract into js/lib/pc-ui/widgets/<id>.ts as they re-create to ~0% diff).
//
// SANDBOX: this is app code (runs in the SES compartment) — it imports only
// `pc-ui`. No DOM, no host reach.
import {
  Box, Text, Label, Icon, Button, Tooltip, Input, TextArea, Checkbox, Radio,
  Range, NativeSelect, Image, Canvas, HStack, Grid,
  Sidebar, SidebarSection, SidebarItem, Toolbar, Statusbar,
  ListTile, ListView, Table, Tree, FormField,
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

// ════════════════════════════════════════════════════════════════════════════
// Primitives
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
  // Deterministic draw: a filled accent rect + a diagonal line (matches the
  // manifest sample; the v1 gallery draws the identical shapes).
  return pad(
    Canvas({
      width: 120, height: 80,
      style: { width: "120px", height: "80px", border: "1px solid rgb(var(--c-fg) / 0.3)" },
      draw: (ctx: unknown) => {
        const c = ctx as {
          fillStyle: string; strokeStyle: string; lineWidth: number;
          fillRect: (x: number, y: number, w: number, h: number) => void;
          beginPath: () => void; moveTo: (x: number, y: number) => void;
          lineTo: (x: number, y: number) => void; stroke: () => void;
        };
        c.fillStyle = "rgba(91,141,239,0.5)";
        c.fillRect(12, 12, 96, 56);
        c.strokeStyle = "rgba(40,40,60,0.9)";
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(12, 68);
        c.lineTo(108, 12);
        c.stroke();
      },
    }),
  );
}
export function image(): ElementSpec {
  return pad(
    Image({ src: "img/icons/pixelarticons/folder.svg", width: 48, height: 48, alt: "folder", style: { width: "48px", height: "48px" } }),
    { alignItems: "center", justifyContent: "center", height: "100%" },
  );
}

// ════════════════════════════════════════════════════════════════════════════
// Foundation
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
const BTN_VARIANTS = ["default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help"] as const;
export function button(): ElementSpec {
  return Box({
    style: { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "6px", alignItems: "flex-start" },
    children: BTN_VARIANTS.map((v) =>
      v === "iconOnly"
        ? Button({ iconOnly: true, icon: "check" })
        : v === "help"
          ? Button({ variant: "help", children: "?" })
          : Button({ variant: v, children: "Button" }),
    ),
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
// Form (inline emotion compositions — no dedicated v2 file yet)
// ════════════════════════════════════════════════════════════════════════════
export function textField(): ElementSpec {
  return Box({
    style: { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "8px" },
    children: [
      Input({ value: "query", style: { width: "180px", ...INPUT_STYLE } }),
      // search variant: leading glyph + clear button inside the bordered field.
      Box({
        style: { width: "180px", display: "flex", alignItems: "center", gap: "6px", ...INPUT_STYLE, padding: "4px 6px" },
        children: [
          Icon({ name: "search", size: 14, color: "rgb(var(--c-fg) / 0.55)" }),
          Text({ style: { ...FONT, flex: "1 1 auto", color: "rgb(var(--c-fg) / 0.9)" }, children: "query" }),
          Icon({ name: "close", size: 14, color: "rgb(var(--c-fg) / 0.55)" }),
        ],
      }),
    ],
  });
}
export function slider(): ElementSpec {
  return Box({
    style: { padding: "12px 10px", display: "flex", alignItems: "center", gap: "8px" },
    children: [
      Range({ value: 60, min: 0, max: 100, style: { width: "160px" } }),
      Text({ style: { ...FONT, fontVariantNumeric: "tabular-nums", color: "rgb(var(--c-fg) / 0.8)" }, children: "60" }),
    ],
  });
}
export function select(): ElementSpec {
  // v1 cb-select: native-select look + a chevron-down mask at the right edge.
  return pad(
    Box({
      style: {
        ...INPUT_STYLE, padding: "4px 22px 4px 6px", width: "160px",
        position: "relative", display: "inline-block", lineHeight: "18px",
        cursor: "var(--cursor-pointer)", userSelect: "none",
      },
      children: [
        Text({ style: { ...FONT, color: "rgb(var(--c-fg) / 0.9)" }, children: "Two" }),
        Icon({
          name: "chevron-down",
          size: 14,
          color: "rgb(var(--c-fg) / 0.55)",
          style: { position: "absolute", right: "3px", top: "50%", marginTop: "-7px" },
        }),
      ],
    }),
  );
}
export function colorPicker(): ElementSpec {
  return Box({
    style: { padding: "10px", display: "flex", flexDirection: "column", gap: "10px" },
    children: [
      // Big swatch
      Box({ style: { width: "100%", height: "90px", background: "#5b8def", border: "1px solid rgb(var(--c-fg) / 0.3)" } }),
      // Hex field row
      Box({
        style: { display: "flex", alignItems: "center", gap: "8px" },
        children: [
          Box({ style: { width: "24px", height: "24px", background: "#5b8def", border: "1px solid rgb(var(--c-fg) / 0.35)" } }),
          Box({ style: { ...INPUT_STYLE, padding: "4px 6px", flex: "1 1 auto" }, children: Text({ style: { ...FONT, color: "rgb(var(--c-fg) / 0.9)" }, children: "#5B8DEF" }) }),
        ],
      }),
    ],
  });
}
export function datePicker(): ElementSpec {
  // A month grid (June 2003): header + 7-col day grid, the 15th selected.
  const dow = ["S", "M", "T", "W", "T", "F", "S"];
  // June 2003: 1st is a Sunday; 30 days.
  const cells: WidgetTree[] = [];
  for (let d = 1; d <= 30; d++) {
    const selected = d === 15;
    cells.push(
      Box({
        style: {
          ...FONT, fontSize: "12px",
          display: "flex", alignItems: "center", justifyContent: "center",
          height: "22px",
          color: selected ? "rgb(var(--c-fg))" : "rgb(var(--c-fg) / 0.8)",
          background: selected ? "rgb(var(--c-accent) / 0.45)" : "transparent",
          border: selected ? "1px solid rgb(var(--c-accent) / 0.8)" : "1px solid transparent",
          boxSizing: "border-box",
          cursor: "var(--cursor-pointer)",
        },
        children: String(d),
      }),
    );
  }
  return Box({
    style: { padding: "8px", display: "flex", flexDirection: "column", gap: "6px" },
    children: [
      Box({
        style: { ...FONT, display: "flex", alignItems: "center", justifyContent: "space-between", color: "rgb(var(--c-fg) / 0.9)" },
        children: [
          Icon({ name: "chevron-left", size: 14, color: "rgb(var(--c-fg) / 0.6)" }),
          Text({ style: { ...FONT, fontWeight: 600 }, children: "June 2003" }),
          Icon({ name: "chevron-right", size: 14, color: "rgb(var(--c-fg) / 0.6)" }),
        ],
      }),
      Grid({
        columns: 7, gap: 1,
        children: [
          ...dow.map((d) => Box({ style: { ...FONT, fontSize: "11px", textAlign: "center", color: "rgb(var(--c-fg) / 0.5)" }, children: d })),
          ...cells,
        ],
      }),
    ],
  });
}
export function timePicker(): ElementSpec {
  return pad(
    Box({
      style: { display: "flex", alignItems: "center", gap: "4px" },
      children: [
        Box({ style: { ...INPUT_STYLE, padding: "4px 8px" }, children: Text({ style: { ...FONT, fontVariantNumeric: "tabular-nums" }, children: "14" }) }),
        Text({ style: { ...FONT, color: "rgb(var(--c-fg) / 0.7)" }, children: ":" }),
        Box({ style: { ...INPUT_STYLE, padding: "4px 8px" }, children: Text({ style: { ...FONT, fontVariantNumeric: "tabular-nums" }, children: "30" }) }),
      ],
    }),
  );
}
export function autocomplete(): ElementSpec {
  const opts = ["alice", "alicia", "alistair"];
  return Box({
    style: { padding: "8px 10px" },
    children: [
      Input({ value: "ali", style: { width: "180px", ...INPUT_STYLE } }),
      // Open dropdown — reuses the menu surface look.
      Box({
        style: {
          width: "180px",
          marginTop: "2px",
          background: "var(--bg-window)",
          border: "1px solid rgb(var(--c-accent) / 0.5)",
          boxShadow: "2px 2px 0 rgb(var(--c-fg) / 0.2)",
        },
        children: opts.map((o, i) =>
          Box({
            style: {
              ...FONT, padding: "3px 10px", cursor: "var(--cursor-pointer)",
              color: "rgb(var(--c-fg) / 0.9)",
              background: i === 0 ? "rgb(var(--c-accent) / 0.22)" : "transparent",
            },
            children: o,
          }),
        ),
      }),
    ],
  });
}
export function tokenField(): ElementSpec {
  const tokens = ["alice@cb", "bob@cb"];
  return pad(
    Box({
      style: {
        width: "220px", ...INPUT_STYLE, padding: "4px 6px",
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px",
      },
      children: [
        ...tokens.map((t) =>
          Box({
            style: {
              ...FONT, fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px",
              background: "rgb(var(--c-accent) / 0.18)", border: "1px solid rgb(var(--c-accent) / 0.45)",
              padding: "1px 4px", color: "rgb(var(--c-fg) / 0.9)",
            },
            children: [t, Icon({ name: "close", size: 11, color: "rgb(var(--c-fg) / 0.55)" })],
          }),
        ),
        Text({ style: { ...FONT, color: "rgb(var(--c-fg) / 0.4)", flex: "1 1 auto" }, children: "Add recipient…" }),
      ],
    }),
  );
}
export function formField(): ElementSpec {
  return Box({
    style: { padding: "10px 12px" },
    children: FormField({
      label: "Screen name",
      helper: "Shown to your buddies.",
      children: Input({ value: "guest", style: { width: "200px", ...INPUT_STYLE } }),
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Content
// ════════════════════════════════════════════════════════════════════════════
// Identicon — a deterministic 5×5 symmetric grid (jdenticon-style), drawn
// synchronously from the seed hex (the SES compartment has no crypto.subtle, so
// the gallery seeds the pattern from the raw hex bytes; the v1 gallery draws the
// IDENTICAL algorithm so the pixels match). Rendered via Canvas.
function seedBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16) & 0xff);
  return out;
}
export function identicon(): ElementSpec {
  const seed = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
  const bytes = seedBytes(seed);
  const size = 48;
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: Canvas({
      width: size, height: size,
      style: { width: `${size}px`, height: `${size}px` },
      draw: (ctx: unknown) => {
        const c = ctx as { fillStyle: string; fillRect: (x: number, y: number, w: number, h: number) => void };
        const bits = (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
        const hue = ((bytes[3] * 360) / 256) | 0;
        const sat = 55 + (bytes[4] % 25);
        const light = 38 + (bytes[5] % 18);
        const fill = `hsl(${hue} ${sat}% ${light}%)`;
        const bg = `hsl(${hue} 30% 94%)`;
        const cell = size / 5;
        c.fillStyle = bg;
        c.fillRect(0, 0, size, size);
        c.fillStyle = fill;
        let bit = 0;
        for (let col = 0; col < 3; col++) {
          for (let row = 0; row < 5; row++) {
            const on = (bits >> bit) & 1;
            bit++;
            if (!on) continue;
            c.fillRect(col * cell, row * cell, cell, cell);
            if (col < 2) c.fillRect((4 - col) * cell, row * cell, cell, cell);
          }
        }
      },
    }),
  });
}
export function badge(): ElementSpec {
  const pill = (label: string): ElementSpec =>
    Box({
      style: {
        ...FONT, fontSize: "11px", minWidth: "16px", height: "16px", padding: "0 4px",
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        background: "rgb(var(--c-accent) / 0.85)", color: "var(--bg-window)",
        borderRadius: "8px", fontVariantNumeric: "tabular-nums", boxSizing: "border-box",
      },
      children: label,
    });
  return Box({
    style: { padding: "0", display: "flex", alignItems: "center", justifyContent: "center", gap: "16px", height: "100%" },
    children: [
      pill("3"),
      pill("42"),
      Box({ style: { width: "8px", height: "8px", borderRadius: "4px", background: "rgb(var(--c-accent) / 0.85)" } }),
    ],
  });
}
export function banner(): ElementSpec {
  const variants: Array<{ key: string; text: string; tint: string; border: string; fg: string }> = [
    { key: "readonly", text: "This document is read-only.", tint: "rgb(var(--c-fg) / 0.08)", border: "rgb(var(--c-fg) / 0.3)", fg: "rgb(var(--c-fg) / 0.8)" },
    { key: "unsaved", text: "Unsaved changes.", tint: "rgb(220 80 80 / 0.12)", border: "rgb(220 80 80 / 0.5)", fg: "rgb(220 80 80 / 0.95)" },
    { key: "info", text: "Connected to room.", tint: "rgb(var(--c-accent) / 0.12)", border: "rgb(var(--c-accent) / 0.5)", fg: "rgb(var(--c-fg) / 0.9)" },
    { key: "warning", text: "Low disk space.", tint: "rgb(230 170 40 / 0.15)", border: "rgb(230 170 40 / 0.6)", fg: "rgb(var(--c-fg) / 0.9)" },
  ];
  return Box({
    style: { padding: "8px 10px", display: "flex", flexDirection: "column", gap: "8px" },
    children: variants.map((v) =>
      Box({
        style: {
          ...FONT, fontSize: "13px", padding: "5px 8px", background: v.tint,
          border: `1px solid ${v.border}`, color: v.fg,
          display: "flex", alignItems: "center", gap: "6px",
        },
        children: [Icon({ name: "info-box", size: 14, color: v.fg }), v.text],
      }),
    ),
  });
}
export function chip(): ElementSpec {
  // v1 .filter-btn pill: bordered, accent tint when active.
  const chips: Array<{ label: string; active?: boolean }> = [
    { label: "All", active: true }, { label: "Unread" }, { label: "Flagged" },
  ];
  return Box({
    style: { padding: "12px 10px", display: "flex", gap: "6px", alignItems: "center" },
    children: chips.map((ch) =>
      Box({
        style: {
          ...FONT, fontSize: "13px", padding: "1px 10px", cursor: "var(--cursor-pointer)",
          border: "1px solid rgb(var(--c-accent) / 0.4)",
          background: ch.active ? "rgb(var(--c-accent) / 0.25)" : "transparent",
          color: ch.active ? "rgb(var(--c-fg))" : "rgb(var(--c-fg) / 0.8)",
          borderColor: ch.active ? "rgb(var(--c-accent) / 0.7)" : "rgb(var(--c-accent) / 0.4)",
        },
        children: ch.label,
      }),
    ),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Layout / chrome
// ════════════════════════════════════════════════════════════════════════════
export function card(): ElementSpec {
  // v1 .cb-panel: bordered tinted panel, uppercase dim title + body.
  return Box({
    style: { padding: "8px" },
    children: Box({
      style: {
        display: "flex", flexDirection: "column", gap: "6px",
        border: "1px solid rgb(var(--c-accent) / 0.3)", background: "rgb(var(--c-accent) / 0.04)",
        padding: "8px 10px",
      },
      children: [
        Text({ style: { ...FONT, fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.06em", color: "rgb(var(--c-fg) / 0.6)" }, children: "Network" }),
        Text({ style: { ...FONT, color: "rgb(var(--c-fg) / 0.85)", whiteSpace: "pre-line" }, children: "Two lines of\ncard body content." }),
      ],
    }),
  });
}
export function expander(): ElementSpec {
  return Box({
    style: { padding: "8px 10px" },
    children: [
      Box({
        style: { ...FONT, display: "flex", alignItems: "center", gap: "6px", cursor: "var(--cursor-pointer)", color: "rgb(var(--c-fg) / 0.9)", fontWeight: 600 },
        children: [Icon({ name: "chevron-down", size: 14, color: "rgb(var(--c-fg) / 0.7)" }), "Advanced options"],
      }),
      Box({
        style: { ...FONT, padding: "6px 0 0 20px", color: "rgb(var(--c-fg) / 0.8)" },
        children: "Body shown when expanded.",
      }),
    ],
  });
}
export function splitter(): ElementSpec {
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: Box({
      style: { display: "flex", height: "100%", border: "1px solid rgb(var(--c-accent) / 0.3)" },
      children: [
        Box({ style: { ...FONT, flex: "0 0 90px", display: "flex", alignItems: "center", justifyContent: "center", color: "rgb(var(--c-fg) / 0.8)", background: "rgb(var(--c-accent) / 0.05)" }, children: "Sidebar" }),
        Box({ style: { width: "5px", background: "rgb(var(--c-accent) / 0.35)", cursor: "var(--cursor-col-resize)" } }),
        Box({ style: { ...FONT, flex: "1 1 auto", display: "flex", alignItems: "center", justifyContent: "center", color: "rgb(var(--c-fg) / 0.8)" }, children: "Content" }),
      ],
    }),
  });
}
export function divider(): ElementSpec {
  return Box({
    style: { padding: "10px 14px", display: "flex", alignItems: "center", gap: "16px", height: "100%", boxSizing: "border-box" },
    children: [
      // horizontal
      Box({ style: { flex: "1 1 auto", height: "100%", display: "flex", alignItems: "center" }, children: Box({ style: { width: "100%", borderTop: "1px solid rgb(var(--c-accent) / 0.4)" } }) }),
      // vertical
      Box({ style: { width: "1px", alignSelf: "stretch", background: "rgb(var(--c-accent) / 0.4)" } }),
      Box({ style: { flex: "1 1 auto", height: "100%", display: "flex", alignItems: "center" }, children: Box({ style: { width: "100%", borderTop: "1px solid rgb(var(--c-accent) / 0.4)" } }) }),
    ],
  });
}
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
export function appBar(): ElementSpec {
  return Box({
    style: { display: "flex", alignItems: "center", height: "100%" },
    children: Box({
      style: {
        width: "100%", display: "flex", alignItems: "center", gap: "8px",
        padding: "4px 8px", borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
        background: "rgb(var(--c-accent) / 0.06)",
      },
      children: [
        Text({ style: { ...FONT, flex: "1 1 auto", fontWeight: 600, color: "rgb(var(--c-fg) / 0.9)" }, children: "Untitled" }),
        Button({ variant: "toolbar", icon: "check", children: "Save" }),
      ],
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Navigation / selection
// ════════════════════════════════════════════════════════════════════════════
export function tabs(): ElementSpec {
  const tabsData: Array<{ label: string; active?: boolean }> = [
    { label: "Inbox", active: true }, { label: "Sent" }, { label: "Drafts" },
  ];
  return Box({
    style: { display: "flex", alignItems: "flex-end", height: "100%", padding: "0 6px", boxSizing: "border-box" },
    children: Box({
      style: { display: "flex", gap: "2px", borderBottom: "1px solid rgb(var(--c-accent) / 0.4)", width: "100%" },
      children: tabsData.map((t) =>
        Box({
          style: {
            ...FONT, padding: "4px 12px", cursor: "var(--cursor-pointer)",
            border: "1px solid rgb(var(--c-accent) / 0.4)", borderBottom: "none",
            marginBottom: "-1px",
            background: t.active ? "var(--bg-window)" : "rgb(var(--c-accent) / 0.08)",
            color: t.active ? "rgb(var(--c-fg))" : "rgb(var(--c-fg) / 0.7)",
            fontWeight: t.active ? 600 : 400,
          },
          children: t.label,
        }),
      ),
    }),
  });
}
function menuSurface(items: Array<{ label?: string; accel?: string; separator?: boolean; danger?: boolean }>): ElementSpec {
  return Box({
    style: {
      width: "100%", height: "100%", boxSizing: "border-box",
      background: "var(--bg-window)", border: "1px solid rgb(var(--c-accent) / 0.5)",
      boxShadow: "2px 2px 0 rgb(var(--c-fg) / 0.2)", padding: "3px 0",
      display: "flex", flexDirection: "column",
    },
    children: items.map((it) =>
      it.separator
        ? Box({ style: { height: "0", borderTop: "1px solid rgb(var(--c-accent) / 0.25)", margin: "3px 0" } })
        : Box({
            style: {
              ...FONT, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "20px",
              padding: "3px 14px", cursor: "var(--cursor-pointer)",
              color: it.danger ? "rgb(220 80 80 / 0.95)" : "rgb(var(--c-fg) / 0.9)",
            },
            children: [
              Text({ style: { ...FONT, color: "inherit" }, children: it.label ?? "" }),
              it.accel ? Text({ style: { ...FONT, fontSize: "12px", color: "rgb(var(--c-fg) / 0.45)" }, children: it.accel }) : null,
            ].filter(Boolean) as WidgetTree[],
          }),
    ),
  });
}
export function menu(): ElementSpec {
  return menuSurface([
    { label: "New", accel: "Ctrl+N" },
    { label: "Open…", accel: "Ctrl+O" },
    { separator: true },
    { label: "Quit", accel: "Ctrl+Q" },
  ]);
}
export function contextMenu(): ElementSpec {
  return menuSurface([
    { label: "Open" },
    { label: "Rename" },
    { separator: true },
    { label: "Move to Trash", danger: true },
  ]);
}
export function popover(): ElementSpec {
  return Box({
    style: { padding: "16px 12px 8px", display: "flex", justifyContent: "center" },
    children: Box({
      style: { position: "relative", width: "180px" },
      children: [
        // arrow (top, centered)
        Box({
          style: {
            position: "absolute", top: "-7px", left: "50%", marginLeft: "-7px",
            width: "0", height: "0",
            borderLeft: "7px solid transparent", borderRight: "7px solid transparent",
            borderBottom: "7px solid rgb(var(--c-accent) / 0.5)",
          },
        }),
        Box({
          style: {
            ...FONT, background: "var(--bg-window)", border: "1px solid rgb(var(--c-accent) / 0.5)",
            boxShadow: "2px 2px 0 rgb(var(--c-fg) / 0.2)", padding: "8px 10px",
            color: "rgb(var(--c-fg) / 0.9)",
          },
          children: "Popover body content.",
        }),
      ],
    }),
  });
}
export function listTile(): ElementSpec {
  return Box({
    style: { display: "flex", alignItems: "center", height: "100%", padding: "0 4px" },
    children: ListTile({
      layout: "list",
      icon: "file",
      label: "report.txt",
      style: { width: "220px" },
      children: HStack({
        gap: 10, align: "center",
        style: { marginLeft: "auto", flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.55)", fontSize: "13px" },
        children: [
          Text({ style: { ...FONT, fontSize: "13px" }, children: "12 KB" }),
          Text({ style: { ...FONT, fontSize: "13px" }, children: "Today" }),
        ],
      }),
    }),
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
  return Box({
    style: { padding: "6px", height: "100%", boxSizing: "border-box" },
    children: Tree({
      nodes: [
        { id: "home", label: "Home", icon: "folder", children: [
          { id: "docs", label: "Documents", icon: "folder" },
          { id: "pics", label: "Pictures", icon: "folder" },
        ] },
        { id: "net", label: "Network", icon: "folder", children: [{ id: "shared", label: "Shared", icon: "folder" }] },
      ],
      expanded: new Set(["home"]),
      value: "docs",
      style: { height: "100%" },
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Data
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
  // 3 columns (A/B/C) × 3 rows; A2 active. Header row + row numbers, gridlines.
  const cols = ["A", "B", "C"];
  const data: Record<string, string> = { A1: "Item", B1: "Qty", A2: "Apples", B2: "5" };
  const cellStyle = (active: boolean): StyleObject => ({
    ...FONT, fontSize: "13px", padding: "2px 5px", minWidth: "60px", height: "20px", boxSizing: "border-box",
    border: active ? "2px solid rgb(var(--c-accent) / 0.9)" : "1px solid rgb(var(--c-accent) / 0.25)",
    color: "rgb(var(--c-fg) / 0.9)", background: "var(--bg-input)", overflow: "hidden", whiteSpace: "nowrap",
  });
  const headStyle: StyleObject = {
    ...FONT, fontSize: "12px", padding: "2px 5px", textAlign: "center", height: "18px", boxSizing: "border-box",
    border: "1px solid rgb(var(--c-accent) / 0.3)", background: "rgb(var(--c-accent) / 0.1)", color: "rgb(var(--c-fg) / 0.7)",
  };
  const rows: WidgetTree[] = [];
  // header row: corner + A/B/C
  rows.push(Box({ style: { ...headStyle, width: "24px", minWidth: "24px" }, children: "" }));
  for (const cName of cols) rows.push(Box({ style: headStyle, children: cName }));
  for (let r = 1; r <= 3; r++) {
    rows.push(Box({ style: { ...headStyle, width: "24px", minWidth: "24px" }, children: String(r) }));
    for (const cName of cols) {
      const key = `${cName}${r}`;
      rows.push(Box({ style: cellStyle(key === "A2"), children: data[key] ?? "" }));
    }
  }
  return Box({
    style: { padding: "8px", display: "grid", gridTemplateColumns: "24px repeat(3, 1fr)", gap: "0" },
    children: rows,
  });
}
export function empty(): ElementSpec {
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: Text({ style: { ...FONT, fontStyle: "italic", color: "rgb(var(--c-fg) / 0.5)" }, children: "No messages yet" }),
  });
}
export function progress(): ElementSpec {
  const bar = (value: number | null, height: number): ElementSpec =>
    Box({
      style: {
        width: "180px", height: `${height}px`, boxSizing: "border-box",
        background: value == null
          ? "repeating-linear-gradient(-45deg, rgb(var(--c-accent) / 0.08) 0 6px, rgb(var(--c-accent) / 0.25) 6px 12px)"
          : "rgb(var(--c-accent) / 0.08)",
        border: "1px solid rgb(var(--c-accent) / 0.35)", overflow: "hidden",
      },
      children: value == null ? null : Box({ style: { width: `${value * 100}%`, height: "100%", background: "rgb(var(--c-accent) / 0.55)" } }),
    });
  return Box({
    style: { padding: "12px 10px", display: "flex", flexDirection: "column", gap: "12px" },
    children: [bar(0.6, 8), bar(0.6, 4), bar(null, 8)],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Window / app root
// ════════════════════════════════════════════════════════════════════════════
// A windowed widget is position:absolute + WM-registered, so it can't sit inside
// another window's body. The gallery captures an inert chrome MOCKUP reading the
// SAME --cb-* vars (with token fallbacks) — pixel-identical to the real frame.
function windowFrame(opts: { title: string; body: string; document?: { fileIcon: string; dirty: boolean } }): ElementSpec {
  const closeTint = opts.document?.dirty ? "rgb(220 80 80 / 0.95)" : "rgb(var(--c-fg) / 0.7)";
  const titleChildren: WidgetTree[] = [];
  // close / min / max buttons (left, classic-mac order in v1's chrome)
  titleChildren.push(
    Icon({ name: "close", size: 11, color: closeTint }),
    Icon({ name: "minus", size: 11, color: "rgb(var(--c-fg) / 0.7)" }),
    Icon({ name: "plus", size: 11, color: "rgb(var(--c-fg) / 0.7)" }),
  );
  const label: WidgetTree[] = [];
  if (opts.document) {
    label.push(Icon({ name: opts.document.fileIcon, size: 13, color: "rgb(var(--c-fg) / 0.8)" }));
  }
  label.push(Text({ style: { ...FONT, color: "var(--cb-titlebar-fg, rgb(var(--c-fg)))" }, children: opts.title }));
  if (opts.document) {
    label.push(Icon({ name: "chevron-down", size: 11, color: "rgb(var(--c-fg) / 0.6)" }));
  }
  return Box({
    style: {
      width: "240px", display: "flex", flexDirection: "column",
      background: "var(--cb-body-bg, var(--bg-window))",
      border: "var(--cb-body-border, 1px solid rgb(var(--c-accent) / 0.55))",
      borderRadius: "var(--cb-window-border-radius, 4px)",
      boxShadow: "var(--cb-window-shadow, 2px 2px 0 rgb(var(--c-fg) / 0.25))",
      overflow: "hidden",
    },
    children: [
      Box({
        style: {
          height: "var(--cb-titlebar-height, 20px)", display: "flex", alignItems: "center", gap: "6px", padding: "0 6px",
          background: "var(--cb-titlebar-bg, rgb(var(--c-accent) / 0.25))",
          borderBottom: "var(--cb-titlebar-border, 1px solid rgb(var(--c-accent) / 0.55))",
        },
        children: [
          ...titleChildren,
          Box({ style: { flex: "1 1 auto", display: "flex", alignItems: "center", justifyContent: "center", gap: "5px" }, children: label }),
        ],
      }),
      Box({ style: { padding: "10px", height: "100px", fontSize: "12px", color: "rgb(var(--c-fg) / 0.8)", ...FONT }, children: opts.body }),
    ],
  });
}
export function windowWidget(): ElementSpec {
  return Box({ style: { padding: "12px", display: "flex", justifyContent: "center" }, children: windowFrame({ title: "Untitled", body: "Window body content." }) });
}
export function documentWindow(): ElementSpec {
  return Box({ style: { padding: "12px", display: "flex", justifyContent: "center" }, children: windowFrame({ title: "Draft", body: "Document body.", document: { fileIcon: "file", dirty: true } }) });
}
export function dialog(): ElementSpec {
  return Box({
    style: { padding: "10px", display: "flex", justifyContent: "center" },
    children: Box({
      style: {
        width: "260px", background: "var(--bg-window)", border: "1px solid rgb(var(--c-accent) / 0.55)",
        boxShadow: "3px 3px 0 rgb(var(--c-fg) / 0.25)", display: "flex", flexDirection: "column",
      },
      children: [
        Box({ style: { ...FONT, padding: "6px 10px", fontWeight: 600, background: "rgb(var(--c-accent) / 0.25)", borderBottom: "1px solid rgb(var(--c-accent) / 0.4)", color: "rgb(var(--c-fg))" }, children: "Confirm" }),
        Box({ style: { ...FONT, padding: "12px 10px", color: "rgb(var(--c-fg) / 0.9)" }, children: "Delete this file? This cannot be undone." }),
        Box({
          style: { display: "flex", gap: "6px", justifyContent: "flex-end", padding: "8px 10px" },
          children: [
            Button({ children: "Cancel" }),
            Box({
              style: {
                ...FONT, padding: "3px 12px", cursor: "var(--cursor-pointer)",
                border: "1px solid rgb(220 80 80 / 0.7)", background: "rgb(220 80 80 / 0.12)", color: "rgb(220 80 80 / 0.95)",
                lineHeight: "18px",
              },
              children: "Delete",
            }),
          ],
        }),
      ],
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Media / DOM-only (we own the box/chrome only)
// ════════════════════════════════════════════════════════════════════════════
export function img(): ElementSpec {
  return Box({
    style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
    children: Image({ src: "img/icons/pixelarticons/image.svg", width: 64, height: 64, style: { width: "64px", height: "64px", objectFit: "contain" } }),
  });
}
function editorChrome(content: string, mono: boolean): ElementSpec {
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: Box({
      style: {
        width: "220px", height: "90px", boxSizing: "border-box",
        ...FONT, ...(mono ? { fontFamily: "ui-monospace, monospace" } : {}),
        padding: "6px 8px", color: "rgb(var(--c-fg) / 0.9)", background: "var(--bg-input)",
        border: "1px solid rgb(var(--c-accent) / 0.4)", overflow: "hidden", whiteSpace: "pre-wrap",
      },
      children: content,
    }),
  });
}
export function richTextEditor(): ElementSpec { return editorChrome("Editable text.", false); }
export function codeEditor(): ElementSpec { return editorChrome("const x = 1;\nconsole.log(x);", true); }
export function video(): ElementSpec {
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: Box({
      style: { width: "200px", height: "120px", boxSizing: "border-box", background: "#000", border: "1px solid rgb(var(--c-fg) / 0.4)", display: "flex", flexDirection: "column", justifyContent: "flex-end" },
      children: Box({
        style: { display: "flex", alignItems: "center", gap: "8px", padding: "3px 6px", background: "rgb(0 0 0 / 0.6)" },
        children: [
          Icon({ name: "play", size: 14, color: "rgb(255 255 255 / 0.85)" }),
          Box({ style: { flex: "1 1 auto", height: "3px", background: "rgb(255 255 255 / 0.3)" }, children: Box({ style: { width: "30%", height: "100%", background: "rgb(255 255 255 / 0.8)" } }) }),
          Text({ style: { ...FONT, fontSize: "11px", color: "rgb(255 255 255 / 0.85)" }, children: "0:12" }),
        ],
      }),
    }),
  });
}
export function webview(): ElementSpec {
  return Box({
    style: { padding: "8px", height: "100%", boxSizing: "border-box" },
    children: Box({
      style: { width: "200px", height: "120px", boxSizing: "border-box", background: "var(--bg-window)", border: "1px solid rgb(var(--c-fg) / 0.4)" },
    }),
  });
}
