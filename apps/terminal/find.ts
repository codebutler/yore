// Per-tab Find UI. The terminal capability owns buffer access and highlighting.
import {
  Box,
  GhostButton,
  Icon,
  Input,
  Label,
  foregroundColor,
  windowColor,
  type TerminalSurface,
} from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";

export function createTerminalFind(terminal: TerminalSurface, gutter: Box) {
  const hidden = signal(true);
  const unavailable = signal(true);
  const input = new Input()
    .ariaLabel("Find in terminal")
    .placeholder("Find in scrollback")
    .spellcheck(false)
    .minW(40)
    .grow();
  const count = new Label("").size(12).minW(66).semantics({ live: "polite" });
  const step = (direction: -1 | 1) => {
    terminal.search(input.getValue(), direction);
    input.focus();
  };
  const button = (icon: string, label: string, action: () => void) =>
    new GhostButton()
      .w(24)
      .h(26)
      .minW(0)
      .p(0)
      .ariaLabel(label)
      .tooltip(label)
      .child(new Icon(icon).size(14))
      .onClick(action);
  const close = () => {
    hidden.set(true);
    terminal.search("").top(0);
    gutter.top(0);
    terminal.fit();
    terminal.focusTerminal();
  };
  const panel = new Box()
    .absolute()
    .top(0)
    .left(0)
    .right(0)
    .h(36)
    .boxBorder()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(6)
    .bg(windowColor())
    .borderBottom(foregroundColor(0.15))
    .z(3)
    .searchRegion()
    .ariaLabel("Terminal search")
    .bindHidden(hidden)
    .children([
      input,
      count,
      button("chevron-up", "Previous match", () => step(-1)).bindDisabled(unavailable),
      button("chevron-down", "Next match", () => step(1)).bindDisabled(unavailable),
      button("close", "Close search", close),
    ]);
  input
    .onInput((query) => terminal.search(query))
    .onKey((key) => {
      if (key.kind !== "down" || key.composing) return;
      if (key.key === "Enter" || key.key === "F3") {
        step(key.modifiers.shift ? -1 : 1);
        return { type: "consume" };
      }
      if (key.key === "Escape") {
        close();
        return { type: "consume" };
      }
      if (
        (key.modifiers.meta || (key.modifiers.ctrl && key.modifiers.shift)) &&
        key.code === "KeyF"
      ) {
        input.selectAll();
        return { type: "consume" };
      }
    });
  terminal.onSearchChange((result) => {
    if (hidden.get() || result.query !== input.getValue()) return;
    count.text(
      !result.query
        ? ""
        : result.searching
          ? "Searching…"
          : result.total
            ? `${result.current} of ${result.total}`
            : "No matches",
    );
    unavailable.set(result.searching || result.total === 0);
  });
  const open = () => {
    hidden.set(false);
    terminal.top(36);
    gutter.top(36);
    terminal.fit();
    terminal.search(input.getValue());
    input.selectAll();
  };
  return { panel, open, close, step, isOpen: () => !hidden.get(), focus: () => input.focus() };
}
