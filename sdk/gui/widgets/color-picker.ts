// Retained ColorPicker trigger widget (Wrench roadmap I9).
//
// The swatch BUTTON half of the picker: it owns the current colour, opens
// `ColorPickerPanel` in an anchored popover, and brokers the panel's keyboard
// while it is up. The contract, the value format and the reasoning behind
// preview/commit/cancel all live in `./color-picker-panel.ts` — read that
// header first; this file is only the affordance around it.

import { effect, signal, type ReadSignal } from "../reactive.ts";
import {
  COLOR_PICKER_TRIGGER,
  ColorPickerPanel,
  normalizeColorHex,
  type ColorChange,
} from "./color-picker-panel.ts";
import { Button } from "./button.ts";
import { accentColor, foregroundColor, hexColor } from "./widget.ts";

const TRIGGER_WIDTH = COLOR_PICKER_TRIGGER.width;
const TRIGGER_HEIGHT = COLOR_PICKER_TRIGGER.height;

/**
 * The trigger: a swatch button that opens a `ColorPickerPanel` beneath itself.
 *
 * A drop-in for the native swatch it replaces — give it the same `w`/`h` the
 * old `<input type="color">` had and it occupies the same box. Every report
 * arrives through `onChange`; callers that only want the final value filter on
 * `phase === "commit"`.
 */
export class ColorPicker extends Button {
  readonly #value = signal("#000000");
  #onChange: ((change: ColorChange) => void) | null = null;
  #onOpen: (() => void) | null = null;
  #panel: ColorPickerPanel | null = null;
  #close: (() => void) | null = null;
  #generation = 0;

  constructor(value = "#000000") {
    super("ghost-button");
    this.#value.set(normalizeColorHex(value) ?? "#000000");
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
      .hover((style) => style.border(accentColor(0.75)))
      .focusStyle((style) => style.outline(accentColor(0.6), 1, 1));
    this.own(effect(() => this.bg(hexColor(this.#value.get()))));
    this.onClick((sample) => {
      void this.toggle(sample.bounds);
    });
    this.own(() => {
      const close = this.#close;
      // Bump even when the popover is still loading: `#panel` is null until
      // the import resolves, and a dispose in that window must still drop it.
      this.#generation += 1;
      this.#release(false);
      close?.();
    });
  }

  /** Set the colour the swatch shows. Reports nothing. */
  value(hex: string): this {
    this.#value.set(normalizeColorHex(hex) ?? this.#value.get());
    return this;
  }

  bindValue(source: ReadSignal<string>): this {
    return this.own(effect(() => this.value(source.get())));
  }

  getValue(): string {
    return this.#value.get();
  }

  onChange(handler: (change: ColorChange) => void): this {
    this.#onChange = handler;
    return this;
  }

  /** Fires as the popover opens, before any colour is reported. A caller that
   *  must capture host state the popover is about to disturb — Page saves its
   *  editor selection, which focus moving into the panel would otherwise
   *  collapse — hangs it here. */
  onOpen(handler: () => void): this {
    this.#onOpen = handler;
    return this;
  }

  isOpen(): boolean {
    return this.#panel !== null;
  }

  close(): void {
    const close = this.#close;
    if (!this.#panel) return;
    this.#release(true);
    close?.();
  }

  async toggle(anchor?: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }): Promise<void> {
    if (this.#panel) {
      this.close();
      return;
    }
    await this.open(anchor);
  }

  async open(anchor?: { left: number; top: number; right: number; bottom: number }): Promise<void> {
    if (this.#panel || this.state.control.enabled === false) return;
    const generation = ++this.#generation;
    const environment = this.requireEnvironment();
    const panel = new ColorPickerPanel({
      value: this.#value.get(),
      environment,
      transaction: "once",
    }).onChange((change) => {
      if (change.phase !== "preview") this.value(change.value);
      this.#onChange?.(change);
      if (change.phase !== "preview") this.close();
    });
    const { openPopover } = await import("./popover.ts");
    if (generation !== this.#generation) {
      panel.dispose();
      return;
    }
    this.#panel = panel;
    this.semantics({ expanded: true });
    this.#onOpen?.();
    const handle = openPopover(
      {
        anchor: anchor ?? this.measure(),
        content: panel,
        anchorId: this.id,
        placement: "bottom-start",
        // The `menu` band, not the popover default: a colour swatch lives in
        // dialogs (Slide's Shape editor) and docked panels alike, and the
        // picker must paint over both — the same reasoning that puts
        // `openMenu` above the dialog host.
        band: "menu",
        onDismiss: () => {
          // Escape and an outside press both land here. A panel that already
          // reported a commit (or its own Escape) is settled; anything else
          // abandons the gesture, so a stray click never silently keeps a
          // previewed colour.
          panel.cancel();
          if (generation === this.#generation) this.#release(true);
        },
      },
      environment,
    );
    if (generation !== this.#generation) {
      handle.close();
      return;
    }
    this.#close = () => handle.close();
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
