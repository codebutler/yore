// DOSBox body view — the toolkit window for the emulator window. There is no
// toolbar or statusbar: the whole window is the retained Canvas stage (with a
// boot/error overlay). The view builds one retained Window + host Box, handed
// to dosbox-window.ts for Canvas/overlay composition and boot/reboot lifecycle.

import { Box, hexColor as hex, type Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface DosboxView {
  root: Window;
  /** Retained stage-composition host owned by dosbox-window.ts. */
  host: Box;
}

function dosboxView(cx: ViewCx): DosboxView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.fill().p(0).background(hex("#000")).child(host);
  return {
    root,
    host,
  };
}

export function buildDosboxView(window: Window): DosboxView {
  return mountView(window, dosboxView).handle;
}
