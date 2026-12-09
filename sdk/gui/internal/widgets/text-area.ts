// Retained TextArea widget infrastructure (#950).

import { TextControl } from "./text-control.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";

/**
 * A text field for several lines.
 *
 * @wren-control icon=wrench-textarea size=160x80 min=20x18 rows=textAlign:Alignment,value::multiline event=Input order=40
 * @wren-category Common
 * @wren-placed minH=0 resizable=none
 */
export class TextArea extends TextControl {
  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    return sample.key === "Enter" ? "native" : super._keyDefault(sample);
  }
  /** Makes an empty text area. */
  constructor() {
    super("text-area");
    this.wFull().boxBorder();
    // Deliberately left on the default `tabKey: "traverse"`. A multi-line
    // field in a form is still a form control: Tab must move to the next
    // control, not type a tab character, or every settings panel would trap
    // the keyboard. A caller that really is building a code surface uses
    // `CodeEditor`, which declares `tabKey: "input"`.
  }

  /** Draws ruled lines behind the text, like a note pad. */
  ruledNote(): this {
    return this.grow().paint({ recipe: "ruled-note" });
  }

  /** Sets how many lines tall the area is. */
  rows(value: number | null): this {
    return this.control({ rows: value === null ? undefined : Math.max(1, Math.floor(value)) });
  }

  /** How many lines tall the area is, or null where its height is not set in lines. */
  getRows(): number | null {
    return this.state.control.rows ?? null;
  }

  /**
   * Grows the area with its text, up to maxRows lines.
   *
   * @wren-type maxRows = Num
   */
  autoGrow(maxRows: number | null = 5): this {
    return this.control({
      autoGrowRows: maxRows === null ? undefined : Math.max(1, Math.floor(maxRows)),
    });
  }

  /** How many lines the area grows to with its text, or null where it does not grow. */
  getAutoGrow(): number | null {
    return this.state.control.autoGrowRows ?? null;
  }

  /** Sets which way the user can resize the area: "both", "horizontal", "vertical" or "none". */
  resizable(mode: "both" | "horizontal" | "vertical" | "none" | null): this {
    return this.resize(mode);
  }

  /** Which way the user can resize the area, or null where it never said. */
  getResizable(): "both" | "horizontal" | "vertical" | "none" | null {
    return this.getResize();
  }
}

/** Search glyph + bare input + reactive clear affordance. The widget owns no
 * filtering policy; callers bind their two-way value signal and optional
 * key/blur actions. */
