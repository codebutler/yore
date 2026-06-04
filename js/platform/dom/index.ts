// THE single entry point that provides the DOM platform to the host.
//
// This file assembles every DOM implementation under js/platform/dom/ (renderer,
// dialog, menu, visual, overlay, windowing today; input as it migrates in) into
// one Platform object and registers it. Boot calls provideDomPlatform() once
// before mounting anything; a canvas/native build calls its sibling provider
// (js/platform/<target>/index.ts) instead — that one call is the whole swap.
// HOST realm (DOM allowed).
import { realize, mountWidget, mountInBody } from "./renderer/renderer.ts";
import { mountWindowHost } from "./renderer/mount-window-host.ts";
import { openDialog } from "./dialog/dialog-host.tsx";
import { openMenuAt } from "./dialog/menu-host.tsx";
import { startVisual, stopVisual, currentVisualId } from "./surfaces/visual-manager.ts";
import { viewportSize, onViewportResize } from "./input/viewport-engine.ts";
import { beginDrag, beginMarquee } from "./input/pointer-engine.ts";
import {
  installKeyboardBroker, pushHandler, pushWindowHandler,
  hasActiveWindow, isTextInput, removeWindowHandler,
} from "./input/keyboard-engine.ts";
import { projectEvent, projectDragPayload, makeDrawSurface } from "./projection/index.ts";
import * as windowing from "./windowing/windows.ts";
import { setActivePlatform, type Platform } from "/js/platform/contract/index.ts";

/**
 * The DOM target's assembled platform. Grows as subsystems migrate into
 * js/platform/dom/ and are bound here against their platform/contract interfaces.
 */
const domPlatform: Platform = {
  renderer: { realize, mountWidget, mountInBody, mountWindowHost },
  dialog: { openDialog },
  menu: { openMenuAt },
  visual: { startVisual, stopVisual, currentVisualId },
  input: {
    viewportSize, onViewportResize,
    beginDrag, beginMarquee,
    installKeyboardBroker, pushHandler, pushWindowHandler,
    hasActiveWindow, isTextInput, removeWindowHandler,
  },
  projection: { event: projectEvent, dragPayload: projectDragPayload, drawSurface: makeDrawSurface },
  windowing,
};

/** Provide the DOM platform to the host — the single injection point boot wires. */
export function provideDomPlatform(): void {
  setActivePlatform(domPlatform);
}
