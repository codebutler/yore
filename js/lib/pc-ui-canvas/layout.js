// Layout pass — runs Yoga's calculateLayout on the user tree's root,
// then walks the widget tree applying computed positions (relative
// Yoga coords → absolute coords) into each node's x/y/w/h, where
// paint.js will read them.
//
// The actual layout algorithm lives in vendor/yoga-grid/. We just
// kick the calculation and copy results out — the renderer (renderer.js)
// has been keeping the Yoga tree in lockstep with the widget tree on
// every reactive change.

import { Yoga, applyComputedLayout } from "./yoga-bind.js";

export function layout(userTreeRoot, box) {
  if (!userTreeRoot?.yoga) return;
  const y = userTreeRoot.yoga;
  y.setWidth(box.w);
  y.setHeight(box.h);
  y.calculateLayout(box.w, box.h, Yoga.DIRECTION_LTR);
  applyComputedLayout(userTreeRoot, box.x, box.y);
}
