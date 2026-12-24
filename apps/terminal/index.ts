import { environmentOf } from "../../sdk/gui/environment.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// index.ts — the Terminal app lifecycle + orchestration. DOM-free (the no-DOM
// gate): every yore-window handle it touches is an opaque value. Each Start/dock
// launch opens a FRESH window (its own tab set) — like Filer's new-folder-per-
// launch — via gui-app.ts's mountToolkitWindow ad-hoc mount seam; there is no
// singleton. This file owns: the store+view+driver wiring per window, the "+"
// new-tab / defaults menus, the multi-tab close prompt, per-window teardown
// (SIGHUP the shells + dispose renderers on close), and the published
// openWith() intent the Linux app calls. All the DOM/renderer/session work is
// in the typed driver (terminal-window.ts) behind the view's tab well; the
// reactive tab metadata is in store.ts; the window widgets are in view.ts.

import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { appWindows } from "../../sdk/system/apps.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { hasLoginShell } from "../../sdk/system/login-shell.ts";
import { shellProviders, type TabDefaults } from "./terminal-model.ts";
import { createTerminalStore, type TerminalStore } from "./store.ts";
import { buildTerminalView, type MenuBounds } from "./view.ts";
import { createTerminalDriver, type TerminalDriver, type NewTabOpts } from "./terminal-window.ts";
import { createCommandSession, type CommandRunner } from "./command-session.ts";
import type { DocumentTearOffRequest } from "../../sdk/gui/document-layout.ts";
import { setWindowClosePrompt } from "../../sdk/system/windows/state.ts";

