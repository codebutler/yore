// The face of a Frame's group box: a fieldset drawn behind the frame's
// children, carrying the border and the legend. Toolkit plumbing, not a
// widget a program places.

import { Widget } from "./widget.ts";

export class FrameFace extends Widget {
  constructor() {
    super("fieldset");
  }
}
