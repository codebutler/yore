// Retained ColorPickerPanel widget (Wrench roadmap I9).
//
// The toolkit's answer to `<input type="color">` — the last browser-native
// control the desktop still borrowed, and the one CLAUDE.md listed under
// "Known gaps". The native input opened an OS colour panel painted in the
// host's visual language, not Yore's, and reported only a raw `input` stream:
// no notion of a provisional value, no cancel, and no way to offer the theme's
// own colours. Those are one problem, not three — the value contract belonged
// to the browser, so nothing above it could describe a colour CHOICE.
//
// The contract here is closed and value-only:
//
//   * A colour is a lowercase `#rrggbb` string. That is exactly what all four
//     original native-input callers stored (Burst's fills/strokes/effects,
//     Page's `foreColor`, Slide's paint colour, Buzz's composer colour), so no
//     caller changed how it persists anything. There is no alpha channel
//     because no caller had one. `normalizeColorHex` is the one door every
//     string comes through.
//
//   * A choice reports as `{ value, phase }`: `preview` (provisional — paint
//     it, do not record it), `commit` (this is the value; close the step) or
//     `cancel` (the gesture is over and the value is the one the picker opened
//     with). That is the shape `PropertyGrid` already emits, which is why
//     Burst's live-preview-then-one-undo-step gesture survives the swap.
//
//   * Theme entries resolve through the renderer's palette when the panel is
//     built, so a "theme" swatch stores the concrete hex the theme paints
//     TODAY, while the swatch itself is PAINTED from the token and so flips
//     with light/dark mode. Wrench's `null = theme` properties are the later
//     consumer that keeps the token itself — a property-model decision above
//     this widget, not something this contract should guess.
//
// Two widgets ship, deliberately split: this module is the BODY (grid + theme
// row + recents + hex field); `./color-picker.ts` is the swatch button that
// opens it in an anchored popover. Wrench's Color Palette panel docks the body
// with no trigger at all — the reason the two are separable.

import { effect, signal } from "../../../std/signal.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { ThemeColor } from "../../../platform/renderer/types.ts";
import {
  readPersistentValue,
  writePersistentValue,
} from "../../../platform/renderer/persistent-storage.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { SectionHeader } from "./section-header.ts";
import {
  Widget,
  accentColor,
  backgroundColor,
  buttonColor,
  dangerColor,
  foregroundColor,
  fr,
  hexColor,
  inputColor,
  px,
  shareColor,
  successColor,
  warningColor,
  windowColor,
} from "./widget.ts";

/** Provisional, final, or abandoned — see the header. */
export type ColorPickerPhase = "preview" | "commit" | "cancel";

/** One immutable colour report. `value` is always a normalized `#rrggbb`. */
export interface ColorChange {
  readonly value: string;
  readonly phase: ColorPickerPhase;
}

/** The fixed 8×5 swatch grid: a grey ramp, then eight hues at four
 *  lightnesses. Written out rather than generated so a review reads the exact
 *  colours the user is offered. */
export const COLOR_PICKER_PALETTE: readonly string[] = [
  "#000000",
  "#3f3f3f",
  "#5f5f5f",
  "#808080",
  "#a0a0a0",
  "#c0c0c0",
  "#e0e0e0",
  "#ffffff",
  "#7f0000",
  "#7f3f00",
  "#7f7f00",
  "#007f00",
  "#007f7f",
  "#00007f",
  "#3f007f",
  "#7f007f",
  "#bf0000",
  "#bf5f00",
  "#bfbf00",
  "#00bf00",
  "#00bfbf",
  "#0000bf",
  "#5f00bf",
  "#bf00bf",
  "#ff0000",
  "#ff7f00",
  "#ffff00",
  "#00ff00",
  "#00ffff",
  "#0000ff",
  "#7f00ff",
  "#ff00ff",
  "#ff7f7f",
  "#ffbf7f",
  "#ffff7f",
  "#7fff7f",
  "#7fffff",
  "#7f7fff",
  "#bf7fff",
  "#ff7fff",
];

/** One theme-palette entry offered in the picker's Theme row. */
export interface ColorPickerThemeEntry {
  /** The palette token, for both the paint and the runtime resolution. */
  readonly token:
    | "accent"
    | "foreground"
    | "background"
    | "window"
    | "button"
    | "input"
    | "success"
    | "warning"
    | "danger"
    | "share";
  readonly label: string;
  readonly color: ThemeColor;
}

