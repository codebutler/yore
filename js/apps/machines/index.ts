// index.ts — Machines lifecycle only. All orchestration (window mounting,
// backend booting, IndexedDB persistence, the gallery sheet) lives in
// dom-host.js (DOM-owning, exempt from the no-DOM gate — see
// tsconfig.nodom.json); this file is a thin `create()` factory matching the
// standard app-registry contract.

import { createMachines } from "./dom-host.js";

export function create() {
  return createMachines();
}
