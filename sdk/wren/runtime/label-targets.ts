// A Label's access key moves the focus to the control after it in Tab order
// (VB6's rule): each Label widget on a form is pointed at that control with
// the toolkit's `labelFor`, so its `&x` is underlined and Alt+x focuses the
// control. The designer, a running form and a printed form all point them.
// Whether the control can take the focus when the key is pressed (visible,
// enabled) is the toolkit's call at that moment.

import { Label } from "../../gui/toolkit.ts";
import { type AnyControlInstance, type ControlRegistry } from "./controls/registry.ts";
import type { ControlSpec } from "./form-model.ts";

/** Point every Label among `controls` at the next control in Tab order that
 *  can take the focus (after it, wrapping round). */
export function pointLabels(
  types: ControlRegistry,
  controls: Iterable<{ readonly spec: ControlSpec; readonly instance: AnyControlInstance }>,
): void {
  const order = [...controls]
    .map((c, at) => ({ c, at }))
    .sort((a, b) => a.c.spec.tabIndex - b.c.spec.tabIndex || a.at - b.at)
    .map(({ c }) => c);
  const focusable = (c: (typeof order)[number]) =>
    types.type(c.spec.type).events.some((e) => e.name === "Focus");
  order.forEach((c, i) => {
    const widget = c.instance.widget;
    if (!(widget instanceof Label)) return;
    for (let k = 1; k < order.length; k++) {
      const next = order[(i + k) % order.length]!;
      if (!focusable(next)) continue;
      widget.labelFor(next.instance.focusTarget());
      return;
    }
  });
}
