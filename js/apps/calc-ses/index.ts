// Calc (SES) — trusted shell that runs the toolkit calculator confined.
//
// This file runs in the normal (trusted) realm: it sets up the cb-window,
// builds a DomHost (which touches the DOM), and creates an SES Compartment
// PER WINDOW. The app's own code — sdk/gui/examples/calc.ts + toolkit.ts — is loaded
// INTO that Compartment and can't see `document`/`window`/`fetch`; it only
// receives a frozen, least-authority host facade and calls its methods.
// Because SES is same-realm, the facade crosses in with identity intact — no
// handle marshalling.
//
// Module loading uses the path sw.js's `?raw` comment anticipates: fetch the
// raw .ts source, transpile to CommonJS, and evaluate it in the Compartment
// with a host-controlled `require`. (host.ts is type-only, so it's elided —
// the runtime graph is just calc → toolkit.)

import "../../../vendor/ses/ses.mjs"; // side effect: installs the Compartment global
import { transform } from "../../../vendor/sucrase/sucrase.mjs";
import { mountWindow } from "../../app-mount.js";
import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { appWindows } from "../../app-registry.js";
import { DomHost } from "../../../sdk/gui/dom-host.ts";

const styleSheet = importCss(import.meta.url, "../calc/style.css");

// NOTE: we deliberately do NOT call lockdown(). lockdown() hardens the whole
// realm's intrinsics (irreversible, realm-wide) — a one-time boot decision, not
// something a single app should impose on the live pc desktop. A Compartment
// denies ambient authority (no document/window/fetch/timers/storage) without
// it; production SES would lockdown() once at boot for full hardening, which
// would also let us harden() the capability facade below.
const SesCompartment = /** @type {any} */ (globalThis).Compartment;

async function toCjs(url) {
  // sw.js serves `?raw` untranspiled; transpile to CJS here.
  const res = await fetch(url + "?raw");
  const src = await res.text();
  return transform(src, { transforms: ["typescript", "imports"], filePath: url }).code;
}

// Module SOURCES are launch-invariant, so cache the transpiled CJS strings
// once. The Compartment itself is built per-window (below) so each window's
// guest heap is isolated and released when that window's app quits.
let cjsSourcesPromise = null;
function loadCjsSources() {
  return (cjsSourcesPromise ||= (async () => {
    const toolkitUrl = new URL("../../../sdk/gui/toolkit.ts", import.meta.url).href;
    const calcUrl = new URL("../../../sdk/gui/examples/calc.ts", import.meta.url).href;
    const [toolkitCjs, calcCjs] = await Promise.all([toCjs(toolkitUrl), toCjs(calcUrl)]);
    return { toolkitCjs, calcCjs };
  })());
}

let selfCheckLogged = false;

// Build a FRESH Compartment for one window and return its confined calc exports.
function confineCalc({ toolkitCjs, calcCjs }) {
  const compartment = new SesCompartment({});
  if (!selfCheckLogged) {
    selfCheckLogged = true;
    console.log(
      "[calc-ses] confined globals — document/fetch/setTimeout/localStorage:",
      compartment.evaluate(
        "[typeof document, typeof fetch, typeof setTimeout, typeof localStorage].join(' ')",
      ),
    );
  }
  const evalModule = (src, require) => {
    const factory = compartment.evaluate(
      "(function(require, module, exports){" + src + "\nreturn module.exports;})",
    );
    const module = { exports: {} };
    return factory(require, module, module.exports);
  };
  const toolkit = evalModule(toolkitCjs, () => {
    throw new Error("toolkit has no runtime deps");
  });
  return evalModule(calcCjs, (spec) => {
    // calc.ts lives in sdk/gui/examples/, so it requires "../toolkit.ts".
    if (spec === "../toolkit.ts") return toolkit;
    throw new Error("unexpected require in confined app: " + spec);
  });
}

export function create() {
  // Per-app-lifetime hosts to release on quit (the registry releases this
  // create() instance on maybeQuit, but we explicitly drop the handle maps).
  const hosts = new Set();

  function isVisible() {
    return appWindows("calc-ses").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const sources = await loadCjsSources();
    const win = await mountWindow({
      app: "calc-ses",
      title: "Calc (SES)",
      minimized: true,
      noResize: true,
      noMaximize: true,
      styles: [styleSheet],
      body: () => {
        const body = document.createElement("div");
        body.className = "calc-body";
        return body;
      },
      setup(win, root) {
        const mount = root.querySelector(".calc-body");
        if (!mount) return;
        // DomHost lives in the TRUSTED realm (it touches the DOM). The confined
        // calc only receives the facade below and calls its methods.
        const host = new DomHost(mount, (title) => win.setTitle(title), win);
        hosts.add(host);
        // Least authority: a FROZEN facade of ONLY the Host methods — not the
        // raw DomHost, whose internal handle map would otherwise be reachable.
        const capability = Object.freeze({
          root: () => host.root(),
          create: (kind) => host.create(kind),
          setText: (h, t) => host.setText(h, t),
          setClass: (h, c) => host.setClass(h, c),
          setStyle: (h, p, v) => host.setStyle(h, p, v),
          setTitle: (h, t) => host.setTitle(h, t),
          append: (p, c) => host.append(p, c),
          listen: (h, ev, fn) => host.listen(h, ev, fn),
          dispose: (h) => host.dispose(h),
        });
        // A fresh Compartment per window — isolates each guest heap.
        const { mountCalc } = confineCalc(sources);
        mountCalc(capability);
        win.setTitle("Calc (SES)");
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("calc-ses")) hideWindowGroup(w);
  }

  // Lifecycle hook: drop the host handle maps so nothing pins the window's
  // elements after quit. The per-window Compartments are referenced only from
  // their setup() scope, so they become GC-eligible once this instance is
  // released by the registry.
  function onQuit() {
    for (const host of hosts) host.destroy();
    hosts.clear();
  }

  return { show, hide, isVisible, onQuit };
}
