// window-system.ts — the window system's half of a Window (`windowSystem`),
// for sdk/system, shell and tests: what a Window keeps from programs. It is
// here, outside internal/widgets/, so the composition root reaches it
// without importing a widget implementation module.

export { windowSystem, type WindowPresentationKind, type WindowSystem } from "./widgets/window.ts";
