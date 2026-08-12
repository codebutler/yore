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
// entanglement — every shape below is plain data/function types.
//
// It is therefore registered ONLY in tsconfig.nodom.json, the one unit that
// actually needs it (js/apps/snow/index.ts is the sole `Matter` consumer).
// It used to be listed in tsconfig.drivers.json as well, which put a
// DOM-free declaration file on that unit's DOM-driver ledger for no reason —
// no driver names `Matter`, so #877 dropped that second registration.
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
