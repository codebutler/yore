// reactive.ts — TypeScript's helpers for building widgets from signals:
// `bindWidget` (one child rebuilt as its signals change) and `bindKeyed`
// (children kept by key). Each takes a callback that builds a widget, which a
// Wren program cannot hand the host in time; a Wren program writes the same
// with `std/signal`'s `Signal.effect` and a widget's generated `each`. So
// this module is not a Wren service, and toolkit.ts does not export it (as
// sdk/gui/desktop.ts and canvas-surface.ts).

export { bindWidget } from "./internal/bind-widget.ts";
export { bindKeyed } from "./internal/bind-keyed.ts";
