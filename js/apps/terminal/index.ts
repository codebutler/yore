// index.ts — the Terminal app lifecycle + orchestration. DOM-free (the no-DOM
// gate): every yore-window handle it touches is an opaque value. Each Start/dock
// launch opens a FRESH window (its own tab set) — like Filer's new-folder-per-
// launch — via gui-app.ts's mountToolkitWindow ad-hoc mount seam; there is no
// singleton. This file owns: the store+view+driver wiring per window, the "+"
// new-tab / defaults menus, the multi-tab close prompt, per-window teardown
// (SIGHUP the shells + dispose renderers on close), and the published
// openWith() intent the Linux app calls. All the DOM/renderer/session work is
// in the typed driver (terminal-window.ts) behind the view's panes host; the
// reactive tab metadata is in store.ts; the chrome widgets are in view.ts.

import { mountToolkitWindow, onWindowClose } from "../../gui-app.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../window-actions.ts";
import { appWindows } from "../../app-registry.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { confirmDialog, promptDialog } from "../../dialog.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";
import { PROVIDER_META, type TabDefaults } from "./terminal-model.ts";
import { createTerminalStore, type TerminalStore } from "./store.ts";
import { buildTerminalView, type MenuBounds } from "./view.ts";
import { createTerminalDriver, type TerminalDriver } from "./terminal-window.ts";

async function pickRemotePeer(): Promise<string | null> {
  let roster: Array<{ hostname: string; pubkey: string }> = [];
  try {
    const { listRemoteShells } = await import("../../shell-server/p2p-client.ts");
    const { ensureOnline } = await import("../../network/index.ts");
    await ensureOnline().catch(() => {});
    const { start: startLobby, isStarted } = await import("../../shell-server/lobby.ts");
    if (!isStarted()) await startLobby().catch(() => {});
    // Brief wait for hellos after lobby join.
    await new Promise((r) => setTimeout(r, 400));
    roster = listRemoteShells();
  } catch {
    /* offline / lobby failed — fall through to prompt */
  }

  if (roster.length === 1) return roster[0]!.pubkey;
  if (roster.length > 1) {
    // Menu of serving peers — openMenu is fire-and-forget, so use prompt with
    // a hint list when multiple; a full picker can come later.
    const hint = roster.map((r) => `${r.hostname} (${r.pubkey.slice(0, 8)}…)`).join("\n");
    const entered = await promptDialog(`Peer pubkey (64 hex).\nServing:\n${hint}`, {
      title: "Remote shell",
      okLabel: "Connect",
    });
    return entered ? entered.trim().toLowerCase() : null;
  }

  const entered = await promptDialog("Peer pubkey (64 hex characters)", {
    title: "Remote shell",
    okLabel: "Connect",
  });
  return entered ? entered.trim().toLowerCase() : null;
}

// Window handle type with properties this file accesses — a DOM-free
// structural interface (never HTMLElement); its one member is optional, so
// `mountToolkitWindow`'s opaque `win` return assigns to it directly with no
// cast (window-manager's `isWindowMinimized` covers everything else this
// file used to read off the handle).
interface TerminalWindow {
  _closePrompt?: () => Promise<boolean>;
}

export function create() {
  // Live drivers, for the force-quit teardown path (normal closes tear down via
  // onWindowClose below). Not keyed by DOM — this file can't hold DOM handles.
  const drivers = new Set<TerminalDriver>();

  async function makeTerminalWindow(firstShell?: string): Promise<unknown> {
    // Assigned synchronously inside build (view.withHost runs immediately).
    let driver!: TerminalDriver;
    let store!: TerminalStore;

    // "+" left-click: one entry per menu:true provider (PC Shell / Linux),
    // inheriting the active tab's cwd.
    const openNewTabMenu = (bounds: MenuBounds) => {
      openMenu({
        x: bounds.left,
        y: bounds.bottom,
        items: [
          { header: "New Tab" },
          ...PROVIDER_META.filter((p) => p.menu).map((p) => ({
            label: p.label,
            action: () => {
              if (p.id === "remote") {
                void (async () => {
                  const peer = await pickRemotePeer();
                  if (peer) await driver.newTab({ shell: "remote", peer });
                })();
                return;
              }
              void driver.newTab({ shell: p.id, cwd: driver.activeCwd() });
            },
          })),
        ],
      });
    };
    // "+" right-click: two radio groups (renderer, shell) persisted via
    // localStorage. keepOpen so both can be set in one visit.
    const openDefaultsMenu = (bounds: MenuBounds) => {
      const defs = store.tabDefaults();
      const radio = (group: keyof TabDefaults, label: string, value: string) => ({
        label,
        indicator: "radio" as const,
        current: defs[group] === value,
        keepOpen: true,
        radioGroup: group,
        action: () => store.setTabDefault(group, value),
      });
      openMenu({
        x: bounds.left,
        y: bounds.bottom,
        items: [
          { header: "Default Renderer" },
          radio("renderer", "Ghostty", "ghostty"),
          radio("renderer", "xterm.js", "xterm"),
          { separator: true },
          { header: "Default Shell" },
          ...PROVIDER_META.filter((p) => p.id !== "remote").map((p) =>
            radio("shell", p.label, p.id),
          ),
        ],
      });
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
      (chrome) => {
        store = createTerminalStore();
        const view = buildTerminalView(chrome, store, {
          onActivate: (id) => driver.activate(id),
          onCloseTab: (id) => driver.closeTab(id),
          onNewTab: openNewTabMenu,
          onNewTabDefaults: openDefaultsMenu,
        });
        view.withHost((el) => {
          driver = createTerminalDriver(el, store, { onEmpty: () => closeWindow(win) });
        });
        return { driver, store };
      },
    );

    const inst = value!;
    drivers.add(inst.driver);

    // Close kills the shells; warn first if more than one is running. Cast
    // `win` ONCE into the local `TerminalWindow` view here (at the point
    // it's produced) rather than inline at each use site.
    const term = win as TerminalWindow;
    term._closePrompt = async () => {
      const n = inst.store.count();
      if (n <= 1) return true;
      return Boolean(
        await confirmDialog(`Close this terminal? ${n} tabs will be closed.`, {
          title: "Close Terminal",
          okLabel: "Close",
        }),
      );
    };
    // TOPIC_BEFORE_CLOSE fires while the window is still in the DOM — SIGHUP
    // every shell + dispose its renderer there.
    onWindowClose(win, () => {
      inst.driver.teardown();
      drivers.delete(inst.driver);
    });

    showWindowGroup(win);
    void inst.driver.newTab({ shell: firstShell }); // the first tab
    return win;
  }

  function show(): Promise<unknown> {
    return makeTerminalWindow();
  }

  // Published intent: open a terminal whose first tab runs the given provider
  // (the Linux app passes { shell: "linux" }). Reached via
  // loadAppModule("terminal") — never a cross-app import.
  function openWith({ shell }: { shell?: string } = {}): Promise<unknown> {
    return makeTerminalWindow(shell);
  }

  function hide(): void {
    for (const w of appWindows("terminal")) {
      if (!isWindowMinimized(w)) hideWindowGroup(w);
    }
  }

  function isVisible(): boolean {
    return appWindows("terminal").some((w) => !isWindowMinimized(w));
  }

  function onQuit(): void {
    for (const d of drivers) d.teardown();
    drivers.clear();
  }

  return { show, hide, isVisible, onQuit, openWith };
}
