import { createBrowserDesktopInput } from "./dom/browser-desktop-input.ts";
import { bindBrowserDisplay } from "./dom/browser-display.ts";
import { createDocumentUiEnvironment } from "./dom/dom-ui-environment.ts";
import { adoptShellRendererStyles } from "./dom/shell-styles.ts";
import type { UiEnvironment } from "../ui-environment.ts";
import { installDomWindowEffects } from "./dom/dom-window-effects.ts";
import { hostsEnabled, installDesktopHost, setHostedTaskbarDock } from "./dom/compositor.ts";
import { notifyDesktopHostLayoutChanged } from "./dom/desktop-bootstrap.ts";
import { registerTaskbarPlacement } from "../taskbar-placement.ts";
import { registerWindowPreviews } from "./window-preview.ts";
import { BrowserKeyboardComposition } from "./browser-keyboard-composition.ts";
import { createBrowserCanvasKitLoader, type CanvasKitLoader } from "./dom/canvas-presentation.ts";
import { desktopRoot } from "./dom/window.ts";
import { createDomWindowRoot, type DomWindowComposition } from "./dom/desktop-window-root.ts";
import { createDomDesktopCapture } from "./dom/desktop-capture.ts";
import { domDesktopProbe } from "./dom/dom-renderer.ts";
import type { DesktopProbe } from "../desktop-probe.ts";
import { decodeDesktopPng } from "./dom/desktop-image.ts";
import { installHeldText } from "./dom/held-text.ts";

/** Browser-owned rendering/input realization; shared runtime owns viewport policy binding. */
export function bootstrapDomUi(): {
  environment: UiEnvironment;
  input: ReturnType<typeof createBrowserDesktopInput>;
  keyboard: BrowserKeyboardComposition;
  capture: ReturnType<typeof createDomDesktopCapture>;
  probe: DesktopProbe;
  imageDecoder: { decode: typeof decodeDesktopPng };
  loadCanvasKit: CanvasKitLoader;
  scrollY(this: void): number;
  /** The DOM window root, given the window system's side of it. */
  windowRoot(composition: DomWindowComposition): ReturnType<typeof createDomWindowRoot>;
  /** The page's font-ready batch has run: windows mounted before it appear. */
  revealWindows(this: void): void;
  /** The DOM renderer's steps as the desktop comes up. */
  desktop: { shellMounted(): void; desktopLaidOut(): void };
  dispose(): void;
} {
  adoptShellRendererStyles();
  const restoreWindowEffects = installDomWindowEffects();
  // Taskbar previews mirror a window only through the html-in-canvas hosts.
  const unregisterPreviews = registerWindowPreviews(hostsEnabled);
  // The compositor lifts the taskbar into a host of its own when hosts are on.
  const unregisterTaskbar = registerTaskbarPlacement({
    ownsFrame: hostsEnabled,
    place: setHostedTaskbarDock,
  });
  let keyboard: BrowserKeyboardComposition | null = null;
  let environment: UiEnvironment;
  let unbindDisplay: (() => void) | null = null;
  try {
    unbindDisplay = bindBrowserDisplay();
    keyboard = new BrowserKeyboardComposition(window);
    environment = createDocumentUiEnvironment(keyboard);
  } catch (error) {
    const failures: unknown[] = [error];
    try {
      unbindDisplay?.();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    if (keyboard) {
      try {
        keyboard.dispose();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    try {
      restoreWindowEffects();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    unregisterPreviews();
    unregisterTaskbar();
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "DOM UI bootstrap construction failed");
  }
  const keyboardOwner = keyboard;
  const stopHeldText = installHeldText(
    window,
    () => keyboardOwner.holdsEveryKey(),
    () => keyboardOwner.hasOpenMenu(),
  );
  const loadCanvasKit = createBrowserCanvasKitLoader(document);
  let revealWindows!: () => void;
  const windowsRevealable = new Promise<void>((resolve) => (revealWindows = resolve));
  return {
    environment,
    input: createBrowserDesktopInput(document),
    keyboard: keyboardOwner,
    capture: createDomDesktopCapture(),
    probe: { at: domDesktopProbe },
    imageDecoder: { decode: decodeDesktopPng },
    loadCanvasKit,
    scrollY: () => window.scrollY,
    windowRoot: (composition) =>
      createDomWindowRoot(environment, {
        ...composition,
        desktopRoot,
        loadCanvasKit,
        revealReady: () => windowsRevealable,
      }),
    revealWindows: () => {
      revealWindows();
    },
    desktop: {
      // Permanent html-in-canvas hosts (desktop + nested window canvases +
      // the taskbar) when the flag is on and the browser supports nesting.
      // The bar is lifted into the screen host so cube faces capture it with
      // the desktop. No-op otherwise.
      shellMounted: () => void installDesktopHost(),
      // Desktop icons may change yore-desktop's box: refresh absolute pins.
      desktopLaidOut: notifyDesktopHostLayoutChanged,
    },
    dispose() {
      const failures: unknown[] = [];
      stopHeldText();
      try {
        environment.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        keyboardOwner.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        restoreWindowEffects();
      } catch (error) {
        failures.push(error);
      }
      unregisterPreviews();
      unregisterTaskbar();
      unbindDisplay();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "DOM UI bootstrap disposal failed");
    },
  };
}
