// Retained, browser-free Buzz Console view. The script registry owns buffering
// and window policy; this module owns only semantic output/status composition.

import {
  StatusBar,
  windowColor as bgWindow,
  dangerColor as danger,
  foregroundColor as fg,
  Text,
} from "../../../sdk/gui/toolkit.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import { mountView } from "../../../sdk/gui/view.ts";

export interface ConsoleViewHandle {
  root: Window;
  append(text: string, isError: boolean): void;
  clear(): void;
  setStats(text: string): void;
  dispose(): void;
}

export function buildConsoleView(window: Window): ConsoleViewHandle {
  return mountView(window, () => {
    const log = new Text()
      .style("codeBlock")
      .grow()
      .minH(0)
      .m(0)
      .p(8)
      .scroll()
      .mono()
      .size(14)
      .preWrap()
      .selectable()
      .foreground(fg());
    const stats = new Text().style("inline");
    const root = window;
    root.fill().background(bgWindow()).child(log).child(new StatusBar().child(stats));

    return {
      root,
      append(text, isError) {
        const line = new Text(text + "\n").style("inline");
        if (isError) line.foreground(danger());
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
