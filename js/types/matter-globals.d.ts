// Type-only declaration for the vendored Matter.js UMD global (loaded via
// <script> per CLAUDE.md's "third-party JS goes in as a script global"
// convention — see js/apps/snow/). Only the subset Snow actually calls.
//
// Split out of js/types/globals.d.ts (#627) so a DOM-free consumer (a
// tsconfig.nodom.json app, e.g. js/apps/snow/index.ts) can pull in JUST this
// ambient global without also pulling in globals.d.ts's Window/HTMLElement
// augmentations — those declare a FRESH (and much narrower) global
// `HTMLElement`/`Window` type when compiled without the "dom" lib (nothing
// to merge into), which then poisons every other nodom app's inferred
// HTMLElement-shaped values project-wide. This file has no such DOM
// entanglement — every shape below is plain data/function types — so it's
// safe to include in both tsconfig.drivers.json (real "dom" lib) and
// tsconfig.nodom.json (no "dom" lib) without divergence.
//
// BOTH registrations are load-bearing — do NOT "clean up" the drivers one
// (#877 item 1 tried; it turned tsc -p tsconfig.drivers.json red with ~19
// TS2304/TS2552 "Cannot find name 'Matter'" errors, PR #883). No DRIVER
// names `Matter`, but the drivers unit is not just drivers: every driver
// reaches js/app-registry.ts (e.g. burst-window.ts → js/vfs/index.ts →
// app-registry.ts), which statically imports EVERY app manifest, and each
// manifest's `module: () => import("./index.ts")` thunk is a literal dynamic
// import — so TypeScript pulls the whole app tree, js/apps/snow/index.ts
// included, into that compilation unit. A standalone `files` list still has
// to declare the ambient globals its transitive closure needs.
interface MatterVector {
  x: number;
  y: number;
}
interface MatterBody {
  position: MatterVector;
  [key: string]: unknown;
}
interface MatterWorld {
  [key: string]: unknown;
}
interface MatterEngine {
  world: MatterWorld;
}
interface MatterGlobal {
  Bodies: {
    rectangle(
      x: number,
      y: number,
      width: number,
      height: number,
      options?: Record<string, unknown>,
    ): MatterBody;
  };
  Engine: {
    create(options?: Record<string, unknown>): MatterEngine;
    update(engine: MatterEngine, delta?: number): void;
  };
  Composite: {
    add(world: MatterWorld, body: MatterBody): void;
    remove(world: MatterWorld, body: MatterBody): void;
  };
  Body: {
    setPosition(body: MatterBody, position: MatterVector): void;
    setVelocity(body: MatterBody, velocity: MatterVector): void;
  };
}
declare const Matter: MatterGlobal;
