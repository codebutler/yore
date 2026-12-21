// Per-tab Find UI. The terminal capability owns buffer access and highlighting.
import {
  Box,
  Icon,
  Input,
  foregroundColor,
  windowColor,
  type TerminalSurface,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { isTouch } from "../../sdk/system/environment.ts";

export function createTerminalFind(terminal: TerminalSurface, gutter: Box) {
  const touch = isTouch();
  const barHeight = touch ? 46 : 36;
  const hidden = signal(true);
  const unavailable = signal(true);
  const available = computed(() => !unavailable.get());
  const input = new Input()
    .ariaLabel("Find in terminal")
    .placeholder("Find in scrollback")
    .spellcheck(false)
    .minW(40)
    .grow();
  const count = new Text("").size(12).minW(66).statusRegion();
  const step = (direction: -1 | 1) => {
    terminal.search(input.getValue(), direction);
    input.focus();
  };
  const button = (icon: string, label: string, action: () => void) =>
    new Button()
      .look("ghost")
      .w(touch ? 38 : 24)
      .h(touch ? 38 : 26)
      .minW(0)
      .p(0)
      .ariaLabel(label)
      .tooltip(label)
      .child(new Icon(icon).size(touch ? 18 : 14))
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
    .h(barHeight)
    .boxBorder()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(6)
    .background(windowColor())
    .borderBottom(foregroundColor(0.15))
    .z(3)
    .searchRegion()
    .ariaLabel("Terminal search")
    .bindHidden(hidden)
    .children([
      input,
      count,
      button("chevron-up", "Previous match", () => {
        step(-1);
      }).bindEnabled(available),
      button("chevron-down", "Next match", () => {
        step(1);
      }).bindEnabled(available),
      button("close", "Close search", close),
    ]);
  input
    .onInput((query) => terminal.search(query))
    .onKeyStroke((key) => {
      if (key.kind !== "down" || key.composing) return;
      if (key.key === "Enter" || key.key === "F3") {
        step(key.shift ? -1 : 1);
        return { type: "consume" };
      }
      if (key.key === "Escape") {
        close();
        return { type: "consume" };
      }
      if ((key.meta || (key.ctrl && key.shift)) && key.code === "KeyF") {
        input.selectAll();
        return { type: "consume" };
      }
      return undefined;
    });
  terminal.onSearchChange((result) => {
    if (hidden.get() || result.query !== input.getValue()) return;
    count.text(
      !result.query
        ? ""
        : result.searching
          ? "Searching…"
          : result.total
            ? `${String(result.current)} of ${String(result.total)}`
            : "No matches",
    );
    unavailable.set(result.searching || result.total === 0);
  });
  const open = () => {
    hidden.set(false);
    terminal.top(barHeight);
    gutter.top(barHeight);
    terminal.fit();
    terminal.search(input.getValue());
    input.selectAll();
  };
  return { panel, open, close, step, isOpen: () => !hidden.get(), focus: () => input.focus() };
}
