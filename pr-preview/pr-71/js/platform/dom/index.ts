// THE single entry point that provides the DOM platform to the host.
//
// This file assembles every DOM implementation under js/platform/dom/ (renderer,
// visual, windowing, input today) into one Platform object and registers it.
// (Menus/dialogs/toasts are NOT platform services — each is agnostic js/runtime
// policy over renderer.mountInBody.) Boot calls provideDomPlatform() once
// before mounting anything; a canvas/native build calls its sibling provider
// (js/platform/<target>/index.ts) instead — that one call is the whole swap.
// HOST realm (DOM allowed).
import { mountWidget, mountInBody, mountChrome } from "./renderer/renderer.ts";
import { mountWindowHost } from "./renderer/mount-window-host.ts";
import { startVisual, stopVisual, currentVisualId } from "./surfaces/visual-manager.ts";
import { viewportSize, onViewportResize } from "./input/viewport-engine.ts";
import { beginDrag, beginMarquee } from "./input/pointer-engine.ts";
import { onKeyDown, isTextInput } from "./input/keyboard-engine.ts";
import * as windowing from "./windowing/windows.ts";
import { setActivePlatform, type Platform } from "/js/platform/contract/index.ts";

/**
 * The DOM target's assembled platform. Grows as subsystems migrate into
 * js/platform/dom/ and are bound here against their platform/contract interfaces.
 */
const domPlatform: Platform = {
  renderer: { mountWidget, mountInBody, mountChrome, mountWindowHost, startVisual, stopVisual, currentVisualId },
  input: {
    viewportSize, onViewportResize,
    beginDrag, beginMarquee,
    onKeyDown, isTextInput,
  },
  windowing,
};

/** Provide the DOM platform to the host — the single injection point boot wires. */
export function provideDomPlatform(): void {
  setActivePlatform(domPlatform);
}