/** Every palette token a document colour could sensibly mean. */
export const COLOR_PICKER_THEME_TOKENS: readonly ColorPickerThemeEntry[] = [
  { token: "accent", label: "Accent", color: accentColor() },
  { token: "foreground", label: "Foreground", color: foregroundColor() },
  { token: "background", label: "Background", color: backgroundColor() },
  { token: "window", label: "Window", color: windowColor() },
  { token: "button", label: "Button", color: buttonColor() },
  { token: "input", label: "Input", color: inputColor() },
  { token: "success", label: "Success", color: successColor() },
  { token: "warning", label: "Warning", color: warningColor() },
  { token: "danger", label: "Danger", color: dangerColor() },
  { token: "share", label: "Share", color: shareColor() },
];

const PALETTE_COLUMNS = 8;
const THEME_COLUMNS = 5;
const RECENTS_LIMIT = 8;
const RECENTS_KEY = "yore-color-picker.recents";
const SWATCH_PITCH = 18;
const SWATCH_HEIGHT = 16;
const GRID_WIDTH = PALETTE_COLUMNS * SWATCH_PITCH - 2;

/** The box the native swatch occupied, so `ColorPicker` (and any caller
 *  matching a classic layout) has one place to read it from. */
export const COLOR_PICKER_TRIGGER = { width: 30, height: 22 } as const;

/** Accepts `#rgb`, `#rrggbb`, and either without the hash; returns the
 *  canonical lowercase `#rrggbb`, or null when the text is not a colour yet.
 *  The lone door into the value contract, so "what counts as a colour" is
 *  decided in exactly one place. */
export function normalizeColorHex(input: string): string | null {
  const text = input.trim().toLowerCase();
  const body = text.startsWith("#") ? text.slice(1) : text;
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(body)) return null;
  const full = body.length === 3 ? [...body].map((digit) => digit + digit).join("") : body;
  return `#${full}`;
}

/** Resolve the live palette to the concrete hex each theme swatch commits. */
export function resolveThemeColors(environment: UiEnvironment): readonly string[] {
  const palette = environment.services.preferences.read().palette;
  const byte = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return COLOR_PICKER_THEME_TOKENS.map((entry) => {
    const [red, green, blue] = palette[entry.token].rgb;
    return `#${byte(red)}${byte(green)}${byte(blue)}`;
  });
}

/** The most recently committed colours, newest first. */
export function recentColors(): readonly string[] {
  const raw = readPersistentValue(RECENTS_KEY);
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const value = normalizeColorHex(part);
    if (value && !out.includes(value)) out.push(value);
    if (out.length === RECENTS_LIMIT) break;
  }
  return out;
}

function rememberColor(value: string): void {
  const next = [value, ...recentColors().filter((item) => item !== value)].slice(0, RECENTS_LIMIT);
  writePersistentValue(RECENTS_KEY, next.join(","));
}

/** One navigable run of swatches. The panel keeps a flat entry list plus these
 *  spans, so arrow keys move by column inside a run and still cross between
 *  runs of different widths. */
interface SwatchGroup {
  readonly start: number;
  readonly count: number;
  readonly columns: number;
}

interface SwatchEntry {
  readonly value: string;
  readonly label: string;
  /** Present for a theme entry: paint the token, commit the resolved hex. */
  readonly paint?: ThemeColor;
}

export interface ColorPickerPanelOptions {
  /** The colour the panel opens with — what `cancel` restores. */
  readonly value: string;
  /** Where the theme row reads its palette. */
  readonly environment: UiEnvironment;
  /**
   * `once` is the popover transaction: the first commit or cancel settles the
   * panel and later reports are ignored so dismissal cannot double-fire.
   * `repeat` (the docked default) starts a fresh transaction after each
   * commit, so the next swatch or Enter still reaches `onChange`.
   */
  readonly transaction?: "once" | "repeat";
}

/**
 * The picker body: palette grid, theme row, recents and a hex field.
 *
 * Mounted inside a popover by `ColorPicker`, or docked directly by a panel
 * that wants the picker always-on (Wrench's Color Palette). It owns the
 * provisional value and reports every change; it never mutates anything.
 */
const ARROW_MOVES: Record<string, "left" | "right" | "up" | "down" | undefined> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

