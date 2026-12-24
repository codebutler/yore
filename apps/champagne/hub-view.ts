// hub-view.ts — the Champagne window: the Snow Leopard programs that run,
// as icons; opening one launches it (index.ts), and the status bar follows
// the launch until the program's first window draws. Toolkit only, no DOM.

import { computed, effect, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import {
  Box,
  Command,
  IconGrid,
  Image,
  Progress,
  StatusBar,
  Text,
  foregroundColor as fg,
  windowColor as bgWindow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import type { GuestApp } from "./apps.ts";

/** What the hub's status bar shows. */
export interface HubStatus {
  readonly text: string;
  /** 0..1 while the system is being fetched, else null. */
  readonly progress: number | null;
}

export interface HubOptions {
  readonly apps: readonly GuestApp[];
  readonly status: ReadSignal<HubStatus>;
  /** The program running now, if any. */
  readonly running: ReadSignal<string | null>;
  onLaunch(app: GuestApp): void;
}

export interface HubView {
  root: Window;
}

function hubView(window: Window, opts: HubOptions): HubView {
  const selectedId = signal<string | null>(opts.apps[0]?.id ?? null);
  const selected = computed(() => opts.apps.find((a) => a.id === selectedId.get()) ?? null);

  const open = new Command("champagne.open", "Open")
    .icon("folder")
    .group("Champagne")
    .bindEnabled(computed(() => selected.get() !== null))
    .onRun(() => {
      const app = selected.get();
      if (app) opts.onLaunch(app);
    });
  effect(() => {
    const app = selected.get();
    const label = app ? `Open ${app.name}` : "Open";
    open.label(label).tooltip(label);
  });
  window.addCommand(open);
  window.titleCommands([]);
  window.toolbar(["champagne.open"], { id: "main" });

  const grid = new IconGrid()
    .tileWidth(108)
    .gridAutoColumns(108)
    .gap(8)
    .p(12)
    .grow()
    .minH(0)
    .alignContent("start")
    .arrowKeys()
    // The icons stay when another is chosen: a double-click is two presses on one.
    .bindValue(computed(() => [selectedId.get()].filter((id) => id !== null)))
    .onSelectionChange((ids) => {
      selectedId.set(ids[0] ?? null);
    })
    .onOpen((id) => {
      const app = opts.apps.find((a) => a.id === id);
      if (app) opts.onLaunch(app);
    });
  effect(() => {
    const current = untrack(() => selectedId.get());
    const running = opts.running.get();
    grid.clear();
    for (const app of opts.apps) {
      grid.tile(
        new Text()
          .style("inline")
          .flexCol()
          .items("center")
          .gap(4)
          .size(15)
          .child(new Image().source(app.icon).w(48).h(48))
          .child(new Text(app.name).textAlign("center").maxW(100))
          .child(
            new Text(running === app.id ? "Running" : "")
              .size(12)
              .foreground(fg(0.55))
              .textAlign("center"),
          ),
        { id: app.id, selected: app.id === current },
      );
      grid.tileWidget(app.id)?.tooltip(`${app.name}: ${app.description}`);
    }
  });

  const progress = new Progress()
    .w(140)
    .bindValue(computed(() => opts.status.get().progress ?? 0))
    .bindVisible(computed(() => opts.status.get().progress !== null));
  const statusBar = new StatusBar()
    .child(
      new Text()
        .style("inline")
        .bindText(computed(() => opts.status.get().text))
        .grow(),
    )
    .child(progress);

  const intro = new Text(
    "Mac OS X 10.6 programs, running on Apple's own system libraries over a reimplemented Darwin kernel.",
  )
    .size(13)
    .foreground(fg(0.6))
    .padX(12)
    .padY(8);

  window
    .fill()
    .minH(0)
    .background(bgWindow())
    .child(new Box().flexCol().grow().minH(0).child(intro).child(grid))
    .child(statusBar);
  return { root: window };
}

export function buildHubView(window: Window, opts: HubOptions): HubView {
  return mountView(window, () => hubView(window, opts)).handle;
}
