// apps/aftertalk/view.ts — Pure DOM-free YoreUI toolkit window hosting
// `EngineSurface("aftertalk")` with an adaptive loading/error overlay.

import {
  Box,
  Icon,
  Progress,
  Text,
  dangerColor as danger,
  foregroundColor as fg,
  windowColor,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { computed, signal, type Signal } from "../../sdk/std/signal.ts";

export type AfterTalkUiState = "idle" | "ready" | "error";

export interface AfterTalkView {
  root: Window;
  screenHost: Box;
  state: Signal<AfterTalkUiState>;
  statusText: Signal<string>;
}

function aftertalkView(cx: ViewCx): AfterTalkView {
  const state = signal<AfterTalkUiState>("idle");
  const statusText = signal("Loading AfterTalk…");

  const hostBox = new Box().absolute().inset(0);

  const progress = new Progress().w(200).bindVisible(computed(() => state.get() === "idle"));
  const statusLabel = new Text()
    .style("inline")
    .m(0)
    .bindText(statusText)
    .size(13)
    .bindForeground(computed(() => (state.get() === "error" ? danger() : fg(0.78))));

  const overlay = new Box()
    .absolute()
    .inset(0)
    .z(2)
    .fill()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .align("center")
    .p(24)
    .background(windowColor())
    .foreground(fg())
    .bindHidden(computed(() => state.get() === "ready"))
    .children([
      new Icon("apple-finder").w(40).h(40),
      new Text("AfterTalk").style("inline").m(0).size(15).weight("bold").foreground(fg()),
      progress,
      statusLabel,
    ]);

  const stage = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .relative()
    .clip()
    .background(windowColor())
    .children([hostBox, overlay]);

  const root = cx.window;
  root.fill().child(stage);
  return { root, screenHost: hostBox, state, statusText };
}

export function buildAfterTalkView(window: Window): AfterTalkView {
  return mountView(window, aftertalkView).handle;
}
