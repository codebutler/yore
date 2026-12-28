// apps/aftertalk/index.ts — Real Swift + Dear ImGui AfterTalk running in
// native CSD multi-window mode on the Yore desktop (mirroring `apps/berrrywine/`).

import { isAppWindowVisible } from "../../sdk/system/apps.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { bootAfterTalkDesktop, type AfterTalkDesktopDriver } from "./engine.ts";
import { buildAfterTalkView, type AfterTalkViewHandle } from "./view.ts";

export function create() {
  let primaryWin: Window | null = null;
  let driver: AfterTalkDesktopDriver | null = null;
  let booting: Promise<void> | null = null;
  let tornDown = false;
  const isTornDown = () => tornDown;

  async function shutdown(): Promise<void> {
    const activeDriver = driver;
    driver = null;
    booting = null;
    const win = primaryWin;
    primaryWin = null;
    if (activeDriver) {
      await activeDriver.dispose();
    }
    if (win && !win.isClosed()) {
      destroyWindowGroup(win);
    }
  }

  async function show(): Promise<void> {
    tornDown = false;
    if (driver) {
      driver.focusAll();
      return;
    }
    if (booting) {
      if (primaryWin && !primaryWin.isClosed()) showWindowGroup(primaryWin);
      return booting;
    }
    booting = (async () => {
      let viewHandle: AfterTalkViewHandle | null = null;
      const { win } = await mountToolkitWindow(
        {
          app: "aftertalk",
          group: "aftertalk",
          title: "AfterTalk",
          label: "AfterTalk",
          width: 380,
          height: 170,
          noResize: true,
          noMaximize: true,
          onClose: () => {
            void shutdown();
          },
        },
        (window) => {
          primaryWin = window;
          window.title("AfterTalk");
          viewHandle = buildAfterTalkView(window, "AfterTalk", "Starting AfterTalk…");
          return viewHandle;
        },
      );
      if (isTornDown()) {
        destroyWindowGroup(win);
        return;
      }
      primaryWin = win;
      win.onUnload(() => {
        if (primaryWin === win) void shutdown();
      });
      showWindowGroup(win);

      const handle = viewHandle as AfterTalkViewHandle | null;
      if (!handle) return;
      try {
        const started = await bootAfterTalkDesktop(handle.host, {
          getPrimaryWindow: () => primaryWin,
          onStatus: (text) => {
            handle.setStatus(text);
          },
          onAdopted: () => {
            handle.clearLoading();
          },
          onFailed: (message) => {
            handle.setError("AfterTalk failed to start: " + message.replace(/^Error:\s*/, ""));
          },
          setPrimaryTitle: (title) => {
            primaryWin?.title(title);
          },
          onAllClosed: () => {
            void shutdown();
          },
        });
        if (isTornDown()) {
          await started.dispose();
          return;
        }
        driver = started;
      } catch (err) {
        handle.setError(
          "AfterTalk failed to start: " + (err instanceof Error ? err.message : String(err)),
        );
      }
    })();
    return booting;
  }

  function hide(): void {
    for (const w of getAllInstanceWindows("aftertalk")) hideWindowGroup(w);
  }

  function isVisible(): boolean {
    return isAppWindowVisible("aftertalk");
  }

  return {
    show,
    hide,
    isVisible,
    onQuit: async () => {
      tornDown = true;
      await shutdown();
    },
  };
}
