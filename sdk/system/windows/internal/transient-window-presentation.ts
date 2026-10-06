import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { windowEffects } from "../../../platform/renderer/window-effects.ts";
import { SheetOwnerRetired } from "./window-presentation-contract.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import { sheetGlueRects } from "../../../platform/renderer/sheet-layout.ts";
import { effect, untrack } from "../../../std/signal.ts";
import { Surface, rgbColor, foregroundColor, type Window } from "../../../gui/toolkit.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { windowTitlebarHeight } from "../../../gui/internal/window-frame/application-window.ts";
import {
  modalFrameLayout,
  MODAL_BACKDROP_OPACITY,
  SHEET_DIM_OPACITY,
} from "../../../platform/renderer/dialog-layout.ts";
import { sheetLayout } from "../../../platform/renderer/sheet-layout.ts";
import type {
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "./window-presentation-contract.ts";
import type { NormalWindowPresentationRequest } from "./semantic-window-mounts.ts";
import type { DesktopWindowMountDependencies } from "./browser-window-mounts.ts";
import { workingArea } from "./index.ts";
import { WINDOW_Z } from "./window-system-constants.ts";
import {
  dismissDialog,
  restorePresentationTeardown,
  setPresentationTeardown,
} from "./window-presentation-state.ts";

/** Retained realization of dimming and geometry; no application-specific UI. */
function retainedPresentation(
  win: Window,
  request: WindowPresentationRequest,
  dependencies: DesktopWindowMountDependencies,
): WindowPresentationPeer {
  const { environment } = dependencies;
  const parent = request.sheet;
  const original = parent?.frame();
  const dim = new Surface()
    .fixed()
    .background(parent ? foregroundColor() : rgbColor(0, 0, 0))
    .opacity(parent ? SHEET_DIM_OPACITY : MODAL_BACKDROP_OPACITY);
  dim.onClick(() => request.dismiss());
  let disposed = false;
  let updating = false;
  let sliding = false;
  const update = () => {
    if (disposed || updating || sliding || win.lifecycle !== "mounted") return;
    updating = true;
    try {
      if (parent) {
        if (parent.lifecycle !== "mounted") {
          request.dismiss();
          return;
        }
        const frame = parent.frame();
        const options = widgetKernel(windowFrameNode(parent)).state.content.windowFrame!;
        const title = windowTitlebarHeight(options);
        const layout = sheetLayout(frame, win.frame(), workingArea(), title);
        if (frame.left !== layout.parentLeft || frame.top !== layout.parentTop)
          parent.setGeometry({ left: layout.parentLeft, top: layout.parentTop });
        win.setGeometry({
          left: layout.sheetLeft,
          top: layout.sheetTop,
          zIndex: (frameSystem(parent).authoredGeometry().zIndex ?? WINDOW_Z.windowBase) + 2,
        });
        dim
          .left(layout.parentLeft)
          .top(layout.parentTop + title)
          .w(frame.width)
          .h(Math.max(0, frame.height - title))
          .z((frameSystem(parent).authoredGeometry().zIndex ?? WINDOW_Z.windowBase) + 1);
      } else {
        win.setGeometry({
          ...modalFrameLayout(workingArea(), win.frame(), request.fillWorkingArea),
          zIndex: Math.max(WINDOW_Z.dialog + 1, frameSystem(win).authoredGeometry().zIndex ?? 0),
        });
        const size = environment.services.geometry.read();
        dim
          .left(0)
          .top(0)
          .w(size.width)
          .h(size.height)
          .z((frameSystem(win).authoredGeometry().zIndex ?? WINDOW_Z.dialog + 1) - 1);
      }
    } finally {
      updating = false;
    }
  };
  const stops: Array<() => void> = [];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const stop of stops.splice(0).reverse()) {
      try {
        stop();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      dim.dispose();
    } catch (error) {
      failures.push(error);
    }
    try {
      if (parent?.lifecycle === "mounted" && original)
        parent.setGeometry({ left: original.left, top: original.top });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(failures, "Transient presentation disposal failed");
  };
  try {
    dim.open(environment);
    stops.push(environment.services.geometry.subscribe(update));
    stops.push(
      frameSystem(win).onFrameEvent((event) => {
        if (event.type === "geometry-settled") update();
      }),
    );
    if (parent)
      stops.push(
        frameSystem(parent).onFrameEvent((event) => {
          if (event.type === "geometry-settled") update();
        }),
      );
    update();
    const slide = async (direction: "minimize" | "restore") => {
      if (!parent || !original || !fxEnabled("genie") || !windowEffects().hostsEnabled()) return;
      const title = windowTitlebarHeight(
        widgetKernel(windowFrameNode(parent)).state.content.windowFrame!,
      );
      const start = direction === "restore" ? original : parent.frame();
      const end = direction === "restore" ? parent.frame() : original;
      sliding = true;
      const position = (raw: number) => {
        if (disposed || parent.lifecycle !== "mounted" || win.lifecycle !== "mounted") return;
        const t = 1 - Math.pow(1 - raw, 3);
        parent.setGeometry({
          left: start.left + (end.left - start.left) * t,
          top: start.top + (end.top - start.top) * t,
        });
        const frame = parent.frame();
        const glue = sheetGlueRects(frame, win.frame(), title);
        win.setGeometry({ left: glue.sheet.left, top: glue.sheet.top });
        dim
          .left(frame.left)
          .top(frame.top + title)
          .w(frame.width)
          .h(Math.max(0, frame.height - title));
      };
      try {
        const played = await windowEffects().sheet(
          frameSystem(win).frameId(),
          () => sheetGlueRects(parent.frame(), win.frame(), title).neck,
          direction,
          position,
        );
        if (!played) position(1);
      } finally {
        sliding = false;
      }
    };
    return {
      async appear() {
        update();
        if (parent) await slide("restore");
        else if (windowEffects().hostsEnabled())
          await windowEffects().reveal([frameSystem(win).frameId()]);
      },
      dispose,
      setVisible: (visible) => dim.hidden(!visible),
      async dismiss(hide) {
        await slide("minimize");
        if (disposed) return false;
        const receipt = hide();
        if (!receipt?.current() || receipt.visible) return false;
        dispose();
        return true;
      },
    };
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Transient presentation rollback failed");
    }
    throw error;
  }
}

