// Retained ColorPickerPanel widget (Wrench roadmap I9).
//
// The toolkit's answer to `<input type="color">` — the last browser-native
// control the desktop still borrowed. The native input opened an OS colour
// panel painted in the host's visual language, not Yore's, and reported only
// a raw `input` stream: no provisional value, no cancel, and no way to offer
// the theme's own colours.
//
// The contract here is closed and value-only:
//
//   * A colour is a `Color` (sdk/std/color.ts): a theme token, a fixed hex, or
//     an adaptive light/dark pair. A Theme swatch reports the TOKEN — never the
//     hex it paints today — so the choice follows the user's accent setting
//     and light/dark mode for as long as it is stored. A custom colour is a
//     hex; ticking "Different in dark mode" splits it into a pair whose halves
//     are edited one at a time (the hex field and the palette edit the active
//     half). Only a format that cannot carry a token resolves one to a hex,
//     with `resolveColorHex`.
//
//   * A choice reports as `{ value, phase }`: `preview` (provisional — paint
//     it, do not record it), `commit` (this is the value; close the step) or
//     `cancel` (the gesture is over and the value is the one the picker opened
//     with). That is the shape `PropertyGrid` already emits, which is why
//     Burst's live-preview-then-one-undo-step gesture survives.
//
//   * In a popover, swatches and opacity preview together; Done commits the
//     combined colour. A docked panel can still commit a swatch directly.
//
// Two widgets ship, deliberately split: this module is the BODY (grid + theme
// row + recents + hex field + split); `./color-picker.ts` is the swatch button
// that opens it in an anchored popover. `colorDialog` (sdk/system/dialog.ts)
// hosts the body in a dialog with no trigger at all — the reason the two are
// separable.

import { Style } from "../style.ts";
import { computed, effect, signal } from "../../../std/signal.ts";
import { Color, normalizeHex, type ColorMode, type ColorToken } from "../../../std/color.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { widgetStateIn, type WidgetStateStore } from "../host-services.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Checkbox } from "./checkbox.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { Slider } from "./slider.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor, fr, inputColor, px, windowColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt } from "../../../std/array.ts";
import { HandlerSlot } from "../listeners.ts";

/** Provisional, final, or abandoned — see the header. */
export type ColorPickerPhase = "preview" | "commit" | "cancel";

/** One immutable colour report. */
export interface ColorChange {
  /** The colour. */
  readonly value: Color;
  /** `preview` while choosing, `commit` when chosen, `cancel` (with the opening colour) when dismissed. */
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
  readonly token: ColorToken;
  readonly label: string;
  /** How the swatch is painted: the token itself, so it follows the theme. */
  readonly color: Color;
}

const THEME_LABELS: Readonly<Record<ColorToken, string>> = {
  accent: "Accent",
  foreground: "Foreground",
  background: "Background",
  window: "Window",
  button: "Button",
  input: "Input",
  success: "Success",
  warning: "Warning",
  danger: "Danger",
  share: "Share",
};

/** Every palette token a document colour could sensibly mean. */
export const COLOR_PICKER_THEME_TOKENS: readonly ColorPickerThemeEntry[] = (
  Color.tokens as readonly ColorToken[]
).map((token) => ({ token, label: THEME_LABELS[token], color: Color.theme(token) }));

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

const byte = (value: number) =>
  Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");

/**
 * The hex a colour paints right now, in the environment's current accent and
 * mode. For formats that cannot carry a token or a pair — an exported image,
 * an HTML file for another program. Never store the result in place of the
 * `Color`: it is frozen, and stops following the theme. A hex has no alpha,
 * so the colour's opacity is dropped.
 */
export function resolveColorHex(color: Color, environment: UiEnvironment): string {
  const { palette, colorScheme } = environment.services.preferences.read();
  const hex = color.hexIn(colorScheme);
  if (hex) return hex;
  const [red, green, blue] = palette[color.token as ColorToken].rgb;
  return `#${byte(red)}${byte(green)}${byte(blue)}`;
}

