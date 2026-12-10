// Retained ColorPicker trigger widget (Wrench roadmap I9).
//
// The swatch BUTTON half of the picker: it owns the current colour, opens
// `ColorPickerPanel` in an anchored popover, and brokers the panel's keyboard
// while it is up. The contract, the value format and the reasoning behind
// preview/commit/cancel all live in `./color-picker-panel.ts` — read that
// header first; this file is only the affordance around it.

import type { Bounds } from "../floating-layer.ts";
import { Style } from "../style.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Color } from "../../../std/color.ts";
import { COLOR_PICKER_TRIGGER, ColorPickerPanel, type ColorChange } from "./color-picker-panel.ts";
import { Button } from "./button.ts";
import { accentColor, foregroundColor } from "./widget.ts";
import { HandlerSlot } from "../listeners.ts";

const TRIGGER_WIDTH = COLOR_PICKER_TRIGGER.width;
const TRIGGER_HEIGHT = COLOR_PICKER_TRIGGER.height;

/**
 * The trigger: a swatch button that opens a `ColorPickerPanel` beneath itself.
 *
 * A drop-in for the browser's native colour field it replaced — give it the
 * same `w`/`h` that field had and it occupies the same box. Every report
 * arrives through `onChange`; callers that only want the final value filter on
 * `phase === "commit"`.
 *
 * @example
 * ```wren
 * import "gui/values" for ColorPicker
 * import "std/color" for Color
 * var ink = ColorPicker.new(Color.accent)
 * ink.onChange {|e|
 *   if (e.phase == "commit") System.print(e.value)
 * }
 * ```
 *
 * @wren-control icon=colors-swatch size=30x22 min=16x16 omit=text,font,foreground,defaultButton,cancelButton event=Change
 * @wren-category Values
 */
export class ColorPicker extends Button {
  readonly #value = signal(Color.hex("#000000"));
  readonly #onChange = new HandlerSlot<(change: ColorChange) => void>();
  readonly #onOpen = new HandlerSlot<() => void>();
  #panel: ColorPickerPanel | null = null;
  #close: (() => void) | null = null;
  #generation = 0;
  /** Set while teardown is in progress so a cancel report cannot re-enter it,
   *  and so the popover's dismiss does not cancel a panel already disposed. */
  #closing = false;

  /** A swatch showing `value` (black by default). */
  constructor(value: Color = Color.hex("#000000")) {
    super();
    this.look("ghost");
    this.#value.set(value);
    this.w(TRIGGER_WIDTH)
      .h(TRIGGER_HEIGHT)
      .minW(0)
      .padX(0)
      .padY(0)
      .rounded(0)
      .boxBorder()
      .border(foregroundColor(0.3))
      .cursor("pointer")
      .tooltip("Color")
      .semantics({ role: "button", expanded: false, label: "Color" })
      .paintState("hover", new Style().border(accentColor(0.75)))
      .paintState("focus", new Style().focusRing());
    // Painted from the value itself, so a theme colour follows the accent and
    // mode, and an adaptive one shows the half for the current mode.
    this.own(effect(() => this.paintBackground(this.#value.get())));
    this.onClick((sample) => {
      void this.toggle(sample.bounds);
    });
    this.own(() => {
      // Bump even when the popover is still loading: `#panel` is null until
      // the import resolves, and a dispose in that window must still drop it.
      this.#generation += 1;
      this.#finish(false);
    });
  }

  /** Set the colour the swatch shows. Reports nothing. */
  value(color: Color): this {
    this.#value.set(color);
    return this;
  }

  /** Follows a signal with the colour the swatch shows (`value`). */
  bindValue(source: ReadSignal<Color>): this {
    return this.own(effect(() => this.value(source.get())));
  }

  /** The colour the swatch shows. */
  getValue(): Color {
    return this.#value.get();
  }

  /**
   * A colour was previewed, committed or cancelled in the open panel.
   *
   * @wren-design
   */
  onChange(handler: (change: ColorChange) => void): this {
    this.#onChange.set(handler);
    return this;
  }

  /** Fires as the popover opens, before any colour is reported. A caller that
   *  must capture host state the popover is about to disturb — Page saves its
   *  editor selection, which focus moving into the panel would otherwise
   *  collapse — hangs it here. */
  onOpen(handler: () => void): this {
    this.#onOpen.set(handler);
    return this;
  }

  /** Whether its panel is open. */
  isOpen(): boolean {
    return this.#panel !== null;
  }

  /** Closes its panel (as a cancel, when one is open). */
  close(): void {
    this.#finish(true);
  }

  /** Opens its panel, or closes it when open (under `anchor`, or the swatch). */
  async toggle(anchor?: Bounds): Promise<void> {
    if (this.#panel) {
      this.close();
      return;
    }
    await this.open(anchor);
  }

  /** Opens its panel under `anchor` (the swatch by default). */
  async open(anchor?: Bounds): Promise<void> {
    if (this.#panel || this.state.control.enabled === false) return;
    const generation = ++this.#generation;
    const environment = this.requireEnvironment();
    const panel = new ColorPickerPanel({
      value: this.#value.get(),
      environment,
      transaction: "once",
    }).onChange((change) => {
      if (change.phase !== "preview") this.value(change.value);
      this.#onChange.get()?.(change);
      if (change.phase !== "preview") this.close();
    });
    const { openPopover } = await import("./popover.ts");
    if (generation !== this.#generation) {
      panel.dispose();
      return;
    }
    this.#panel = panel;
    this.semantics({ expanded: true });
    this.#onOpen.get()?.();
    const handle = openPopover(
      {
        anchor: anchor ?? this.measure(),
        content: panel,
        trigger: this,
        placement: "bottom-start",
        // The `menu` band, not the popover default: a colour swatch lives in
        // dialogs (Slide's Shape editor) and docked panels alike, and the
        // picker must paint over both — the same reasoning that puts
        // `openMenu` above the dialog host.
        band: "menu",
      },
      environment,
    ).onDismiss(() => {
      // Escape and an outside press both land here. `#finish` cancels
      // before it closes the popover, and that close re-enters here —
      // the panel is already settled, so dismissing must not cancel a
      // second time, and must not dispose the panel before the report.
      if (this.#closing) return;
      if (!panel.settled) panel.cancel();
      if (generation === this.#generation) this.#release(true);
    });
    if (generation !== this.#generation) {
      handle.close();
      return;
    }
    this.#close = () => {
      handle.close();
    };
  }

  /** Settle an open gesture, then drop the popover. Cancel has to run while
   *  the panel is still alive: disposing it first makes `cancel` write the
   *  opening colour into a disposed hex field, which throws before `onChange`,
   *  so a caller that painted previews never hears that the gesture died. */
  #finish(focus: boolean): void {
    if (this.#closing || (!this.#panel && !this.#close)) return;
    this.#closing = true;
    try {
      if (this.#panel && !this.#panel.settled) this.#panel.cancel();
      const close = this.#close;
      this.#release(focus);
      close?.();
    } finally {
      this.#closing = false;
    }
  }

  #release(focus: boolean): void {
    const panel = this.#panel;
    this.#close = null;
    this.#panel = null;
    this.semantics({ expanded: false });
    panel?.dispose();
    if (focus) this.focus();
  }
}
