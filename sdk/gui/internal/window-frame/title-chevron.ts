import { Icon } from "../widgets/icon.ts";

/** What decides whether a title shows its disclosure chevron. */
export interface TitleChevronInput {
  /** The pointer is over the title. */
  readonly hovered: boolean;
  /** The pointing device cannot hover (touch), so nothing else would show it. */
  readonly touch: boolean;
  /** The title's Command Palette is open. */
  readonly paletteOpen: boolean;
}

/** The chevron shows on hover, while the palette is open, and always on touch. */
export function titleChevronShown(input: TitleChevronInput): boolean {
  return input.hovered || input.touch || input.paletteOpen;
}

/** The disclosure glyph after a title that opens the Command Palette: the
 *  `px-chevron-down` icon, tinted in the title's colour (never a text
 *  character — both renderers draw it as the icon it is). */
export class WindowTitleChevron extends Icon {
  /** The room it takes while shown: its width and the gap before it. */
  readonly slotWidth: number;

  constructor(gap = 4) {
    super("chevron-down");
    this.slotWidth = 12 + gap;
    this.w(12).h(12).flexNone().shown(false);
  }

  /** Shows the chevron or takes it out of the title: a title has its slot
   *  only while the chevron is shown, document or not. */
  shown(on: boolean): this {
    return this.hidden(!on);
  }
}
