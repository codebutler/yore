// The keys the user gave to other programs, by program, and their removal. The
// desktop asks for them (linux-desktop/shortcut-question.ts): a program that
// lost them asks again.
import { Box, Button, each, signal, Text } from "../../../../sdk/gui/toolkit.ts";
import { onCleanup } from "../../../../sdk/gui/view.ts";
import {
  onShortcutProgramsChange,
  setShortcutProgram,
  shortcutPrograms,
} from "../../../../sdk/system/program-shortcuts.ts";
import { chordText } from "../../linux-desktop/shortcut-chords.ts";
import { shortcutRow } from "./shortcut-row.ts";

export function programKeys(): Box {
  const programs = signal(shortcutPrograms());
  onCleanup(
    onShortcutProgramsChange(() => {
      programs.set(shortcutPrograms());
    }),
  );
  return each(
    programs,
    (program) =>
      new Box()
        .flexCol()
        .gap(2)
        .children([
          new Box()
            .flexRow()
            .gap(8)
            .child(new Text(program.name).style("section").padY(6).grow().minW(0))
            .child(
              new Button("Remove")
                .look("ghost")
                .flexNone()
                .tooltip(`${program.name} hears these keys no more`)
                .onClick(() => {
                  setShortcutProgram({ ...program, shortcuts: [] });
                }),
            ),
          ...program.shortcuts.map(({ does, keys }) =>
            shortcutRow(does, chordText(keys) || "None"),
          ),
        ]),
    new Box().flexCol().gap(2),
  );
}
