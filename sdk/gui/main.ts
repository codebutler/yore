// main.ts — bootstrap: pick a concrete Host and mount the app.
//
// The app (calc.ts) is host-agnostic; this is the only place that commits
// to a transport. Swapping DomHost for a WorkerHost / RealmHost / WasmHost
// here would move the entire calculator behind that boundary unchanged.

import { DomHost } from "./dom-host.js";
import { mountCalc } from "./calc.js";

const mount = document.getElementById("app");
if (mount instanceof HTMLElement) {
  mountCalc(new DomHost(mount, (title) => (document.title = title)));
}
