// Every recipe whose look is a typed value (widget-defaults.ts), at fixed
// places on one 480×300 board, for comparing the DOM and Skia renderings.
// The browser check and the Skia test mount the same fixture.

import { Box } from "../widgets/box.ts";
import { Glyph } from "../widgets/glyph.ts";
import { Input } from "../widgets/input.ts";
import { LcdDevice } from "../widgets/lcd-device.ts";
import { Select } from "../widgets/select.ts";
import { Text } from "../widgets/text.ts";
import { TextArea } from "../widgets/text-area.ts";
import { Throbber } from "../widgets/throbber.ts";
import { windowColor, type Widget } from "../widgets/widget.ts";

export const PAINT_RECIPES_SIZE = { width: 480, height: 300 } as const;

const at = <W extends Widget>(widget: W, left: number, top: number): W =>
  widget.absolute().left(left).top(top);

export function paintRecipesFixture(): Box {
  const felt = at(new Box("card-table-felt"), 10, 160).w(170).h(120);
  felt.child(at(new Box("card-pile"), 10, 10).w(60).h(84));
  felt.child(at(new Box("playing-card"), 90, 10).w(60).h(84).child(new Box("playing-card-back")));
  const listbox = at(new Box("listbox"), 10, 90).w(120);
  for (const row of ["One", "Two"]) listbox.child(new Text(row).padX(6));
  return new Box()
    .w(PAINT_RECIPES_SIZE.width)
    .h(PAINT_RECIPES_SIZE.height)
    .relative()
    .background(windowColor())
    .children([
      at(new Select([{ value: "a", label: "Alpha" }]).w(120), 10, 10),
      at(new Input().value("Field").w(120), 10, 44),
      at(new TextArea().w(120).h(40), 140, 44),
      listbox,
      at(new Box("taskbar-start").w(60).h(28).padX(8).text("Start"), 140, 10),
      at(new Throbber(), 210, 14),
      at(new Glyph("px-folder", { box: 28, icon: 24, isAlias: true }), 140, 100),
      at(new Glyph("px-folder", { box: 28, icon: 24, isShared: true }), 180, 100),
      felt,
      at(new LcdDevice(), 250, 10),
    ]);
}
