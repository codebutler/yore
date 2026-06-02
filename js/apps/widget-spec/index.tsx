// Widget Spec app (Phase 1 Task 9) — the living catalog + visual-diff baseline.
//
// One entry per foundation widget, rendered across variants × sizes × states.
// All entries are stacked in a single scrollable Window body so a single capture
// is the full baseline (routing/sidebar navigation is Phase 2 — YAGNI here).
//
// SINGLE-MODULE BY DESIGN: the Phase-0/1 sandbox loader (js/system/sandbox-host)
// evaluates ONE compartment module — an app's index.tsx cannot import sibling
// files yet (the require map resolves only pc-ui / pc-os/* / jsx-runtime). So the
// entries live here as local functions. They're authored as plain pc-ui function
// CALLS (not JSX) so the module is plain TS that `bun test` can import directly
// to assert each entry's inert spec output (the bun half of the per-widget test
// surface); the Playwright smoke (widget-spec-e2e) is the visual half.
//
// Pure pc-ui — no DOM (this dir is covered by the DOM-ban lint).
import {
  Window, VStack, HStack, Grid, Box, Text, Label, Icon, Button, Tooltip, AppRoot,
  Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput,
} from "pc-ui";
import type {
  ElementSpec, WidgetTree, LabelVariant, LabelSize, ButtonVariant, ButtonSize,
} from "pc-ui";

// ── Shared layout helpers ────────────────────────────────────────────────────
// A titled section: a heading over its content, with a hairline rule.
function Section(title: string, ...children: WidgetTree[]): ElementSpec {
  return VStack({
    gap: 10,
    style: { padding: "12px 14px", borderBottom: "1px solid rgb(var(--c-accent) / 0.25)" },
    children: [Label({ variant: "heading", size: "lg", children: title }), ...children],
  });
}

// A labelled row: a fixed-width caption on the left, swatches flowing right.
function Row(label: string, ...swatches: WidgetTree[]): ElementSpec {
  return HStack({
    gap: 12,
    align: "center",
    wrap: true,
    children: [
      Label({ variant: "caption", size: "sm", style: { width: "120px", flex: "0 0 120px" }, children: label }),
      HStack({ gap: 10, align: "center", wrap: true, children: swatches }),
    ],
  });
}

// A small caption under a swatch (so a state's name reads in the screenshot).
function Cap(text: string, swatch: WidgetTree): ElementSpec {
  return VStack({
    gap: 4,
    align: "center",
    children: [swatch, Label({ variant: "caption", size: "sm", children: text })],
  });
}

// ── Entry: Primitives ─────────────────────────────────────────────────────────
function frameBox(...children: ElementSpec[]): ElementSpec {
  return Box({
    style: { padding: "6px", border: "1px solid rgb(var(--c-fg) / 0.25)", background: "rgb(var(--c-fg) / 0.04)" },
    children,
  });
}

export function PrimitivesEntry(): ElementSpec {
  return Section(
    "Primitives",
    Row(
      "Box / Text",
      Cap("Box (flex)", frameBox(Box({ style: { width: "48px", height: "24px", background: "rgb(var(--c-accent) / 0.3)" } }))),
      Cap("Text", Text({ children: "inline span" })),
    ),
    Row(
      "Image / Canvas",
      Cap("Image", Image({ width: 24, height: 24, alt: "img", style: { width: "24px", height: "24px", background: "rgb(var(--c-fg) / 0.15)" } })),
      Cap(
        "Canvas",
        Canvas({
          width: 48,
          height: 32,
          style: { border: "1px solid rgb(var(--c-fg) / 0.3)" },
          draw: (ctx: unknown) => {
            // ctx is unknown because Canvas is backend-agnostic (DOM vs Skia); this
            // file only runs in a DOM context, so the host always passes a 2D context.
            // oxlint-disable-next-line typescript/consistent-type-assertions
            const c = ctx as CanvasRenderingContext2D;
            c.fillStyle = "rgba(120,120,200,0.5)";
            c.fillRect(4, 4, 40, 24);
          },
        }),
      ),
    ),
    Row(
      "Input / TextArea",
      Cap("Input", Input({ placeholder: "text…", value: "hello" })),
      Cap("disabled", Input({ value: "locked", disabled: true })),
      Cap("TextArea", TextArea({ value: "multi\nline", rows: 2 })),
    ),
    Row(
      "Checkbox / Radio",
      Cap("unchecked", Checkbox({})),
      Cap("checked", Checkbox({ checked: true })),
      Cap("radio a", Radio({ name: "demo", value: "a", checked: true })),
      Cap("radio b", Radio({ name: "demo", value: "b" })),
    ),
    Row(
      "Range / Select",
      Cap("Range", Range({ min: 0, max: 10, value: 4 })),
      Cap(
        "NativeSelect",
        NativeSelect({
          value: "b",
          options: [
            { value: "a", label: "Option A" },
            { value: "b", label: "Option B" },
            { value: "c", label: "Option C" },
          ],
        }),
      ),
    ),
    Row("FileInput", Cap("hidden + triggered", FileInput({ accept: "image/*" }))),
  );
}