export class ColorPickerPanel extends Box {
  #initial: string;
  readonly #current;
  readonly #focused = signal(-1);
  readonly #entries: SwatchEntry[] = [];
  readonly #groups: SwatchGroup[] = [];
  readonly #hex: Input;
  readonly #transaction: "once" | "repeat";
  #onChange: ((change: ColorChange) => void) | null = null;
  #settled = false;
  /** Descendants currently focused. A docked panel only takes keys while one is. */
  #focusedInside = 0;

  constructor(options: ColorPickerPanelOptions) {
    super();
    this.#initial = normalizeColorHex(options.value) ?? "#000000";
    this.#current = signal(this.#initial);
    this.#transaction = options.transaction ?? "repeat";

    this.flexCol()
      .gap(5)
      .padX(6)
      .padY(6)
      .border(accentColor(0.55))
      .bg(windowColor())
      .shadow(accentColor(0.2), 2, 2, 0)
      .semantics({ role: "group", label: "Color picker" });

    this.child(
      this.#grid(
        COLOR_PICKER_PALETTE.map((hex) => ({ value: hex, label: hex })),
        PALETTE_COLUMNS,
      ),
    );

    const themeColors = resolveThemeColors(options.environment);
    this.child(this.#caption("Theme"));
    this.child(
      this.#grid(
        COLOR_PICKER_THEME_TOKENS.map((entry, index) => ({
          value: themeColors[index],
          label: entry.label,
          paint: entry.color,
        })),
        THEME_COLUMNS,
      ),
    );

    const recents = recentColors();
    if (recents.length) {
      this.child(this.#caption("Recent"));
      this.child(
        this.#grid(
          recents.map((hex) => ({ value: hex, label: hex })),
          PALETTE_COLUMNS,
        ),
      );
    }

