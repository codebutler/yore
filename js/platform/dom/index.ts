// The DOM platform target — the concrete implementation of js/platform/contract
// for the browser/DOM host. As each subsystem migrates here it is bound into the
// platform surface below and type-checked against its contract; boot wires the
// active platform from this module (a future canvas/native target is a sibling
// js/platform/<target>/ exporting the same surface).
//
// HOST realm (DOM allowed). Today this re-exports the renderer; the windowing /
// input / surfaces / dialog mechanics migrate in here in subsequent phases.
import { realize, mountWidget, mountInBody } from "./renderer/renderer.ts";
import type { Renderer } from "/js/platform/contract/renderer.ts";

/**
 * The DOM target's renderer, conforming to the platform `Renderer` contract.
 * This binding is the registration surface — boot wires it (and the future
 * platform-mechanics bindings) as the active platform.
 */
export const renderer: Renderer = { realize, mountWidget, mountInBody };