// ── Entry: Stack / Grid ────────────────────────────────────────────────────────
function cell(n: number): ElementSpec {
  return Box({
    style: {
      width: "28px", height: "28px", display: "flex", alignItems: "center",
      justifyContent: "center", fontSize: "12px", color: "rgb(var(--c-fg))",
      background: "rgb(var(--c-accent) / 0.22)", border: "1px solid rgb(var(--c-accent) / 0.4)",
    },
    children: String(n),
  });
}

export function StackEntry(): ElementSpec {
  return Section(
    "Stack / Grid",
    Row("HStack gap=8", HStack({ gap: 8, children: [cell(1), cell(2), cell(3)] })),
    Row("VStack gap=8", VStack({ gap: 8, children: [cell(1), cell(2), cell(3)] })),
    Row(
      "HStack justify",
      HStack({
        gap: 8, justify: "space-between",
        style: { width: "200px", border: "1px dashed rgb(var(--c-fg) / 0.3)", padding: "4px" },
        children: [cell(1), cell(2), cell(3)],
      }),
    ),
    Row(
      "Grid columns=3",
      Grid({ columns: 3, gap: 6, style: { width: "120px" }, children: [cell(1), cell(2), cell(3), cell(4), cell(5), cell(6)] }),
    ),
    Label({ variant: "muted", size: "sm", children: "gap accepts a number (→px) or a CSS length string." }),
  );
}

// ── Entry: Label ───────────────────────────────────────────────────────────────
const LABEL_VARIANTS: LabelVariant[] = ["default", "muted", "caption", "heading", "code", "link", "value", "error"];
const LABEL_SIZES: LabelSize[] = ["sm", "md", "lg"];
const LABEL_SAMPLE: Record<LabelVariant, string> = {
  default: "Default text", muted: "Muted text", caption: "Caption", heading: "Heading",
  code: "code()", link: "A link", value: "1,234.50", error: "Error text",
};

export function LabelEntry(): ElementSpec {
  const rows = LABEL_VARIANTS.map((variant) =>
    Row(variant, ...LABEL_SIZES.map((size) => Label({ variant, size, children: LABEL_SAMPLE[variant] }))),
  );
  return Section("Label — 8 variants × 3 sizes", ...rows);
}

// ── Entry: Button ──────────────────────────────────────────────────────────────
const BTN_VARIANTS: ButtonVariant[] = ["default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help"];
const BTN_SIZES: ButtonSize[] = ["sm", "md", "lg"];
function btnLabel(variant: ButtonVariant): string | undefined {
  if (variant === "help") return "?";
  if (variant === "iconOnly") return undefined;
  return variant;
}

export function ButtonEntry(): ElementSpec {
  const variantRows = BTN_VARIANTS.map((variant) =>
    Row(
      variant,
      ...BTN_SIZES.map((size) =>
        Button({ variant, size, icon: variant === "iconOnly" ? "settings-cog" : undefined, children: btnLabel(variant) }),
      ),
    ),
  );
  const stateRow = Row(
    "states",
    Cap("default", Button({ children: "OK" })),
    Cap("active", Button({ active: true, children: "On" })),
    Cap("disabled", Button({ disabled: true, children: "No" })),
    Cap("primary", Button({ variant: "primary", children: "Save" })),
    Cap("with icon", Button({ icon: "check", children: "Apply" })),
    Cap("iconOnly", Button({ iconOnly: true, icon: "trash" })),
  );
  return Section("Button — 9 variants × 3 sizes", ...variantRows, stateRow);
}

// ── Entry: Icon ────────────────────────────────────────────────────────────────
const ICON_NAMES = ["home", "folder", "file-text", "trash", "search", "check", "close", "settings-cog", "edit", "info-box"];
const ICON_SIZES = [16, 24, 32];

export function IconEntry(): ElementSpec {
  const sizeRows = ICON_SIZES.map((size) => Row(`size=${size}`, ...ICON_NAMES.map((name) => Icon({ name, size }))));
  const colorRow = Row(
    "color tint",
    Cap("fg (default)", Icon({ name: "home", size: 24 })),
    Cap("accent", Icon({ name: "home", size: 24, color: "rgb(var(--c-accent))" })),
    Cap("warn", Icon({ name: "trash", size: 24, color: "rgb(var(--c-warn))" })),
  );
  return Section(
    "Icon — px-* SVG masks",
    HStack({ gap: 6, wrap: true, children: ICON_NAMES.map((n) => Label({ variant: "code", size: "sm", children: `px-${n}` })) }),
    ...sizeRows,
    colorRow,
  );
}