// `mountToolkitWindow` returns the semantic toolkit Window. Terminal only
// reads its typed frame state and routes policy operations through gui-app.
export function create() {
  // Live drivers, for the force-quit teardown path (normal closes tear down via
  // win.onUnload below). Not keyed by DOM — this file can't hold DOM handles.
  const drivers = new Set<TerminalDriver>();
  // Per-window store id prefix (tab ids must be unique across ALL windows —
  // a dragged tab keeps its id when it lands in another window's store).
  let windowSeq = 0;

  // A tab dropped in `dest` after being dragged out of another Terminal window:
  // find the window that still owns it, lift its record out (its shell keeps
  // running — nothing is re-spawned, and the layout carries the live pane
  // across), and land it here. Emptying the source window closes it, the way
  // dragging out a browser's last tab does.
  function adoptTab(dest: TerminalDriver, id: string): void {
    if (dest.hasTab(id)) return;
    const src = [...drivers].find((d) => d.hasTab(id));
    if (!src) return;
    const det = src.detachTab(id);
    if (det) dest.adoptTab(det);
  }

  // A tab torn off onto the desktop: a new Terminal window, at the drop
  // point, whose only tab is the dragged one — still running.
  async function openTornOff(request: DocumentTearOffRequest): Promise<void> {
    await makeTerminalWindow(undefined, { tab: request.tab, rect: request.rect });
  }
  const windowHost = (request: DocumentTearOffRequest): void => void openTornOff(request);

  async function makeTerminalWindow(
    firstShell?: string,
    adopt?: { tab: string; rect: { x: number; y: number; width: number; height: number } },
    firstTab?: NewTabOpts,
  ): Promise<unknown> {
    // Assigned synchronously inside build (view.withHost runs immediately).
    let driver!: TerminalDriver;
    let store!: TerminalStore;

    // "+" left-click: one entry per menu:true provider (Yore Shell / Linux),
    // inheriting the active tab's cwd.
    const openNewTabMenu = (bounds: MenuBounds) => {
      const kinds = shellProviders(store.system).filter((p) => p.menu);
      if (kinds.length === 1) {
        void driver.newTab({ cwd: driver.activeCwd() });
        return;
      }
      const menu = new Menu().replaceItems([
        new Menu("New Tab").header(),
        ...kinds.map((p) =>
          new Menu(p.label).onClick(() => {
            if (p.id === "remote") {
              // Always a chooser — never dial a discovered peer implicitly.
              void (async () => {
                const { pickRemoteServer } = await import("./remote-picker.ts");
                const peer = await pickRemoteServer(win);
                if (peer) await driver.newTab({ shell: "remote", peer });
              })();
              return;
            }
            void driver.newTab({ shell: p.id, cwd: driver.activeCwd() });
          }),
        ),
      ]);
      openMenu({ menu, x: bounds.left, y: bounds.bottom }, desktopEnvironment());
    };
    // "+" right-click: the persisted default shell.
    const openDefaultsMenu = (bounds: MenuBounds) => {
      if (store.system) return;
      const defs = store.tabDefaults();
      const groups = new Map<keyof TabDefaults, Menu[]>();
      const radio = (group: keyof TabDefaults, label: string, value: string) => {
        const item: Menu = new Menu(label)
          .indicator("radio")
          .checked(defs[group] === value)
          .keepOpen()
          .onClick(() => {
            store.setTabDefault(group, value);
            for (const other of groups.get(group) ?? []) other.checked(other === item);
          });
        groups.set(group, [...(groups.get(group) ?? []), item]);
        return item;
      };
      const menu = new Menu().replaceItems([
        new Menu("Default Shell").header(),
        ...shellProviders(false)
          .filter((p) => p.id !== "remote")
          .map((p) => radio("shell", p.label, p.id)),
      ]);
      openMenu({ menu, x: bounds.left, y: bounds.bottom }, desktopEnvironment());
    };

    const { win, value } = await mountToolkitWindow(
      {
        app: "terminal",
        title: "Terminal",
        width: 720,
        height: 440,
        minWidth: 360,
        minHeight: 220,
      },
      (window) => {
        // Setup runs after the environment mounts this window. Retain that
        // owner even if a queued last-tab close runs after detachment.
        const retirement = environmentOf(window).retirement;
        store = createTerminalStore(`w${String(++windowSeq)}`, hasLoginShell());
        const view = buildTerminalView(window, store, {
          onCloseTab: (id) => {
            driver.closeTab(id);
          },
          onAdoptTab: (request) => {
            adoptTab(driver, request.tab);
          },
          windowHost,
          onNewTab: openNewTabMenu,
          onNewTabDefaults: openDefaultsMenu,
          onExtraKey: (key) => {
            driver.sendExtraKey(key);
          },
          onPaste: () => {
            void driver.pasteClipboard();
          },
          onFind: () => {
            driver.toggleFind();
          },
        });
        driver = createTerminalDriver(view.tabs, store, {
          onEmpty: () => {
            retirement.own(closeWindow(win));
          },
          ctrlActive: view.ctrlActive,
          altActive: view.altActive,
        });
        return { driver, store };
      },
    );

    if (!value) throw new Error("Terminal window was not initialized");
    const inst = value;
    drivers.add(inst.driver);

    // Close kills the shells; warn first if more than one is running.
    setWindowClosePrompt(win, async () => {
      const n = inst.store.count();
      const busy = inst.driver.busyTabs();
      if (n <= 1 && !busy) return true;
      const running =
        busy > 1
          ? `Commands in ${String(busy)} tabs will be stopped.`
          : "The running command will be stopped.";
      const tabs = n > 1 ? ` ${String(n)} tabs will be closed.` : "";
      return confirmDialog(`Close this terminal?${busy ? ` ${running}` : ""}${tabs}`, {
        parent: win,
        title: "Close Terminal",
        okLabel: "Close",
        ...(busy ? { defaultButton: "cancel" } : {}),
      });
    });
    // TOPIC_BEFORE_CLOSE fires while the window is still in the DOM — SIGHUP
    // every shell + dispose its renderer there.
    win.onUnload(() => {
      inst.driver.teardown();
      drivers.delete(inst.driver);
    });

    if (adopt) {
      win.setGeometry({
        left: adopt.rect.x,
        top: adopt.rect.y,
        width: adopt.rect.width,
        height: adopt.rect.height,
      });
      showWindowGroup(win);
      adoptTab(inst.driver, adopt.tab);
      if (!inst.store.count()) await closeWindow(win); // the tab was gone already
      return win;
    }
    showWindowGroup(win);
    void inst.driver.newTab(firstTab ?? { shell: firstShell }); // the first tab
    return win;
  }

  function show(): Promise<unknown> {
    return makeTerminalWindow();
  }

  // Published intent: open a terminal whose first tab runs the given provider
  // (the Linux app passes { shell: "linux" }). Reached via
  // loadAppModule("terminal") — never a cross-app import.
  function openWith({
    shell,
    peer,
    command,
  }: {
    shell?: string;
    /** Whose shell "remote" opens: the key of a computer on YoreNet. */
    peer?: string;
    command?: { title: string; run: CommandRunner };
  } = {}): Promise<unknown> {
    return makeTerminalWindow(
      shell,
      undefined,
      command
        ? {
            title: command.title,
            session: () => promiseFrom(() => createCommandSession(command.run)),
          }
        : { shell, ...(peer === undefined ? {} : { peer }) },
    );
  }

  // `yore-terminal -e vim notes.txt`: a program of this computer's in a window
  // of its own, which ends with it.
  function openCommand(command: readonly string[], cwd?: string): Promise<unknown> {
    if (!hasLoginShell()) throw new Error("There is no computer here to run a command on.");
    const [program = ""] = command;
    return makeTerminalWindow(undefined, undefined, {
      shell: "system",
      command,
      title: program.slice(program.lastIndexOf("/") + 1),
      ...(cwd ? { cwd } : {}),
    });
  }

  function hide(): void {
    for (const w of appWindows("terminal")) {
      if (!w.isMinimized()) hideWindowGroup(w);
    }
  }

  function isVisible(): boolean {
    return appWindows("terminal").some((w) => !w.isMinimized());
  }

  function onQuit(): void {
    for (const d of drivers) d.teardown();
    drivers.clear();
  }

  return { show, hide, isVisible, onQuit, openWith, openCommand };
}
