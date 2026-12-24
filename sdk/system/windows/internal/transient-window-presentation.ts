// The one modal and sheet policy, for every renderer and host.
//
// Shared here: where a modal or sheet goes, how its parent moves to make room
// and moves back, the backdrop's rect and z, Escape on a screen modal, input
// admission (DesktopWindowSystem.presentTransient) and focus going back where
// it was. A host realizes only the backdrop and the animation, through a
// WindowPresentationPeer: the DOM renderer's dialog host, or the retained
// Surface + window-effects peer below that every other host uses.

import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { systemLayer } from "../../../gui/internal/system-layer.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { captureFocus, restoreFocus } from "../../../gui/internal/focus-restore.ts";
import { closeAllMenus } from "../../../gui/internal/menu-engine.ts";
import { windowEffects } from "../../../platform/renderer/window-effects.ts";
import { SheetOwnerRetired } from "./window-presentation-contract.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import { effect, untrack } from "../../../std/signal.ts";
import { Surface, rgbColor, foregroundColor, type Window } from "../../../gui/toolkit.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { windowTitlebarHeight } from "../../../gui/internal/window-frame/application-window.ts";
import {
  modalFrameLayout,
  MODAL_BACKDROP_FADE_MS,
  MODAL_BACKDROP_OPACITY,
  SHEET_DIM_FADE_MS,
  SHEET_DIM_OPACITY,
} from "../../../platform/renderer/dialog-layout.ts";
import {
  sheetGlueRects,
  sheetLayout,
  SHEET_SLIDE_MS,
} from "../../../platform/renderer/sheet-layout.ts";
import { windowFramePartPresentation } from "../../../platform/renderer/window-frame-contract.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { readPersistentValue } from "../../../platform/renderer/persistent-storage.ts";
import type {
  SheetMotion,
  TransientBackdropRect,
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "./window-presentation-contract.ts";
import type { NormalWindowPresentationRequest } from "./semantic-window-mounts.ts";
import type { DesktopWindowMountDependencies } from "./browser-window-mounts.ts";
import { workingArea } from "./index.ts";
import { WINDOW_Z } from "./window-system-constants.ts";
import { windowAnimationState } from "./window-state.ts";
import {
  restorePresentationTeardown,
  setPresentationTeardown,
  sheetSlots,
} from "./window-presentation-state.ts";

/** Arrival gets out of the way fast, then settles. Departure is its time
 * reverse, or the parent lurches home while the sheet is still large. */
const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;
const easeInCubic = (t: number): number => t * t * t;

type Point = { readonly left: number; readonly top: number };

function sameBackdrop(a: TransientBackdropRect | null, b: TransientBackdropRect): boolean {
  return (
    !!a &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height &&
    a.zIndex === b.zIndex
  );
}

function titlebarHeight(win: Window): number {
  const frame = widgetKernel(windowFrameNode(win)).state.content.windowFrame;
  if (!frame) throw new Error("Window presentation requires a window frame");
  // Paper shows its titlebar only while it is active.
  const { hidden } = windowFramePartPresentation(
    frame,
    { active: win.isActive() },
    "window-titlebar",
  );
  if (hidden) return 0;
  return windowTitlebarHeight(frame) || (windowAnimationState(win).client?.titlebar ?? 0);
}

interface TransientGeometry {
  /** Place everything for the current frames. */
  update(): void;
  /** The parent's arrival or departure move (null for a screen modal). */
  motion(direction: "restore" | "minimize"): SheetMotion | null;
  /** The arrival has been handed to the host: later size changes slide. */
  appeared(): void;
  /** A departure was superseded: the sheet follows its parent again. */
  stayed(): void;
  dispose(): void;
}

/**
 * Geometry and z for one transient. A sheet hangs from its parent's
 * titlebar and follows the parent every frame. When the pair does not fit
 * the working area the parent moves (computed from where it was before the
 * sheet) and moves back when the sheet closes — unless it is maximized or
 * the user has moved it since. A screen modal is centred in the working area
 * (or fills it on a phone). The backdrop sits in the z slot the window
 * system left: between a parent and its sheet, or just below a modal.
 */
function transientGeometry(
  win: Window,
  parent: Window | null,
  fillWorkingArea: boolean,
  environment: UiEnvironment,
  peer: WindowPresentationPeer,
  dismiss: () => void,
): TransientGeometry {
  const { scheduler, geometry, preferences } = environment.services;
  // Where the parent is: the place its sheet hangs from. A frame that grows a
  // titlebar upwards (paper that becomes active) has not moved.
  const place = (of: Window): Point => {
    const { left, top } = of.frame();
    return { left, top: top + titlebarHeight(of) };
  };
  const original: Point | null = parent ? place(parent) : null;
  let target: Point | null = null;
  const currentTarget = () => target;
  let placedFor = { width: 0, height: 0 };
  let movedByUser = false;
  let appeared = false;
  // Departing: only the departure's motion places the pair now.
  let leaving = false;
  let disposed = false;
  const isDisposed = () => disposed;
  let updating = false;
  let backdrop: TransientBackdropRect | null = null;
  // The move in progress: a newer one retires it.
  let active: { readonly token: object; sliding: boolean } | null = null;
  let stopSlide: (() => void) | null = null;
  const stops: Array<() => void> = [];

  const live = () =>
    !isDisposed() && win.lifecycle === "mounted" && (!parent || parent.lifecycle === "mounted");
  const movable = () => !!parent && !movedByUser && !parent.isMaximized();
  const showBackdrop = (rect: TransientBackdropRect) => {
    if (sameBackdrop(backdrop, rect)) return;
    backdrop = rect;
    peer.backdrop(rect);
  };
  const glue = (size: { width: number; height: number } = win.frame()) => {
    if (!parent) return;
    const frame = parent.frame();
    const title = titlebarHeight(parent);
    const current = win.frame();
    const { sheet } = sheetGlueRects(frame, size, title);
    if (current.left !== sheet.left || current.top !== sheet.top)
      win.setGeometry({ left: sheet.left, top: sheet.top });
    showBackdrop({
      left: frame.left,
      top: frame.top + title,
      width: frame.width,
      height: Math.max(0, frame.height - title),
      zIndex: (frameSystem(parent).authoredGeometry().zIndex ?? WINDOW_Z.windowBase) + 1,
    });
  };
  const moveParent = (to: Point) => {
    if (!parent) throw new Error("Sheet motion requires a parent window");
    const frame = parent.frame();
    const top = to.top - titlebarHeight(parent);
    if (frame.left !== to.left || frame.top !== top) parent.setGeometry({ left: to.left, top });
  };
  const atTarget = () => {
    if (!parent || !target) return false;
    const now = place(parent);
    return Math.abs(now.left - target.left) < 1 && Math.abs(now.top - target.top) < 1;
  };

  const motion = (direction: "restore" | "minimize"): SheetMotion | null => {
    if (!parent || !original) return null;
    // Decided before the move in progress is stopped: a parent still sliding
    // out goes back too.
    const back: Point | null =
      direction === "minimize" && movable() && target && (active !== null || atTarget())
        ? original
        : null;
    // Arriving follows the live target: the sheet may only now have a size.
    const destination = () => (direction === "restore" ? target : back);
    // A leaving sheet keeps the size it had: hidden, it may measure 0.
    const size = direction === "minimize" ? win.frame() : null;
    if (direction === "minimize") leaving = true;
    stopSlide?.();
    stopSlide = null;
    const from = place(parent);
    const token = {};
    const record = { token, sliding: false };
    active = record;
    const current = () => active === record && live();
    const ease = direction === "restore" ? easeOutCubic : easeInCubic;
    const step = (progress: number) => {
      if (!current()) return;
      const t = ease(Math.min(1, Math.max(0, progress)));
      const to = destination();
      if (to && movable())
        moveParent({
          left: from.left + (to.left - from.left) * t,
          top: from.top + (to.top - from.top) * t,
        });
      glue(size ?? undefined);
      if (progress >= 1 && !record.sliding) active = null;
    };
    const glueRects = () =>
      sheetGlueRects(parent.frame(), size ?? win.frame(), titlebarHeight(parent));
    return {
      step,
      sheetRect: () => glueRects().sheet,
      neck: () => glueRects().neck,
      slide: () =>
        new Promise<void>((resolve) => {
          // Reduced motion: the move is made, not shown.
          if (!current() || !destination() || preferences.read().reducedMotion) {
            step(1);
            resolve();
            return;
          }
          record.sliding = true;
          let started: number | null = null;
          let cancel = () => {};
          const end = () => {
            record.sliding = false;
            if (active === record) active = null;
            if (stopSlide === stop) stopSlide = null;
            resolve();
          };
          const stop = () => {
            cancel();
            end();
          };
          stopSlide = stop;
          const frame = (now: number) => {
            if (!current()) {
              end();
              return;
            }
            started ??= now;
            const progress = Math.min(1, (now - started) / SHEET_SLIDE_MS);
            record.sliding = progress < 1;
            step(progress);
            if (progress < 1) cancel = scheduler.frame(frame);
            else end();
          };
          cancel = scheduler.frame(frame);
        }),
    };
  };

  const update = () => {
    if (isDisposed() || updating || win.lifecycle !== "mounted") return;
    updating = true;
    try {
      if (parent) {
        if (parent.lifecycle !== "mounted") {
          dismiss();
          return;
        }
        if (leaving) return;
        const size = win.frame();
        if (
          original &&
          size.width &&
          size.height &&
          (Math.abs(size.width - placedFor.width) >= 0.5 ||
            Math.abs(size.height - placedFor.height) >= 0.5)
        ) {
          placedFor = { width: size.width, height: size.height };
          const frame = parent.frame();
          const area = workingArea(frame);
          const title = titlebarHeight(parent);
          const layout = sheetLayout(
            {
              left: original.left,
              top: original.top - title,
              width: frame.width,
              height: frame.height,
            },
            size,
            area,
            title,
          );
          const parentTop = layout.parentTop + title;
          // An area with no size (no viewport yet) says nothing about fit.
          const known = area.right > area.left && area.bottom > area.top;
          const next =
            known &&
            movable() &&
            (layout.parentLeft !== original.left || parentTop !== original.top)
              ? { left: layout.parentLeft, top: parentTop }
              : null;
          // A target, once set, stays until the sheet leaves: a sheet that
          // shrinks so the pair would now fit leaves the parent where it is,
          // and its departure still takes the parent home.
          if (next && (next.left !== currentTarget()?.left || next.top !== currentTarget()?.top)) {
            target = next;
            // A sheet that grows after it arrived slides the parent again.
            if (appeared && active === null) {
              const arrival = motion("restore");
              if (!arrival) throw new Error("Sheet arrival requires a parent window");
              void arrival.slide();
            }
          }
        }
        glue();
      } else {
        const layout = modalFrameLayout(workingArea(), win.frame(), fillWorkingArea);
        const frame = win.frame();
        if (
          frame.left !== layout.left ||
          frame.top !== layout.top ||
          (layout.width !== undefined && frame.width !== layout.width) ||
          (layout.height !== undefined && frame.height !== layout.height)
        )
          win.setGeometry(layout);
        const size = geometry.read();
        showBackdrop({
          left: 0,
          top: 0,
          width: size.width,
          height: size.height,
          zIndex: (frameSystem(win).authoredGeometry().zIndex ?? WINDOW_Z.dialog + 1) - 1,
        });
      }
    } finally {
      updating = false;
    }
  };

  stops.push(geometry.subscribe(update));
  stops.push(
    frameSystem(win).onFrameEvent((event) => {
      if (event.type === "geometry-settled") update();
    }),
  );
  if (parent) {
    stops.push(
      frameSystem(parent).onFrameEvent((event) => {
        // The user took the parent: it stays where they put it.
        if (event.type === "drag-start" || event.type === "resize-start") {
          movedByUser = true;
          stopSlide?.();
        }
      }),
    );
    // A sheet stays glued to its parent while the parent is dragged, carried
    // with its group or resized, and re-centres when its own size changes.
    let cancel = () => {};
    const pin = () => {
      if (isDisposed()) return;
      update();
      if (live()) cancel = scheduler.frame(pin);
    };
    cancel = scheduler.frame(pin);
    stops.push(() => {
      cancel();
    });
  }

  return {
    update,
    motion,
    stayed() {
      leaving = false;
      if (active && !active.sliding) active = null;
    },
    appeared() {
      appeared = true;
      // A host that played neither the genie nor the slide ended the move.
      if (active && !active.sliding) active = null;
    },
    dispose() {
      if (isDisposed()) return;
      const restore = !!parent && !!original && movable() && !!target && (!!active || atTarget());
      stopSlide?.();
      disposed = true;
      const failures: unknown[] = [];
      for (const stop of stops.splice(0).reverse()) {
        try {
          stop();
        } catch (error) {
          failures.push(error);
        }
      }
      // Retired without its departure (a forced close): put the parent back.
      try {
        if (restore && parent.lifecycle === "mounted") moveParent(original);
      } catch (error) {
        failures.push(error);
      }
      if (failures.length) throw new AggregateError(failures, "Transient geometry disposal failed");
    },
  };
}

/** The realization every host without its own dialog host uses: a retained
 * Surface backdrop and the registered window effects. */
function retainedPresentation(
  win: Window,
  request: WindowPresentationRequest,
  environment: UiEnvironment,
): WindowPresentationPeer {
  const parent = request.sheet;
  const client = parent && windowAnimationState(parent).client;
  const full = client ? 0 : parent ? SHEET_DIM_OPACITY : MODAL_BACKDROP_OPACITY;
  const fadeMs = parent ? SHEET_DIM_FADE_MS : MODAL_BACKDROP_FADE_MS;
  const dim = new Surface()
    .fixed()
    .background(parent ? foregroundColor() : rgbColor(0, 0, 0))
    .opacity(full);
  dim.onClick(request.dismiss.bind(request));
  dim.open(environment);
  // The backdrop fades in as the sheet or modal arrives and out as it leaves
  // (the DOM dialog host's timing): a declared opacity motion the renderer
  // runs, so nothing is stepped here and nothing under the dim repaints.
  dim.enter({ opacity: 0 }, fadeMs);
  const genie = async (motion: SheetMotion, direction: "minimize" | "restore") =>
    request.genie() &&
    windowEffects().hostsEnabled() &&
    (await windowEffects().sheet(
      frameSystem(win).frameId(),
      motion.neck.bind(motion),
      direction,
      motion.step.bind(motion),
    ));
  return {
    backdrop(rect) {
      systemLayer(dim, rect.zIndex).left(rect.left).top(rect.top).w(rect.width).h(rect.height);
    },
    async appear(motion) {
      if (motion) {
        if (!(await genie(motion, "restore"))) void motion.slide();
      } else if (windowEffects().hostsEnabled())
        await windowEffects().reveal([frameSystem(win).frameId()]);
    },
    async dismiss(hide, motion) {
      const faded = dim.exit({ opacity: 0 }, fadeMs);
      if (motion && !(await genie(motion, "minimize"))) await motion.slide();
      await faded;
      const receipt = hide();
      const gone = !!receipt?.current() && !receipt.visible;
      // A dismissal that did not take (the window stayed) brings its dim back.
      if (!gone) dim.opacity(full).enter({ opacity: 0 }, fadeMs);
      return gone;
    },
    setVisible: (visible) => dim.hidden(!visible),
    dispose: () => {
      dim.dispose();
    },
  };
}

/** Shared lifetime, dismissal and ownership policy for both host realizations. */
// Replacement slots (§2.6): one screen modal per window system and one sheet
// per parent window. Opening a new one dismisses the existing occupant.
const screenModalSlots = new WeakMap<object, Window>();

export async function presentTransientWindow(
  win: Window,
  request: NormalWindowPresentationRequest,
  dependencies: DesktopWindowMountDependencies,
): Promise<void> {
  const parent = request.sheet;
  const { environment, windowSystem, root } = dependencies;
  if (parent && !windowSystem.registration(parent)?.current())
    throw new Error("Sheet parent is not mounted");
  // Evict any existing dialog in the same slot (one sheet per parent; one
  // screen modal per desktop).
  const existing = parent ? sheetSlots.get(parent) : screenModalSlots.get(windowSystem);
  if (existing && existing !== win && existing.lifecycle === "mounted") {
    frameSystem(existing).pressCloseBox();
  }
  if (parent) sheetSlots.set(parent, win);
  else screenModalSlots.set(windowSystem, win);
  const releaseSlot = () => {
    if (parent) {
      if (sheetSlots.get(parent) === win) sheetSlots.delete(parent);
    } else if (screenModalSlots.get(windowSystem) === win) {
      screenModalSlots.delete(windowSystem);
    }
  };
  frameSystem(win).setPresentation(parent ? "sheet" : "modal");
  // An open menu has every key: the dialog could not be typed into.
  closeAllMenus(environment);
  // Focus goes back where it was when the transient closes. Taken first:
  // admission moves the input lead, and a host's block may blur the owner.
  let focus = captureFocus(environment);
  const presentation: WindowPresentationRequest = {
    modal: request.modal,
    sheet: parent,
    genie: () => !!parent && fxEnabled("genie"),
    dismiss: () => {
      if (win.canClose()) frameSystem(win).pressCloseBox();
    },
  };
  const fillWorkingArea =
    widgetKernel(windowFrameNode(win)).state.content.windowFrame?.mobile === true &&
    request.dialog === "resizable";
  let peer: WindowPresentationPeer;
  try {
    peer =
      root.presentWindow?.(win, presentation) ??
      retainedPresentation(win, presentation, environment);
  } catch (error) {
    releaseSlot();
    restoreFocus(focus);
    throw error;
  }
  let disposed = false;
  const isDisposed = () => disposed;
  let closing: Promise<void> | null = null;
  let geometry: TransientGeometry | null = null;
  let releaseInput = () => {};
  let resumeInput = () => {};
  let stopParent = () => {};
  let stopVisibility = () => {};
  const dispose = () => {
    if (isDisposed()) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const stop of [
      releaseSlot,
      stopParent,
      stopVisibility,
      () => geometry?.dispose(),
      peer.dispose.bind(peer),
      releaseInput,
      resumeInput,
      () => {
        restoreFocus(focus);
      },
    ]) {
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
      if (isDisposed()) return;
      const motion = geometry?.motion("minimize") ?? null;
      // The keys and focus go back as the transient starts to leave, not when
      // its departure animation ends: typing straight after Cancel or Escape
      // reaches the window underneath (the animation can run for most of a
      // second under software GL). Its own focus is kept in case the
      // dismissal is superseded and it stays.
      const own = captureFocus(environment);
      if (readPersistentValue("yore.window.presentationDebug") === "1")
        console.debug("[window-presentation] transient dismiss start", {
          window: win.name(),
          kind,
          parent: parent?.name() ?? null,
        });
      resumeInput = windowSystem.suspendTransientInput(win);
      peer.setInputBlocked?.(true);
      releaseInput();
      restoreFocus(focus);
      let accepted: boolean;
      try {
        accepted = await peer.dismiss(() => {
          if (win.lifecycle !== "mounted") return null;
          const receipt = frameSystem(win).applyFrameState({ visible: false, active: false });
          if (receipt.current()) frameSystem(win).selectInputLead(false);
          return { current: receipt.current.bind(receipt), visible: receipt.state.visible };
        }, motion);
      } catch (error) {
        const failures = [error];
        for (const cleanup of [
          dispose,
          () => {
            win.dispose();
          },
        ]) {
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
        if (readPersistentValue("yore.window.presentationDebug") === "1")
          console.debug("[window-presentation] transient dismiss superseded", {
            window: win.name(),
            kind,
          });
        geometry?.stayed();
        restorePresentationTeardown(win, kind, teardown);
        peer.setInputBlocked?.(false);
        resumeInput();
        // It stays: it takes the keys back, and what had its focus.
        if (!isDisposed() && win.lifecycle === "mounted") {
          focus = captureFocus(environment);
          releaseInput = windowSystem.presentTransient(win, parent);
          restoreFocus(own);
        }
        throw new Error("Transient dismissal was superseded");
      }
      try {
        dispose();
      } finally {
        win.dispose();
      }
      if (readPersistentValue("yore.window.presentationDebug") === "1")
        console.debug("[window-presentation] transient dismiss complete", {
          window: win.name(),
          kind,
        });
    })().finally(() => {
      closing = null;
    });
    return closing;
  };
  try {
    releaseInput = windowSystem.presentTransient(win, parent);
    if (isDisposed()) {
      releaseInput();
      throw new Error("Transient window retired during input admission");
    }
    // A transient's arrival is this presentation's (reveal + appear below).
    // A window built to mount minimized (a program's form, which a normal
    // show places before it reveals) would be measured with no box here and
    // centred on its parent's midpoint, then jump once something restored it.
    if (frameSystem(win).frameState().minimized)
      frameSystem(win).applyFrameState({ minimized: false });
    geometry = transientGeometry(
      win,
      parent,
      fillWorkingArea,
      environment,
      peer,
      presentation.dismiss.bind(presentation),
    );
    geometry.update();
    if (parent) {
      const registration = windowSystem.registration(parent);
      if (!registration) throw new SheetOwnerRetired(parent);
      stopParent = registration.onTerminal(() => {
        try {
          frameSystem(win).pressCloseBox();
        } finally {
          win.dispose();
        }
      });
    }
    setPresentationTeardown(win, kind, teardown);
    await environment.services.fonts.ready(["ui", "mono", "display"]);
    // Retired once off its desktop (a Form whose Unload runs still owns its
    // sheets).
    if (parent && !frameSystem(parent).onDesktop()) throw new SheetOwnerRetired(parent);
    if (win.lifecycle !== "mounted") throw new Error("Transient window retired during mount");
    frameSystem(win).reveal(!!parent);
    geometry.update();
    await peer.appear(geometry.motion("restore"));
    geometry.appeared();
    if (!parent) {
      // Its measured size may only settle after the first laid-out frame.
      const stop = environment.services.scheduler.frame(() => geometry?.update());
      win.own(stop);
    }
    if (parent && !isDisposed())
      stopVisibility = effect(() => {
        parent.isSuspended();
        const state = frameSystem(parent).frameState();
        const visible = state.visible && !state.closed && !state.minimized && !state.offDesktop;
        untrack(() => {
          if (isDisposed() || win.lifecycle !== "mounted") return;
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
