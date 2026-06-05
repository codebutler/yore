// THE single entry point that provides the DOM platform to the host.
//
// This file assembles the DOM renderer + the host-I/O sources (pointer /
// keyboard / viewport) into one Platform object and registers it. (Menus/
// dialogs/toasts/the WM are NOT platform services — each is agnostic js/runtime
// policy over renderer.mountInBody + the sources here.) Boot calls
// provideDomPlatform() once before mounting anything; a canvas/native build
// calls its sibling provider (js/platform/<target>/index.ts) instead — that one
// call is the whole swap. HOST realm (DOM allowed).
import { mountInBody, mountChrome } from "./renderer/renderer.ts";
import { mountWindowHost } from "./renderer/mount-window-host.ts";
import { startVisual, stopVisual, currentVisualId } from "./surfaces/visual-manager.ts";
import { viewportSize, onViewportResize } from "./input/viewport-engine.ts";
import { beginDrag } from "./input/pointer-engine.ts";
import { onKeyDown, isTextInput } from "./input/keyboard-engine.ts";
import { installDragBridge, unregister, _resetForTest } from "./windowing/windows.ts";
import { setActivePlatform, type Platform } from "/js/platform/contract.ts";

/**
 * The DOM target's assembled platform: the renderer + the pointer / keyboard /
 * viewport host-I/O sources. The titlebar-drag hit-test (installDragBridge /
 * unregister) rides the pointer source — it reads the DOM-private window
 * registry; the WM POLICY that consumes it is agnostic (js/runtime).
 */
const domPlatform: Platform = {
  renderer: { mountInBody, mountChrome, mountWindowHost, startVisual, stopVisual, currentVisualId },
  pointer: { beginDrag, installDragBridge, unregister, _resetForTest },
  keyboard: { onKeyDown, isTextInput },
  viewport: { size: viewportSize, onResize: onViewportResize },
};

/** Provide the DOM platform to the host — the single injection point boot wires. */
export function provideDomPlatform(): void {
  setActivePlatform(domPlatform);
}
