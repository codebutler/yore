// Retained, browser-free Buzz Console view. The script registry owns buffering
// and window policy; this module owns only semantic output/status composition.

import {
  RCodeBlock as CodeBlock,
  RSpan as Span,
  RStatusBar as StatusBar,
  RWindow as Window,
  rWindow as bgWindow,
  rDanger as danger,
  rForeground as fg,
} from "../../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../../sdk/gui/view.ts";

export interface ConsoleViewHandle {
  root: Window;
  append(text: string, isError: boolean): void;
  clear(): void;
  setStats(text: string): void;
  dispose(): void;
}

export function buildConsoleView(chrome: WindowChrome): ConsoleViewHandle {
  return mountView(chrome, () => {
    const log = new CodeBlock()
      .grow()
      .minH(0)
      .m(0)
      .p(8)
      .scroll()
      .mono()
      .size(14)
      .preWrap()
      .selectable()
      .color(fg());
    const stats = new Span();
    const root = new Window(chrome)
      .fill()
      .bg(bgWindow())
      .child(log)
      .child(new StatusBar().child(stats));

    return {
      root,
      append(text, isError) {
        const line = new Span(text + "\n");
        if (isError) line.color(danger());
        log.child(line);
        log.scrollTo(0, Number.MAX_SAFE_INTEGER);
      },
      clear() {
        log.clearChildren();
      },
      setStats(text) {
        stats.text(text);
      },
    };
  });
}