// ── Entry: Tooltip ─────────────────────────────────────────────────────────────
export function TooltipEntry(): ElementSpec {
  return Section(
    "Tooltip — declarative wrapper",
    Row(
      "wrapped button",
      Cap("hover (top)", Tooltip({ text: "Save the document", placement: "top", children: Button({ children: "Save" }) })),
      Cap("hover (bottom)", Tooltip({ text: "Discard changes", placement: "bottom", children: Button({ variant: "subtle", children: "Discard" }) })),
    ),
    Row("wrapped label", Tooltip({ text: "A tooltip on inline text", children: Label({ variant: "link", children: "What's this?" }) })),
    Label({ variant: "muted", size: "sm", children: "Layout-transparent wrapper (display:contents); never a native title=\"\"." }),
  );
}

// ── Entry: Window / AppRoot ────────────────────────────────────────────────────
// A real Window is position:absolute + WM-registered, so it can't be a swatch
// inside another window's body. These are inert chrome MOCKUPS reading the same
// --cb-* vars (with token fallbacks), so an AppRoot wrapper recolors them exactly
// as it would a real Window. The live widget is exercised by window-e2e.
function windowMock(opts: { label: string; utility?: boolean; noClose?: boolean; noTitlebar?: boolean }): ElementSpec {
  const tbH = opts.utility ? 14 : 20;
  const sz = opts.utility ? 8 : 11;
  const btns: ElementSpec[] = [];
  if (!opts.noClose) btns.push(Icon({ name: "close", size: sz, color: "var(--cb-close-tint, rgb(var(--c-fg) / 0.7))" }));
  btns.push(Icon({ name: "minus", size: sz, color: "rgb(var(--c-fg) / 0.7)" }));
  btns.push(Icon({ name: "plus", size: sz, color: "rgb(var(--c-fg) / 0.7)" }));
  const titlebar = opts.noTitlebar
    ? null
    : HStack({
        gap: 6, align: "center",
        style: {
          height: `var(--cb-titlebar-height, ${tbH}px)`, padding: "0 6px",
          background: "var(--cb-titlebar-bg, rgb(var(--c-accent) / 0.25))",
          color: "var(--cb-titlebar-fg, rgb(var(--c-fg)))",
          borderBottom: "var(--cb-titlebar-border, 1px solid rgb(var(--c-accent) / 0.55))",
        },
        children: [...btns, Label({ size: "sm", style: { flex: "1 1 auto", textAlign: "center" }, children: opts.label })],
      });
  return Box({
    style: {
      width: "180px", display: "flex", flexDirection: "column",
      background: "var(--cb-body-bg, var(--bg-window))",
      border: "var(--cb-body-border, 1px solid rgb(var(--c-accent) / 0.55))",
      borderRadius: "var(--cb-window-border-radius, 4px)",
      boxShadow: "var(--cb-window-shadow, 2px 2px 0 rgb(var(--c-fg) / 0.25))",
      overflow: "hidden",
    },
    // titlebar is ElementSpec | null; WidgetTree includes null, so no filter needed.
    children: [
      titlebar,
      Box({ style: { padding: "10px", minHeight: "40px", fontSize: "12px", color: "rgb(var(--c-fg) / 0.8)" }, children: "Window body" }),
    ],
  });
}

export function WindowEntry(): ElementSpec {
  return Section(
    "Window / AppRoot chrome",
    Row(
      "chrome variants",
      Cap("standard", windowMock({ label: "Standard" })),
      Cap("utility", windowMock({ label: "Utility", utility: true })),
      Cap("noClose", windowMock({ label: "No Close", noClose: true })),
      Cap("noTitlebar", windowMock({ label: "—", noTitlebar: true })),
    ),
    Row(
      "AppRoot theme override",
      Cap("default tokens", windowMock({ label: "Default" })),
      Cap(
        "--cb-titlebar-bg",
        AppRoot({
          id: "widget-spec-demo",
          theme: { "--cb-titlebar-bg": "rgb(var(--c-warn) / 0.35)", "--cb-titlebar-fg": "rgb(var(--c-fg))" },
          children: windowMock({ label: "Recolored" }),
        }),
      ),
    ),
    Label({
      variant: "muted", size: "sm",
      children: "Inert chrome mockups (a live Window is position:absolute + WM-registered). The --cb-* vars cascade from AppRoot into the mock the same as a real Window. See window-e2e for the live widget.",
    }),
  );
}

// ── App ────────────────────────────────────────────────────────────────────────
// Authored as a function CALL (not JSX) so the module is plain TS importable by
// `bun test`. The system wraps the bare Window return in an implicit AppRoot.
export function App(): ElementSpec {
  return Window({
    title: "Widget Spec",
    singleton: true,
    width: 620,
    height: 560,
    children: VStack({
      gap: 0,
      children: [
        Label({
          variant: "muted", size: "sm", style: { padding: "10px 14px" },
          children: "pc-ui v2 — Phase 1 foundation widgets. Each section is the visual-diff baseline for one widget across its variants × sizes × states.",
        }),
        PrimitivesEntry(),
        StackEntry(),
        LabelEntry(),
        ButtonEntry(),
        IconEntry(),
        TooltipEntry(),
        WindowEntry(),
      ],
    }),
  });
}
