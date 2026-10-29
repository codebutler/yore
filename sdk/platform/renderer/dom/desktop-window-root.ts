import type { UiEnvironment, UiMount } from "../../ui-environment.ts";
import type { CanvasKitLoader } from "./canvas-presentation.ts";
import type { desktopRoot, WindowHandle } from "./window.ts";
import {
  createModalHost,
  modalHostElement,
  hostModal,
  attachSheet,
  type ModalHost,
} from "./dialog-host.ts";
import type {
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "../transient-presentation-contract.ts";
import { registerWindowFrameDetachBridge } from "./window-frame-renderer.ts";
import { hostsEnabled, wrapWindow } from "./compositor.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetId, WidgetRenderer } from "../types.ts";

export interface BrowserWindowPresentation {
  readonly desktopRoot: () => ReturnType<typeof desktopRoot>;
  readonly loadCanvasKit: CanvasKitLoader;
  /** Settles when windows may appear (the page's font-ready batch). */
  readonly revealReady: () => Promise<void>;
}

/** What the window system hands the DOM root: its answers to the renderer's
 *  frame callbacks, and how a mounted frame joins it. */
export interface DomWindowComposition {
  register(win: Window, frame: WindowHandle): void;
  /** The window system registered `win`; bind its DOM frame's observers. */
  attach(win: Window, frame: WindowHandle): void;
  // The window system's half of a Window (its frame identity, geometry and
  // mount) is not program API; the composition hands it in.
  mount<TTarget, TTree>(
    win: Window,
    renderer: WidgetRenderer<TTarget, TTree>,
    root: TTarget,
    environment: UiEnvironment,
  ): UiMount;
  frameId(win: Window): WidgetId;
  policy: DomDesktopPolicy;
}

/** The desktop policy the DOM renderer's frame callbacks reach. The window
 *  system supplies it; this root installs it as the renderer's bridges. */
export interface DomDesktopPolicy {
  /** A frame is about to leave the document. */
  detach(frame: WindowHandle): void;
}

/** DOM destinations and effects; the composition supplies semantic registration. */
export function createDomWindowRoot(
  environment: UiEnvironment,
  presentation: BrowserWindowPresentation & DomWindowComposition,
) {
  const { policy } = presentation;
  registerWindowFrameDetachBridge((frame) => policy.detach(frame));
  const modals = new WeakMap<Window, ModalHost>();
  // A sheet belongs to its parent's presentation layer. Keep the destination
  // through nested sheets so a child of a screen modal cannot fall behind the
  // modal host's body-level stacking context.
  const modalDestinations = new WeakMap<Window, ModalHost>();
  const frames = new WeakMap<Window, WindowHandle>();
  return {
    revealReady: presentation.revealReady,
    attachWindow(win: Window) {
      const frame = frames.get(win);
      if (!frame) throw new Error("Window DOM peer is not mounted");
      presentation.attach(win, frame);
    },
    async mountWindow(
      win: Window,
      manifest?: { readonly modal?: boolean; readonly sheet?: Window | null },
    ) {
      const { DomWidgetRenderer } = await import("./dom-renderer.ts");
      if (environment.disposed) throw new Error("Desktop environment is disposed");
      const modal = manifest?.modal ? createModalHost() : null;
      const destination =
        modal ?? (manifest?.sheet && modalDestinations.get(manifest.sheet)) ?? null;
      if (modal) modals.set(win, modal);
      if (destination) modalDestinations.set(win, destination);
      win.own(() => modalDestinations.delete(win));
      if (modal)
        win.own(() => {
          modals.delete(win);
          modalHostElement(modal).remove();
        });
      const renderer = new DomWidgetRenderer(
        undefined,
        "broker",
        environment.services.preferences,
        presentation.loadCanvasKit,
      );
      const mounted = environment.ownMount(
        win,
        presentation.mount(win, renderer, destination ?? presentation.desktopRoot(), environment),
      );
      const frame = renderer.applicationWindow(presentation.frameId(win));
      frames.set(win, frame);
      win.own(() => frames.delete(win));
      presentation.register(win, frame);
      frame.onDisconnect(() => mounted.dispose());
      // Disposing the semantic Window takes its frame off the desktop, as it
      // does on every renderer. After the dispose returns: the removal's
      // disconnect observers must not re-enter a tree that is still disposing.
      win.own(() =>
        queueMicrotask(() => {
          if (frame.isConnected()) frame.remove();
        }),
      );
      if (!destination && hostsEnabled()) wrapWindow(frame);
      return mounted;
    },
    /** Realize a modal's or sheet's backdrop and animation; the shared
     *  presentation policy decides everything else. */
    presentWindow(win: Window, request: WindowPresentationRequest): WindowPresentationPeer {
      const frame = frames.get(win);
      if (!frame) throw new Error("Window DOM peer is not mounted");
      const nativeFrame = frame._platformElement();
      let priorInert: boolean | null = null;
      const setInputBlocked = (blocked: boolean) => {
        if (blocked) {
          if (priorInert === null) priorInert = nativeFrame.inert;
          nativeFrame.inert = true;
        } else if (priorInert !== null) {
          nativeFrame.inert = priorInert;
          priorInert = null;
        }
      };
      if (request.modal) {
        const modal = modals.get(win);
        if (!modal) throw new Error("Modal destination is not mounted");
        const backdrop = hostModal(frame, modal, { onDismiss: request.dismiss });
        return {
          backdrop: backdrop.place,
          appear() {},
          setInputBlocked,
          async dismiss(hide) {
            const receipt = hide();
            if (!receipt?.current() || receipt.visible) return false;
            backdrop.close();
            await backdrop.closed;
            return true;
          },
          dispose: backdrop.dispose,
        };
      }
      const parent = request.sheet && frames.get(request.sheet);
      if (!parent || !request.sheet) throw new Error("Sheet parent DOM peer is not mounted");
      const sheet = attachSheet(frame, parent, {
        onDismiss: request.dismiss,
        genie: () => request.genie(),
        visibleCurrent: () => win.lifecycle === "mounted" && win.isVisible(),
      });
      return { ...sheet, setInputBlocked };
    },
  };
}
