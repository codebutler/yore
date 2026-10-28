import { Icon } from "../widgets/icon.ts";

/** What decides whether a title shows its disclosure chevron. */
export interface TitleChevronInput {
  /** The pointer is over the title. */
  readonly hovered: boolean;
  /** The pointing device cannot hover (touch), so nothing else would show it. */
  readonly touch: boolean;
}

/** The chevron shows while the pointer is over the title, and always on touch.
 *  Pressing the title opens the Command Palette
 *  whether or not it shows. */
export function titleChevronShown(input: TitleChevronInput): boolean {
  return input.hovered || input.touch;
}

/** The disclosure glyph after a title that opens the Command Palette: the
 *  `px-chevron-down` icon, tinted in the title's colour (never a text
 *  character — both renderers draw it as the icon it is). */
export class WindowTitleChevron extends Icon {
  constructor() {
    super("chevron-down");
    this.w(12).h(12).absolute().right(-14).noPointer().shown(false);
  }

  /** Shows the chevron or hides it without occupying title layout space. */
  shown(on: boolean): this {
    return this.visibility(on ? "visible" : "hidden");
  }
}
