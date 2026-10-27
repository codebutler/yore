import { Icon } from "../widgets/icon.ts";

/** What decides whether a title shows its disclosure chevron. */
export interface TitleChevronInput {
  /** The pointer is over the title. */
  readonly hovered: boolean;
  /** The window is the one the user is working in. */
  readonly active: boolean;
  /** The pointing device cannot hover (touch), so nothing else would show it. */
  readonly touch: boolean;
}

/** The chevron shows while the pointer is over the title, on the active
 *  window, and always on touch. Pressing the title opens the Command Palette
 *  whether or not it shows. */
export function titleChevronShown(input: TitleChevronInput): boolean {
  return input.hovered || input.active || input.touch;
}

/** The disclosure glyph after a title that opens the Command Palette: the
 *  `px-chevron-down` icon, tinted in the title's colour (never a text
 *  character — both renderers draw it as the icon it is). */
export class WindowTitleChevron extends Icon {
  constructor() {
    super("chevron-down");
    this.w(12).h(12).shown(false);
  }

  /** Shows the chevron or hides it; a hidden chevron keeps its space, so the
   *  title does not move as it comes and goes. */
  shown(on: boolean): this {
    return this.visibility(on ? "visible" : "hidden");
  }
}