/** The most recently committed custom colours, newest first, as the colour
 *  pickers of this UI environment keep them. Theme colours are never
 *  recents — the Theme row already offers every one. */
export function recentColors(environment: UiEnvironment): readonly Color[] {
  return readRecents(widgetStateIn(environment.hostServices, "recentColors"));
}

function readRecents(store: WidgetStateStore | null): readonly Color[] {
  const raw = store?.read(RECENTS_KEY);
  if (!raw) return [];
  const out: Color[] = [];
  for (const part of raw.split(",")) {
    const value = Color.parse(part);
    if (value && !value.isTheme && !out.some((item) => item.equals(value))) out.push(value);
    if (out.length === RECENTS_LIMIT) break;
  }
  return out;
}

function rememberColor(store: WidgetStateStore | null, value: Color): void {
  if (value.isTheme || !store) return;
  const next = [value, ...readRecents(store).filter((item) => !item.equals(value))].slice(
    0,
    RECENTS_LIMIT,
  );
  store.write(RECENTS_KEY, next.join(","));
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
  readonly color: Color;
  readonly label: string;
  /** Palette and theme swatches keep the opacity selected separately. */
  readonly preserveOpacity?: boolean;
}

export interface ColorPickerPanelOptions {
  /** Only fixed RGB values; theme swatches resolve now, and adaptive controls are hidden. */
  readonly fixed?: boolean;
  /** The colour the panel opens with — what `cancel` restores. Default black. */
  readonly value?: Color;
  /** Where the panel reads the current mode, to seed a split colour's halves.
   *  Default: the environment it is mounted in. */
  readonly environment?: UiEnvironment;
  /**
   * `once` is the popover transaction: the first commit or cancel settles the
   * panel and later reports are ignored so dismissal cannot double-fire.
   * `repeat` (the docked default) starts a fresh transaction after each
   * commit, so the next swatch or Enter still reaches `onChange`.
   */
  readonly transaction?: "once" | "repeat";
}

const ARROW_MOVES: Record<string, "left" | "right" | "up" | "down" | undefined> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const HALF_WIDTH = 18;

/**
 * The picker body: palette grid, theme row, recents, a hex field and the
 * "Different in dark mode" split.
 *
 * Mounted inside a popover by `ColorPicker`, or directly by a dialog that
 * wants the picker always-on (`colorDialog`). It owns the provisional value
 * and reports every change; it never mutates anything.
 *
 * @wren-control icon=paint-eyedropper size=240x220 min=160x160 event=Change toolbox=hidden
 * @wren-category Values
 */
export class ColorPickerPanel extends Widget {
  #initial: Color;
  readonly #current;
  /** Whether the custom colour is split into light and dark halves. Kept
   *  apart from the value: a freshly split colour has equal halves until one
   *  is edited, and is still being edited as a pair. */
  readonly #split;
  /** The half the hex field and the palette edit while split. */
  readonly #half;
  readonly #focused = signal(-1);
  readonly #entries: SwatchEntry[] = [];
  readonly #groups: SwatchGroup[] = [];
  readonly #hex: Input;
  #environment: UiEnvironment | null;
  readonly #transaction: "once" | "repeat";
  readonly #fixed: boolean;
  readonly #onChange = new HandlerSlot<(change: ColorChange) => void>();
  #settled = false;
  /** Descendants currently focused. A docked panel only takes keys while one is. */
  #focusedInside = 0;

