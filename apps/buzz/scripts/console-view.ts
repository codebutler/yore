// Retained Buzz Console view. Script output and interactive Wren share the
// toolkit Console's selectable transcript, copy menu, history and prompt.

import { Box, Console, Select, StatusBar, Text, windowColor } from "../../../sdk/gui/toolkit.ts";
import type { ConsoleEntryKind, Window } from "../../../sdk/gui/toolkit.ts";
import { mountView } from "../../../sdk/gui/view.ts";

export interface ConsoleViewHandle {
  root: Window;
  append(text: string, kind: ConsoleEntryKind): void;
  clear(): void;
  setStats(text: string): void;
  continuation(value: boolean): void;
  focusPrompt(): void;
  setScripts(names: string[], selected: string | null): void;
  dispose(): void;
}

export function buildConsoleView(
  window: Window,
  onSubmit: (line: string) => void = () => {},
  onSelect: (name: string) => void = () => {},
): ConsoleViewHandle {
  return mountView(window, () => {
    const picker = new Select()
      .grow()
      .minW(120)
      .onChange((value) => {
        if (value) onSelect(value);
      });
    const pickerRow = new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(8)
      .padY(5)
      .children([new Text("All script output").grow(), new Text("Run in VM"), picker]);
    const transcript = new Console({
      prompt: { placeholder: "Run Wren in Buzz…", language: "wren" },
      maxScrollback: 1000,
    })
      .grow()
      .minH(0)
      .onSubmit(({ line }) => onSubmit(line));
    const stats = new Text().style("inline");
    window
      .fill()
      .background(windowColor())
      .child(pickerRow)
      .child(transcript)
      .child(new StatusBar().child(stats));

    return {
      root: window,
      append(text, kind) {
        transcript.appendEntries({ text, kind });
      },
      clear() {
        transcript.clear();
      },
      setStats(text) {
        stats.text(text);
      },
      continuation(value) {
        transcript.continuation(value);
      },
      focusPrompt() {
        transcript.focusPrompt();
      },
      setScripts(names, selected) {
        picker.entries(
          names.length
            ? names.map((name) => ({ value: name, label: name }))
            : [{ value: "", label: "No loaded scripts" }],
        );
        picker.value(selected ?? "");
      },
    };
  });
}
