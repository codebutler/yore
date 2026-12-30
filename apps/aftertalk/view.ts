// apps/aftertalk/view.ts — Pure DOM-free YoreUI toolkit view for AfterTalk's
// primary window (mirroring `apps/berrrywine/view.ts`): opens immediately with
// a compact titled loading panel while `AfterTalkGUI.wasm` fetches/boots, then
// drops the loading panel (`clearLoading()`) when the real AfterTalk window is
// adopted into chromeless native CSD mode.

import {
  Box,
  Icon,
  Progress,
  Text,
  dangerColor as danger,
  foregroundColor as fg,
  percent,
  windowColor,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";

export interface AfterTalkViewHandle {
  readonly root: Window;
  readonly host: Box;
  setStatus(text: string): void;
  setError(message: string): void;
  clearLoading(): void;
}

export function buildAfterTalkView(
  window: Window,
  label = "AfterTalk",
  initialStatus = "Starting AfterTalk…",
): AfterTalkViewHandle {
  const status = signal(initialStatus);
  const booting = signal(true);
  const failed = signal(false);

  const host = new Box().grow().relative().clip().minH(0);
  const progress = new Progress()
    .value(null)
    .w(percent(80))
    .maxW(240)
    .bindVisible(computed(() => booting.get() && !failed.get()));

  const panel = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .padX(16)
    .background(windowColor())
    .bindVisible(booting)
    .children([
      new Icon("apple-finder").w(36).h(36),
      new Text(label).style("inline").m(0).size(15).weight("bold").foreground(fg()),
      progress,
      new Text()
        .style("inline")
        .m(0)
        .bindText(status)
        .size(13)
        .align("center")
        .wrapAnywhere()
        .bindForeground(computed(() => (failed.get() ? danger() : fg(0.7)))),
    ]);

  window.flexCol().fill().relative().child(host).child(panel);

  return {
    root: window,
    host,
    setStatus(text) {
      failed.set(false);
      status.set(text);
    },
    setError(message) {
      failed.set(true);
      booting.set(true);
      status.set(message);
    },
    clearLoading() {
      booting.set(false);
    },
  };
}
