// Re-export surface for js/apps/calc-van/ (and any other Van/VanX app).
//
// `van` is the default export from vanjs-core — { tags, state, derive, add,
// hydrate }. Tag-builder children that are functions or van.state instances
// produce reactive DOM bindings; auto-tracked deps are read inside the
// function.
//
// `vanX` is a namespace import from vanjs-ext — { reactive, calc, list,
// replace, … }. `reactive(plainObj)` wraps an object in a Proxy that turns
// every leaf property into an auto-tracked van.state under the hood; reads
// inside a binding subscribe, writes notify.
//
// Bundled into vendor/van/van.mjs by vendor/build.sh.

import van from "vanjs-core";
import * as vanX from "vanjs-ext";

export { van, vanX };