    const preview = new Box()
      .w(22)
      .h(20)
      .boxBorder()
      .border(foregroundColor(0.35))
      .bg(hexColor(this.#initial));
    this.#hex = new Input({ bare: true })
      .mono()
      .size(13)
      .grow()
      .minW(0)
      .h(20)
      .padX(4)
      .padY(0)
      .boxBorder()
      .bg(inputColor())
      .border(foregroundColor(0.3))
      .color(foregroundColor(0.9))
      .value(this.#initial)
      .placeholder("#rrggbb")
      .semantics({ label: "Hex color" });
    this.#hex.onInput((raw) => {
      const hex = normalizeColorHex(raw);
      if (hex) this.#apply(hex, "preview", { echoToField: false });
    });
    this.child(new Box().flexRow().items("center").gap(4).child(preview).child(this.#hex));

    this.own(effect(() => preview.bg(hexColor(this.#current.get()))));
    this.onFocusEvent((event) => {
      this.#focusedInside = Math.max(0, this.#focusedInside + (event.focused ? 1 : -1));
    });
    // Roving keys belong to this body only once it is on screen. A popover
    // (`once`) owns them for the open gesture. A docked panel (`repeat`)
    // owns them only while focus is inside it — otherwise Escape, Enter, and
    // arrows never reach the rest of the environment. The handler is a no-op
    // until mount, so the popover's import wait does not intercept keys.
    this.own(
      options.environment.services.keyboard.push("color-picker-panel", (event) => {
        if (this.lifecycle !== "mounted") return;
        if (this.#transaction !== "once" && this.#focusedInside === 0) return;
        if (event.kind !== "down") return;
        if (event.key === "Escape") {
          this.cancel();
          return true;
        }
        if (event.key === "Enter") {
          this.activateFocus();
          return true;
        }
        if (event.inText) return;
        const move = ARROW_MOVES[event.key];
        if (!move) return;
        this.moveFocus(move);
        return true;
      }),
    );
  }

  /** The value the panel opened with — what `cancel` restores. */
  get initialValue(): string {
    return this.#initial;
  }

  /** The live provisional value. */
  currentValue(): string {
    return this.#current.get();
  }

  /** True once this panel has reported a `commit` or a `cancel`; the popover
   *  host reads it so a dismissal after a commit is not also a cancel. */
  get settled(): boolean {
    return this.#settled;
  }

  onChange(handler: (change: ColorChange) => void): this {
    this.#onChange = handler;
    return this;
  }

  /** Move the roving grid cursor and preview what it lands on. Value-only: no
   *  widget crosses the boundary, the cursor is an index into the model. */
  moveFocus(direction: "left" | "right" | "up" | "down"): void {
    if (!this.#entries.length) return;
    const from = this.#focused.get();
    if (from < 0) {
      this.#select(0);
      return;
    }
    const group = this.#groups.find(
      (candidate) => from >= candidate.start && from < candidate.start + candidate.count,
    );
    if (!group) return;
    if (direction === "left" || direction === "right") {
      this.#select(from + (direction === "left" ? -1 : 1));
      return;
    }
    const offset = from - group.start;
    const column = offset % group.columns;
    const row = Math.floor(offset / group.columns);
    const rows = Math.ceil(group.count / group.columns);
    const target = direction === "up" ? row - 1 : row + 1;
    if (target >= 0 && target < rows) {
      this.#select(group.start + Math.min(target * group.columns + column, group.count - 1));
      return;
    }
    const other = this.#groups[this.#groups.indexOf(group) + (direction === "up" ? -1 : 1)];
    if (!other) return;
    const base =
      direction === "up" ? (Math.ceil(other.count / other.columns) - 1) * other.columns : 0;
    this.#select(
      other.start + Math.min(base + Math.min(column, other.columns - 1), other.count - 1),
    );
  }

  /** Commit whatever the cursor — or the hex field — currently holds. */
  activateFocus(): void {
    this.#apply(normalizeColorHex(this.#hex.getValue()) ?? this.#current.get(), "commit");
  }

  /** Abandon the gesture: report the opening value once, and only once. */
  cancel(): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#current.set(this.#initial);
    // The field outlives a docked panel. Leave the abandoned hex in it and
    // the next Enter commits that colour back.
    this.#hex.value(this.#initial);
    this.#onChange?.({ value: this.#initial, phase: "cancel" });
  }

  #caption(text: string): SectionHeader {
    return new SectionHeader(text).size(10).letterSpacing(0.04).opacity(0.65);
  }

  #select(index: number): void {
    if (index < 0 || index >= this.#entries.length) return;
    this.#focused.set(index);
    this.#apply(this.#entries[index].value, "preview");
  }

  #apply(value: string, phase: "preview" | "commit", opts: { echoToField?: boolean } = {}): void {
    // A docked panel stays mounted, so a commit must not freeze the body.
    // The next gesture starts a new transaction whose cancel target is the
    // colour that last committed. A popover passes `transaction: "once"`.
    if (this.#transaction === "repeat" && this.#settled) {
      this.#settled = false;
      this.#initial = this.#current.get();
    }
    this.#current.set(value);
    // Echo into the field for every source BUT the field itself — rewriting
    // the text mid-keystroke would fight the caret.
    if (opts.echoToField !== false && this.#hex.getValue() !== value) this.#hex.value(value);
    if (phase === "commit") {
      if (this.#settled) return;
      this.#settled = true;
      rememberColor(value);
    }
    this.#onChange?.({ value, phase });
  }

  #grid(entries: readonly SwatchEntry[], columns: number): Box {
    const start = this.#entries.length;
    this.#groups.push({ start, count: entries.length, columns });
    const grid = new Box()
      .gridTracks(Array.from({ length: columns }, () => fr(1)))
      .gap(2)
      .w(px(GRID_WIDTH));
    entries.forEach((entry, offset) => {
      this.#entries.push(entry);
      grid.child(this.#swatch(entry, start + offset));
    });
    return grid;
  }

  #swatch(entry: SwatchEntry, index: number): Widget {
    const check = new Icon("check")
      .size(11)
      .color(foregroundColor())
      .semantics({ focusable: false });
    const button = new Button("ghost-button")
      .h(SWATCH_HEIGHT)
      .minW(0)
      .padX(0)
      .padY(0)
      .rounded(0)
      .inlineFlex()
      .items("center")
      .justify("center")
      .boxBorder()
      .bg(entry.paint ?? hexColor(entry.value))
      .cursor("pointer")
      .tooltip(entry.label)
      .semantics({ label: entry.label })
      // Border only — the swatch's background IS the colour it offers, so the
      // usual button hover wash would misreport what you are about to pick.
      .hover((style) => style.border(accentColor(0.85), 2))
      .onClick(() => {
        this.#focused.set(index);
        this.#apply(entry.value, "commit");
      });
    button.own(
      effect(() => {
        const focused = this.#focused.get() === index;
        // A firm resting border, not a hint: the theme row holds several dark
        // tokens that would otherwise dissolve into the panel in dark mode.
        button.border(focused ? accentColor(0.95) : foregroundColor(0.45), focused ? 2 : 1);
        check.hidden(this.#current.get() !== entry.value);
      }),
    );
    return button.child(check);
  }
}
