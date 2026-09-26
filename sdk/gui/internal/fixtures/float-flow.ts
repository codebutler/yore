// A `flow` box on both renderers: the same retained tree mounts into a DOM
// host and a canvas host (scripts/e2e/fixtures/float-flow.html), so text
// wrapping around a float — and running the full width below it — can be
// compared side by side.

import { Box } from "../widgets/box.ts";
import { Paragraph } from "../widgets/paragraph.ts";
import { Color } from "../../../std/color.ts";
import { run } from "../../styled-text.ts";

const WORDS =
  "The quick brown fox jumps over the lazy dog while the five boxing wizards jump quickly and a wizard's job is to vex chumps quickly in fog.";

export function floatFlowFixture() {
  const root = new Box()
    .flow()
    .w(300)
    .p(10)
    .bg({ token: "window" })
    .color({ token: "foreground", opacity: 1 })
    .size(14)
    .lineHeight(1.4);
  // Two floats in one right column (a flag over a map).
  const side = new Box()
    .flexCol()
    .items("stretch")
    .gap(6)
    .mL(10)
    .mB(8)
    .floatSide("right")
    .child(new Box().w(90).h(60).bg({ token: "accent", opacity: 0.6 }))
    .child(new Box().w(90).h(50).bg({ token: "success", opacity: 0.6 }));
  const first = new Paragraph()
    .text([
      "Beside the float ",
      run("these words wrap").bold().color(Color.accent),
      " short, and then ",
      run("come back").underline(),
      ` to the full width once the float ends. ${WORDS}`,
    ])
    .mB(8);
  const rule = new Box().flexCol().h(0).borderTop({ token: "foreground", opacity: 0.4 }).mB(8);
  const second = new Paragraph().text(WORDS);
  // A later float that clears the first run and stacks under it.
  const seal = new Box()
    .w(60)
    .h(40)
    .mL(10)
    .mB(8)
    .bg({ token: "danger", opacity: 0.6 })
    .floatSide("right")
    .clearFloats("right");
  const third = new Paragraph().text(WORDS);
  root.children([side, first, rule, second, seal, third]);
  return { root, side, first, rule, second, seal, third };
}
