import { itemAt } from "../../../../std/array.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// Test fixture (not a *.test.ts): an app whose program misbehaves or probes
// on request, for app-worker-client.test.ts.

import type { AppFactoryContext } from "../app-registry-types.ts";
import {
  appWindows,
  isAppWindowVisible,
  killApp,
  listRunningProcesses,
  loadAppModule,
} from "../../../apps.ts";
import { on as busOn } from "../../../bus.ts";
import { toExternalLink } from "../../../urls.ts";
import { Mail } from "../../../scripting/clients.ts";
import { Box } from "../../../../gui/internal/widgets/box.ts";
import { SplitView } from "../../../../gui/internal/widgets/split-view.ts";
import { Command } from "../../../../gui/commands.ts";
import { openContextMenu } from "../../../../gui/menu.ts";
import { Menu } from "../../../../gui/internal/menu-tree.ts";
import { environmentOf } from "../../../../gui/environment.ts";

/** Moves this worker's clock ahead: work of `ms` that takes no time. */
function skipClock(ms: number): void {
  const now = performance.now.bind(performance);
  performance.now = () => now() + ms;
}

export function create(context: AppFactoryContext) {
  let lateKill = false;
  let split: SplitView | null = null;
  let chosen = 0;
  return {
    /** A window holding a SplitView that remembers its place and panes. */
    split: async () => {
      split = new SplitView(new Box(), new Box(), {
        defaultPx: 200,
        persistKey: "fixture.split",
        persistShown: true,
      });
      const win = await context.windows.mount({
        app: context.appId,
        title: "Split",
        setup: (win) =>
          void win.child(requireFixture(split, "app-worker.fixture.ts:25: expected split")),
      });
      context.windows.show(win);
      return { position: split.getPosition(), shownB: split.isShowB() };
    },
    hideSplitDetail: () => {
      requireFixture(split, "app-worker.fixture.ts:31: expected split").showB(false);
    },
    show: async () => {
      const win = await context.windows.mount({
        app: context.appId,
        title: "Fixture",
        singleton: true,
      });
      context.windows.show(win);
    },
    /** The web link this worker makes of one of the desktop's own. */
    linkTo: (url: string) => toExternalLink(url),
    openAnother: async () => {
      const win = await context.windows.mount({
        app: context.appId,
        title: "Another",
      });
      context.windows.show(win);
    },
    frameState: () => {
      const win = itemAt(context.windows.windows(), 0);
      return win
        ? { minimized: win.isMinimized(), active: win.isActive(), suspended: win.isSuspended() }
        : null;
    },
    /** Whether closing an overlay ran the overlay's own cleanups, one of
     *  which fails. */
    closeOverlay: () => {
      const win = requireFixture(itemAt(context.windows.windows(), 0), "expected a window");
      const overlay = new Box();
      let released = 0;
      overlay.own(() => {
        released++;
      });
      // Cleanups run last to first: this one fails before the other's turn.
      overlay.own(() => {
        throw new Error("fixture cleanup failed");
      });
      let reported = "";
      try {
        environmentOf(win).mount(overlay).dispose();
      } catch (error) {
        reported = String(error);
      }
      return { released, reported };
    },
    /** Opens a menu of one row over the window; the row's work takes `busyMs`
     *  on this worker's clock. */
    openMenu: (busyMs = 0) => {
      const win = requireFixture(itemAt(context.windows.windows(), 0), "expected a window");
      const menu = new Menu();
      menu.add(
        new Menu("Delete").onClick(() => {
          chosen++;
          if (busyMs) skipClock(busyMs);
        }),
      );
      openContextMenu(20, 20, menu, environmentOf(win));
    },
    /** How often the menu's row was chosen. */
    chosen: () => chosen,
    /** Answers nothing, from just after this call until the test wakes it:
     *  the gate's first number says that it hangs, the second one ends it.
     *  Its clock is then `skipMs` further on. */
    hang: (buffer: SharedArrayBuffer, skipMs: number) => {
      const gate = new Int32Array(buffer);
      setTimeout(() => {
        Atomics.store(gate, 0, 1);
        // A test that fails before it wakes this must still be able to end.
        Atomics.wait(gate, 1, 0, 40_000);
        if (skipMs) skipClock(skipMs);
      }, 0);
    },
    hide: () => {},
    isVisible: () => false,
    /** With `armLateKill`, the retiring program kills its app by id after a
     *  moment — the retired-worker-kills-replacement case (P1). */
    onQuit: async () => {
      if (!lateKill) return;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 150);
      });
      killApp(context.appId);
    },
    armLateKill: () => {
      lateKill = true;
    },
    installThrowingCommand: () => {
      context.windows.windows()[0]?.addCommand(
        new Command("fixture.throw", "Throw").onRun(() => {
          throw new Error("fixture handler failed");
        }),
      );
    },
    reservedShortcutHint: () => {
      const command = new Command("fixture.new", "New").shortcut("mod+n");
      return { chords: command.getShortcuts(), hint: command.shortcutHint() };
    },
    removeThrowingCommand: () => {
      context.windows.windows()[0]?.removeCommand("fixture.throw");
    },
    /** A handler that awaits longer than the budget: never flagged. */
    slow: (ms: number) =>
      new Promise<string>((resolve) =>
        setTimeout(() => {
          resolve("done");
        }, ms),
      ),
    /** A timer that spins after its request was acknowledged: flagged. */
    later: () => {
      setTimeout(() => {
        for (;;) {
          /* spin */
        }
      }, 5);
      return "scheduled";
    },
    crash: () => {
      setTimeout(() => {
        throw new Error("fixture worker death");
      }, 0);
      return "scheduled";
    },
    /** The synchronous reads about the app's own windows keep their types. */
    visibility: () => ({
      visibleType: typeof isAppWindowVisible(context.appId),
      visible: isAppWindowVisible(context.appId),
      windows: appWindows(context.appId).length,
    }),
    unsupportedRuntime: () => listRunningProcesses(),
    directLoad: () => loadAppModule("mail"),
    tellMail: () => Mail.compose({ to: "alice", subject: "From worker" }),
    catalog: () => context.catalog.list(),
    suspend: () => context.lifecycle.onSuspend(() => {}),
    bus: () => busOn("yore.test", () => {}),
  };
}
