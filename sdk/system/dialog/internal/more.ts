// A word of a dialog's that most people need not read (a path, another
// program's error), behind a button that says More.
import { Box, Button, computed, foregroundColor, signal, Text } from "../../../gui/toolkit.ts";
import type { ReadSignal } from "../../../std/signal.ts";

/** `text` behind a More button; nothing at all while it is "". */
export function moreText(text: string | ReadSignal<string>): Box {
  const shown = signal(false);
  const said = computed(() => (typeof text === "string" ? text : text.get()));
  return new Box()
    .flexCol()
    .items("start")
    .gap(4)
    .bindVisible(computed(() => said.get() !== ""))
    .child(
      new Button()
        .look("ghost")
        .size(12)
        .padX(0)
        .bindText(computed(() => (shown.get() ? "Less" : "More")))
        .onClick(() => {
          shown.set(!shown.get());
        }),
    )
    .child(
      new Text()
        .size(12)
        .foreground(foregroundColor(0.65))
        .preWrap()
        .wrapAnywhere()
        .selectable()
        .bindText(said)
        .bindVisible(shown),
    );
}
