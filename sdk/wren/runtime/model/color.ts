// The binding type of every Wrench colour: the generated `Color` value
// (sdk/std/color.ts), so a script assigns `Color.accent`, `Color.red` or
// `Color.adaptive(light, dark)` and reads a Color back. The host stores the
// colour as its text (`accent`, `#336699`, `#336699/#88aadd`); controls/
// appearance.ts converts between the two.

import { t } from "../../bindings/types.ts";
import { Color } from "../../generated/std/color/Color.ts";

/** A colour, required (a PictureBox's fillBox colour). */
export const COLOR = t.value(Color);

/** A colour prop's type: null is the control's own default, which follows
 *  the desktop's theme. */
export const OPTIONAL_COLOR = t.optional(t.value(Color));