/** Shared lifetime, dismissal and ownership policy for both host realizations. */
export async function presentTransientWindow(
  win: Window,
  request: NormalWindowPresentationRequest,
  dependencies: DesktopWindowMountDependencies,
): Promise<void> {
  const parent = request.sheet;
  const { environment, windowSystem, root } = dependencies;
  if (parent && !windowSystem.registration(parent)?.current())
    throw new Error("Sheet parent is not mounted");
  const presentation: WindowPresentationRequest = {
    modal: request.modal,
    sheet: parent,
    fillWorkingArea:
      widgetKernel(windowFrameNode(win)).state.content.windowFrame?.mobile === true &&
      request.dialog !== "floating",
    dismiss: () => dismissDialog(win),
  };
  const peer =
    root.presentWindow?.(win, presentation) ??
    retainedPresentation(win, presentation, dependencies);
  let disposed = false;
  let closing: Promise<void> | null = null;
  let releaseInput = () => {};
  let stopParent = () => {};
  let stopVisibility = () => {};
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const stop of [stopParent, stopVisibility, peer.dispose, releaseInput]) {
      try {
        stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Transient window disposal failed");
  };
  win.own(dispose);
  const kind = parent ? "sheet" : "modal";
  const teardown = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      if (disposed) return;
      let accepted: boolean;
      try {
        accepted = await peer.dismiss(() => {
          if (win.lifecycle !== "mounted") return null;
          const receipt = frameSystem(win).applyFrameState({ visible: false, active: false });
          if (receipt.current()) frameSystem(win).selectInputLead(false);
          return { current: receipt.current, visible: receipt.state.visible };
        });
      } catch (error) {
        const failures = [error];
        for (const cleanup of [dispose, () => win.dispose()]) {
          try {
            cleanup();
          } catch (failure) {
            failures.push(failure);
          }
        }
        if (failures.length > 1) throw new AggregateError(failures, "Transient dismissal failed");
        throw error;
      }
      if (!accepted) {
        restorePresentationTeardown(win, kind, teardown);
        throw new Error("Transient dismissal was superseded");
      }
      try {
        dispose();
      } finally {
        win.dispose();
      }
    })().finally(() => {
      closing = null;
    });
    return closing;
  };
  try {
    releaseInput = windowSystem.presentTransient(win, parent);
    if (disposed) {
      releaseInput();
      throw new Error("Transient window retired during input admission");
    }
    stopParent = parent
      ? windowSystem.registration(parent)!.onTerminal(() => {
          try {
            dismissDialog(win);
          } finally {
            win.dispose();
          }
        })
      : () => {};
    setPresentationTeardown(win, kind, teardown);
    await environment.services.fonts.ready(["ui", "mono", "display"]);
    if (parent && (parent.lifecycle !== "mounted" || parent.isClosed()))
      throw new SheetOwnerRetired(parent);
    if (win.lifecycle !== "mounted") throw new Error("Transient window retired during mount");
    frameSystem(win).reveal(!!parent);
    await peer.appear();
    if (parent && !disposed)
      stopVisibility = effect(() => {
        parent.isSuspended();
        const state = frameSystem(parent).frameState();
        const visible = state.visible && !state.closed && !state.minimized && !state.offDesktop;
        untrack(() => {
          if (disposed || win.lifecycle !== "mounted") return;
          frameSystem(win).applyFrameState({
            visible,
            minimized: state.minimized,
            offDesktop: state.offDesktop,
          });
          peer.setVisible?.(visible);
        });
      });
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Transient window rollback failed");
    }
    throw error;
  }
}