  /** A panel open on `options.value`. */
  constructor(options: ColorPickerPanelOptions = {}) {
    super("box");
    this.#environment = options.environment ?? null;
    this.#fixed = options.fixed ?? false;
    const value = options.value ?? Color.hex("#000000");
    this.#initial =
      this.#fixed && options.environment
        ? Color.hex(resolveColorHex(value, options.environment))
        : value;
    this.#current = signal(this.#initial);
    this.#split = signal(this.#initial.isAdaptive);
    this.#half = signal<ColorMode>(this.#mode());
    this.#transaction = options.transaction ?? "repeat";

    this.flexCol()
      .gap(5)
      .padX(6)
      .padY(6)
      .border(accentColor(0.55))
      .paintBackground(windowColor())
      .shadow(accentColor(0.2), 2, 2, 0)
      .semantics({ role: "group", label: "Color picker" });

    this.child(
      this.#grid(
        COLOR_PICKER_PALETTE.map((hex) => ({
          color: Color.hex(hex),
          label: hex,
          preserveOpacity: true,
        })),
        PALETTE_COLUMNS,
      ),
    );

    this.child(
      this.#caption("Theme").bindText(
        computed(() => {
          const color = this.#current.get();
          return color.isTheme ? `Theme · ${THEME_LABELS[color.token as ColorToken]}` : "Theme";
        }),
      ),
    );
    this.child(
      this.#grid(
        COLOR_PICKER_THEME_TOKENS.map((entry) => ({
          color: Color.theme(entry.token),
          label: entry.label,
          preserveOpacity: true,
        })),
        THEME_COLUMNS,
      ),
    );

    // Recents are kept where the panel is: the environment it was given,
    // else the one it is shown in.
    const recentRow = new Box().flexCol().gap(5).hidden();
    this.child(recentRow);
    const fillRecents = (store: WidgetStateStore | null) => {
      const recents = readRecents(store);
      if (!recents.length) return;
      recentRow.children([
        this.#caption("Recent"),
        this.#grid(
          recents.map((color) => ({ color, label: color.toString() })),
          PALETTE_COLUMNS,
        ),
      ]);
      recentRow.hidden(false);
    };
    if (options.environment)
      fillRecents(widgetStateIn(options.environment.hostServices, "ColorPickerPanel"));
    else
      this.whenHostServices((services) => {
        fillRecents(widgetStateIn(services, "ColorPickerPanel"));
      });

    if (!this.#fixed) {
      const opacity = widgetKernel(
        new Slider(Math.round(this.#initial.opacity * 100), 0, 100, 1)
          .w(px(GRID_WIDTH))
          .h(18)
          .bindValue(computed(() => Math.round(this.#current.get().opacity * 100)))
          .onInput((percent) => {
            this.setOpacity(percent);
          }),
      ).semantics({ label: "Opacity" });
      this.child(
        new Box()
          .flexRow()
          .justify("between")
          .w(px(GRID_WIDTH))
          .child(this.#caption("Opacity"))
          .child(
            new Text()
              .size(11)
              .bindText(
                computed(() => `${String(Math.round(this.#current.get().opacity * 100))}%`),
              ),
          ),
      );
      this.child(opacity);
    }

    this.#hex = widgetKernel(
      new Input({ bare: true })
        .mono()
        .size(13)
        .grow()
        .minW(0)
        .h(20)
        .padX(4)
        .padY(0)
        .boxBorder()
        .background(inputColor())
        .border(foregroundColor(0.3))
        .foreground(foregroundColor(0.9))
        .value(this.#fieldText(this.#initial))
        .placeholder("accent or #rrggbb"),
    ).semantics({ label: "Color value" });
    this.#hex.onInput((raw) => {
      const typed = this.#typed(raw);
      if (typed) this.#apply(typed, "preview", { echoToField: false });
    });
    this.child(new Box().flexRow().items("center").gap(4).child(this.#preview()).child(this.#hex));

    if (!this.#fixed) {
      const split = widgetKernel(
        new Checkbox("Different in dark mode").size(12).bindChecked(this.#split),
      ).semantics({ label: "Different in dark mode" });
      split.onChange((checked) => {
        this.setSplit(checked);
      });
      const done = new Button("Done")
        .size(12)
        .padY(1)
        .minW(48)
        .bindVisible(computed(() => this.#transaction === "once" || this.#split.get()))
        .onClick(() => {
          this.activateFocus();
        });
      this.child(
        new Box().flexRow().items("center").justify("between").gap(4).child(split).child(done),
      );
    }

    this.onFocusEvent((event) => {
      this.#focusedInside = Math.max(0, this.#focusedInside + (event.focused ? 1 : -1));
    });
    // Roving keys belong to this body only once it is on screen. A popover
    // (`once`) owns them for the open gesture. A docked panel (`repeat`)
    // owns them only while focus is inside it — otherwise Escape, Enter, and
    // arrows never reach the rest of the environment. The handler is a no-op
    // until mount, so the popover's import wait does not intercept keys.
    const keys = (environment: UiEnvironment): void => {
      this.own(
        environment.services.keyboard.push("color-picker-panel", (event) => {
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
    };
    if (this.#environment) keys(this.#environment);
    else
      // Built without one (the designer, a Wren form): the mounted window's.
      this.afterMount(() => {
        const environment = this.requireEnvironment();
        this.#environment = environment;
        keys(environment);
        this.#half.set(this.#mode());
        this.#hex.value(this.#fieldText(this.#current.get()));
      });
  }

  /** The value the panel opened with — what `cancel` restores. */
  get initialValue(): Color {
    return this.#initial;
  }

  /** The live provisional value. */
  currentValue(): Color {
    return this.#current.get();
  }

  /** Whether the colour is split into light and dark halves. */
  isSplit(): boolean {
    return this.#split.get();
  }

  /** The half the hex field and the palette edit while split. */
  activeHalf(): ColorMode {
    return this.#half.get();
  }

  /** Set a colour's opacity from the graphical 0–100% control. */
  setOpacity(percent: number): void {
    if (this.#fixed) return;
    const opacity = Math.max(0, Math.min(100, Math.round(percent))) / 100;
    this.#apply(this.#current.get().withOpacity(opacity), "preview");
  }

  /** True once this panel has reported a `commit` or a `cancel`; the popover
   *  host reads it so a dismissal after a commit is not also a cancel. */
  get settled(): boolean {
    return this.#settled;
  }

  /**
   * A colour was previewed, committed or cancelled.
   *
   * @wren-design
   */
  onChange(handler: (change: ColorChange) => void): this {
    this.#onChange.set(handler);
    return this;
  }

  /** Split the colour into light and dark halves (both starting at the hex it
   *  paints now), or join it back into the active half's hex. Previews. */
  setSplit(on: boolean): void {
    if (this.#fixed || on === this.#split.get()) return;
    const current = this.#current.get();
    if (on) {
      this.#split.set(true);
      this.#half.set(this.#mode());
      const light = this.#hexIn(current, "light");
      const dark = this.#hexIn(current, "dark");
      this.#apply(Color.adaptive(light, dark).withOpacity(current.opacity), "preview");
      return;
    }
    const hex = this.#hexIn(current, this.#half.get());
    this.#split.set(false);
    this.#apply(Color.hex(hex).withOpacity(current.opacity), "preview");
  }

  /** Choose which half the hex field and the palette edit while split. */
  editHalf(half: ColorMode): void {
    if (!this.#split.get()) return;
    this.#half.set(half);
    this.#hex.value(this.#fieldText(this.#current.get()));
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
    const other = itemAt(this.#groups, this.#groups.indexOf(group) + (direction === "up" ? -1 : 1));
    if (!other) return;
    const base =
      direction === "up" ? (Math.ceil(other.count / other.columns) - 1) * other.columns : 0;
    this.#select(
      other.start + Math.min(base + Math.min(column, other.columns - 1), other.count - 1),
    );
  }

  /** Commit whatever the cursor — or the hex field — currently holds. */
  activateFocus(): void {
    this.#apply(this.#typed(this.#hex.getValue()) ?? this.#current.get(), "commit");
  }

  /** Abandon the gesture: report the opening value once, and only once. */
  cancel(): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#current.set(this.#initial);
    this.#split.set(this.#initial.isAdaptive);
    // The field outlives a docked panel. Leave the abandoned text in it and
    // the next Enter commits that colour back.
    this.#hex.value(this.#fieldText(this.#initial));
    this.#onChange.get()?.({ value: this.#initial, phase: "cancel" });
  }

  /** The desktop's current mode. */
  #mode(): ColorMode {
    return this.#environment?.services.preferences.read().colorScheme ?? "light";
  }

  /** The hex a colour paints in one mode. A theme colour has no fixed hex in
   *  the other mode, so both halves of a split theme colour start from what it
   *  paints now. */
  #hexIn(color: Color, mode: ColorMode): string {
    if (this.#environment) return color.hexIn(mode) ?? resolveColorHex(color, this.#environment);
    return color.hexIn(mode) ?? "";
  }

  /** What the hex field shows for a value: the active half while split, the
   *  token's name for a theme colour, the hex otherwise. */
  #fieldText(color: Color): string {
    if (this.#split.get()) return this.#hexIn(color, this.#half.get());
    return color.toString();
  }

  /** The colour the field's text names, or null while it is not one yet.
   *  While split it edits the active half; otherwise it takes anything
   *  `Color.parse` reads (a theme name, a hex, a `light/dark` pair). */
  #typed(raw: string): Color | null {
    if (this.#fixed) {
      const hex = normalizeHex(raw);
      return hex ? Color.hex(hex) : null;
    }
    if (this.#split.get()) {
      const hex = normalizeHex(raw);
      return hex ? this.#withHalf(this.#current.get(), hex) : null;
    }
    return Color.parse(raw);
  }

  #withHalf(color: Color, hex: string): Color {
    const pair =
      this.#half.get() === "dark"
        ? Color.adaptive(this.#hexIn(color, "light"), hex)
        : Color.adaptive(hex, this.#hexIn(color, "dark"));
    return pair.withOpacity(color.opacity);
  }

  #caption(text: string): Text {
    return new Text(text).style("section").size(10).letterSpacing(0.04).opacity(0.65);
  }

  #select(index: number): void {
    if (index < 0 || index >= this.#entries.length) return;
    this.#focused.set(index);
    const entry = this.#entries[index];
    if (!entry) return;
    this.#pick(entry, "preview");
  }

  /** A swatch chosen. A fixed hex edits the active half while split, which
   *  only previews — the pair commits with Enter or Done. Anything else (a
   *  theme colour, a stored pair) replaces the whole colour. */
  #pick(entry: SwatchEntry, phase: "preview" | "commit"): void {
    const color = entry.preserveOpacity
      ? entry.color.withOpacity(this.#current.get().opacity)
      : entry.color;
    if (this.#split.get() && !color.isTheme && !color.isAdaptive) {
      this.#apply(this.#withHalf(this.#current.get(), color.light), "preview");
      return;
    }
    this.#split.set(!this.#fixed && color.isAdaptive);
    this.#apply(color, phase);
  }

  #apply(value: Color, phase: "preview" | "commit", opts: { echoToField?: boolean } = {}): void {
    if (this.#fixed && this.#environment)
      value = Color.hex(resolveColorHex(value, this.#environment));
    // A docked panel stays mounted, so a commit must not freeze the body.
    // The next gesture starts a new transaction whose cancel target is the
    // colour that last committed. A popover passes `transaction: "once"`.
    if (this.#transaction === "repeat" && this.#settled) {
      this.#settled = false;
      this.#initial = this.#current.get();
    }
    if (value.isAdaptive) this.#split.set(true);
    this.#current.set(value);
    // Echo into the field for every source BUT the field itself — rewriting
    // the text mid-keystroke would fight the caret.
    const text = this.#fieldText(value);
    if (opts.echoToField !== false && this.#hex.getValue() !== text) this.#hex.value(text);
    if (phase === "commit") {
      if (this.#settled) return;
      this.#settled = true;
      rememberColor(this.#store(), value);
    }
    this.#onChange.get()?.({ value, phase });
  }

  /** The swatch beside the hex field: the whole colour, or — split — its light
   *  and dark halves side by side, each a button that makes it the half the
   *  field edits. */
  #preview(): Box {
    const whole = new Box()
      .w(22)
      .h(20)
      .boxBorder()
      .border(foregroundColor(0.35))
      .bindVisible(computed(() => !this.#split.get()));
    whole.own(effect(() => whole.background(this.#current.get())));
    const halves = new Box()
      .flexRow()
      .gap(2)
      .bindVisible(this.#split)
      .child(this.#halfButton("light", "Light"))
      .child(this.#halfButton("dark", "Dark"));
    return new Box().flexRow().flexNone().child(whole).child(halves);
  }

  #halfButton(half: ColorMode, label: string): Button {
    const button = widgetKernel(
      new Button()
        .look("ghost")
        .w(HALF_WIDTH)
        .h(20)
        .minW(0)
        .padX(0)
        .padY(0)
        .rounded(0)
        .boxBorder()
        .cursor("pointer")
        .tooltip(`${label} mode`),
    )
      .semantics({ label: `${label} mode color` })
      .hover(new Style().border(accentColor(0.85), 2))
      .onClick(() => {
        this.editHalf(half);
      });
    button.own(
      effect(() => {
        const color = this.#current.get();
        if (this.#split.get()) button.background(Color.hex(this.#hexIn(color, half)));
        const active = this.#half.get() === half;
        button.border(active ? accentColor(0.95) : foregroundColor(0.35), active ? 2 : 1);
        widgetKernel(button).semantics({ pressed: active });
      }),
    );
    return button;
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

  /** Where recents are kept: where the panel is shown, else the environment
   *  it was built for. */
  #store(): WidgetStateStore | null {
    const services = this.hostServices ?? this.#environment?.hostServices ?? null;
    return widgetStateIn(services, "ColorPickerPanel");
  }

  /** Whether a swatch is the one the value (or, split, the active half) holds. */
  #holds(entry: SwatchEntry): boolean {
    const current = this.#current.get();
    const { color } = entry;
    if (this.#split.get() && !color.isTheme && !color.isAdaptive)
      return current.hexIn(this.#half.get()) === color.light;
    return current.equals(entry.preserveOpacity ? color.withOpacity(current.opacity) : color);
  }

  #swatch(entry: SwatchEntry, index: number): Widget {
    const check = widgetKernel(new Icon("check").size(11).foreground(foregroundColor())).semantics({
      focusable: false,
    });
    const button = widgetKernel(
      new Button()
        .look("ghost")
        .h(SWATCH_HEIGHT)
        .minW(0)
        .padX(0)
        .padY(0)
        .rounded(0)
        .inlineFlex()
        .items("center")
        .justify("center")
        .boxBorder()
        // The swatch is painted from the value itself: a theme swatch follows
        // the theme, an adaptive recent follows the mode.
        .background(entry.color)
        .cursor("pointer")
        .tooltip(entry.label),
    )
      .semantics({ label: entry.label })
      // Border only — the swatch's background IS the colour it offers, so the
      // usual button hover wash would misreport what you are about to pick.
      .hover(new Style().border(accentColor(0.85), 2))
      .onClick(() => {
        this.#focused.set(index);
        this.#pick(entry, this.#transaction === "once" && !this.#fixed ? "preview" : "commit");
      });
    button.own(
      effect(() => {
        const focused = this.#focused.get() === index;
        // A firm resting border, not a hint: the theme row holds several dark
        // tokens that would otherwise dissolve into the panel in dark mode.
        button.border(focused ? accentColor(0.95) : foregroundColor(0.45), focused ? 2 : 1);
        check.hidden(!this.#holds(entry));
      }),
    );
    return button.child(check);
  }
}
