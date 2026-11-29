// Executor body view — retained window for the Mac screen window. The whole
// body is the screen stage; the view builds only a Window + one host Box
// handed to executor-window.ts/rootless-window.ts, which own the retained
// Canvas surfaces and engine lifecycle.

import { Box, Window, hexColor as hex } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface ExecutorView {
  root: Window;
  host: Box;
}

function executorView(cx: ViewCx): ExecutorView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.fill().background(hex("#000")).child(host);
  return {
    root,
    host,
  };
}

export function buildExecutorView(window: Window): ExecutorView {
  return mountView(window, executorView).handle;
}
