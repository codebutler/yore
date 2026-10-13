// engines.ts — the toolkit's engine widgets, a Wren module of their own
// ("gui/engines") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Engines in a box: games, a web browser, a terminal, and a camera — the Toolbox's Engines group.
 *
 * `EngineSurface` runs DOOM, ClassiCube, Tux Racer or the Gecko browser;
 * `TerminalSurface` is a terminal you connect to a program with bytes;
 * `CameraSource` is the computer's camera. They are widgets like any other
 * (`gui/toolkit`'s `Widget` is their base); this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/engines" for TerminalSurface
 * var term = TerminalSurface.new()
 * ```
 *
 * @example
 * ```ts
 * import { TerminalSurface } from "../../sdk/gui/toolkit.ts";
 * const term = new TerminalSurface();
 * ```
 *
 * @wren-service
 */
export {
  EngineSurface,
  type EngineSurfaceBusySample,
  type EngineSurfaceLocationSample,
} from "./internal/widgets/engine-surface.ts";
export type {
  EngineFile,
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
} from "../platform/renderer/engine-surface-contract.ts";
export {
  TerminalSurface,
  type TerminalKey,
  type TerminalKeySample,
  type TerminalMark,
  type TerminalNotification,
  type TerminalSurfaceOptions,
  type TerminalSurfaceSize,
  type TerminalSurfaceReady,
  type TerminalViewport,
  type TerminalSearchResult,
} from "./internal/widgets/terminal-surface.ts";
export { CameraSource } from "./internal/widgets/camera-source.ts";
export type { CameraConstraints } from "../platform/renderer/camera-source-contract.ts";
