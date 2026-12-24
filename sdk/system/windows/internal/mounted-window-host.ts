import type { WindowHost } from "../../../gui/internal/host-services.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { announceInactiveWindow } from "../../../platform/inactive-windows.ts";
import { documentWindowConfig } from "../../documents/internal/document-window-config.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../../windows.ts";
import { mountBuiltWindow } from "../mount.ts";
import { resolveDialogMountPresentation } from "./sheet-reachability.ts";
import { noteWindowLeaving, windowDeparture } from "./window-departures.ts";
import { closeWindowPresentation, hasWindowPresentation } from "./window-presentation-state.ts";

declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

export interface MountedWindowHostOptions {
  /** Fallback app id when neither owner nor program names one. */
  readonly defaultApp?: string;
  /** Optional guard called synchronously before presenting (e.g. requireDesktop). */
  readonly beforePresent?: () => void;
  /** Prefix for mount-failure warnings. */
  readonly logPrefix?: string;
}

/**
 * Shared `WindowHost` backed by `mountBuiltWindow` and the desktop window
 * policy. Used by the full desktop (`desktopWindowHost`), app workers
 * (`workerWindowHost`), and headless desktop tests.
 */
export function createMountedWindowHost(options: MountedWindowHostOptions = {}): WindowHost {
  const defaultApp = options.defaultApp ?? "system";
  const logPrefix = options.logPrefix ?? "[mountWindow]";
  const presenting = new WeakMap<Window, Promise<void>>();

  const finishClose = (win: Window): void | Promise<void> => {
    if (hasWindowPresentation(win)) {
      return closeWindowPresentation(win).catch(() => {
        win.dispose();
      });
    }
    destroyWindowGroup(win);
    // It declined (mid-animation, or no longer registered): a window a program
    // closed still goes.
    if (
      win.lifecycle === "detached" ||
      (win.lifecycle === "mounted" &&
        !windowSystem(win).frameState().closed &&
        !windowDeparture(win))
    ) {
      win.dispose();
    }
  };

  return {
    present(
      win,
      { owner, program, title, bodySize, position, sheet, modal, center, closeRequest },
    ) {
      options.beforePresent?.();
      const frame = widgetKernel(windowFrameNode(win)).state.content.windowFrame;
      const isDialogFrame = !!frame?.dialog;
      const hasFrameSize = typeof frame?.width === "number" || typeof frame?.height === "number";
      const sizing = bodySize
        ? { contentWidth: bodySize.width, contentHeight: bodySize.height }
        : isDialogFrame || hasFrameSize
          ? {
              ...(typeof frame.width === "number" ? { width: frame.width } : {}),
              ...(typeof frame.height === "number" ? { height: frame.height } : {}),
            }
          : { width: 600, height: 420 };
      const comesInactive = !sheet && !modal && frame?.opensInactive === true;
      const mount = () =>
        mountBuiltWindow(
          {
            app: isDialogFrame ? "dialog" : (owner?.app() ?? program?.app ?? defaultApp),
            title: win.name(),
            label: title,
            ...sizing,
            ...(isDialogFrame ? { dialog: frame.dialog } : {}),
            ...(frame?.noResize ? { noResize: true } : {}),
            ...(frame?.noClose ? { noClose: true } : {}),
            ...(frame?.noActivate ? { noActivate: true } : {}),
            ...(frame?.noTaskButton ? { noTaskButton: true } : {}),
            ...(frame?.alwaysOnTop ? { alwaysOnTop: true } : {}),
            ...(typeof frame?.minWidth === "number" ? { minWidth: frame.minWidth } : {}),
            ...(typeof frame?.minHeight === "number" ? { minHeight: frame.minHeight } : {}),
            // A dialog sheets onto its owner while the owner is reachable on the
            // desktop; otherwise (minimized, hidden, another workspace, mobile,
            // still opening, or gone) it is a modal on the desktop.
            ...resolveDialogMountPresentation({ sheet, modal, owner }),
            ...(position ? { position } : center ? { center: true } : {}),
            ...(closeRequest
              ? {
                  onClose: () => {
                    closeRequest();
                  },
                }
              : {}),
            ...documentWindowConfig(win),
          },
          win,
        );
      const announced = comesInactive ? announceInactiveWindow(win.label()) : null;
      const pending = (announced ? announced.then(mount) : mount()).then(
        () => {
          // Its frame was made before it knew its title (and the title may
          // have changed while it was being mounted).
          if (win.lifecycle === "mounted") {
            win.title(win.getTitle());
            if (!sheet && !modal && !frame?.noActivate && !comesInactive) win.activate();
          }
        },
        (error: unknown) => {
          console.warn(`${logPrefix} a window built in code failed to show:`, error);
          if (!win.isClosed()) void win.close(null).catch(() => {});
        },
      );
      const tracked = pending.finally(() => {
        if (presenting.get(win) === tracked) presenting.delete(win);
      });
      presenting.set(win, tracked);
      return tracked;
    },
    show(win) {
      showWindowGroup(win);
    },
    hide(win) {
      // Put away, not closed: no unsaved-changes question.
      hideWindowGroup(win, { skipDirtyCheck: true });
    },
    leaving: noteWindowLeaving,
    close(win) {
      const pending = presenting.get(win);
      if (pending) {
        return pending.then(() => finishClose(win));
      }
      return finishClose(win);
    },
  };
}
