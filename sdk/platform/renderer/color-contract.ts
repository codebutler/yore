// Concrete color values shared by renderer protocols and native drawing.

/** A fixed colour: red, green and blue, with an opacity. */
export interface RgbColor {
  /** Red, green and blue, each from 0 to 255. */
  readonly rgb: readonly [number, number, number];
  /** How opaque, from 0 to 1. */
  readonly opacity: number;
}

/** A colour a widget paints: a theme token (accent, foreground…, with an opacity), a mix of two, a light/dark pair, or a fixed RGB. */
export type ThemeColor =
  | {
      /** The theme colour's name ("accent", "foreground", "window"…). */
      readonly token:
        | "accent"
        | "background"
        | "foreground"
        | "warning"
        | "success"
        | "danger"
        | "share";
      /** How opaque, from 0 to 1. */
      readonly opacity: number;
    }
  /** A theme surface: the window, a button, a field, a scroll bar's track
   *  (`scrollTrack`), the taskbar's Start button wash (`start`), or the
   *  parent's colour (`inherit`). Inside a
   *  paper window (a sticky note) `paper`, `ink` and `paperLine` are its
   *  sheet, its text and its ruled lines (`WindowFramePaperPalette`);
   *  elsewhere the paper and its lines are clear and the ink is the
   *  foreground. */
  | {
      readonly token:
        | "window"
        | "button"
        | "input"
        | "scrollTrack"
        | "start"
        | "paper"
        | "ink"
        | "paperLine"
        | "inherit";
    }
  | {
      /** The two colours a mix blends. */
      readonly mix: readonly [ThemeColor, ThemeColor];
      /** Fraction contributed by the first color, from 0 through 1. */
      readonly ratio: number;
    }
  | AdaptiveColor
  | RgbColor;

/** A colour that differs by appearance: `light` paints in light mode, `dark`
 *  in dark mode. The renderer picks the half when it paints, so a mode switch
 *  repaints it without the widget being told. Neither half is `inherit`. */
export interface AdaptiveColor {
  /** The colour in light mode. */
  readonly light: ThemeColor;
  /** The colour in dark mode. */
  readonly dark: ThemeColor;
}
