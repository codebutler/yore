// Calc (SES) — trusted shell that runs the toolkit calculator confined.
//
// This file runs in the normal (trusted) realm: it sets up the cb-window,
// builds a DomHost (which touches the DOM), and creates an SES Compartment.
// The app's own code — sdk/gui/calc.ts + toolkit.ts — is loaded INTO the
// Compartment and can't see `document`/`window`/`fetch`; it only receives the
// DomHost as an endowment and calls its methods. Because SES is same-realm,
// the host object crosses in with identity intact — no handle marshalling.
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
// something a single demo app should impose on the live pc desktop. A
// Compartment denies ambient authority (no document/window) without it; in a
// production SES setup pc would lockdown() once at boot for full hardening.
const SesCompartment = /** @type {any} */ (globalThis).Compartment;

async function toCjs(url) {
  // sw.js serves `?raw` untranspiled; transpile to CJS here.
  const res = await fetch(url + "?raw");
  const src = await res.text();
  return transform(src, { transforms: ["typescript", "imports"], filePath: url }).code;
}

// Build the confined app once — module sources are launch-invariant.
let confined = null;
function loadConfinedCalc() {
  return (confined ||= (async () => {
    const toolkitUrl = new URL("../../../sdk/gui/toolkit.ts", import.meta.url).href;
    const calcUrl = new URL("../../../sdk/gui/calc.ts", import.meta.url).href;
    const [toolkitCjs, calcCjs] = await Promise.all([toCjs(toolkitUrl), toCjs(calcUrl)]);

    const compartment = new SesCompartment({});
    // Confinement self-check, visible at runtime (not just in tests): the
    // confined realm has no DOM / network / timers / storage.
    console.log(
      "[calc-ses] confined globals — document/fetch/setTimeout/localStorage:",
      compartment.evaluate(
        "[typeof document, typeof fetch, typeof setTimeout, typeof localStorage].join(' ')",
      ),
    );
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
    const calc = evalModule(calcCjs, (spec) => {
      if (spec === "./toolkit.ts") return toolkit;
      throw new Error("unexpected require in confined app: " + spec);
    });
    return calc; // { mountCalc }
  })());
}

export function create() {
  function isVisible() {
    return appWindows("calc-ses").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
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
      async setup(win, root) {
        const mount = root.querySelector(".calc-body");
        if (!mount) return;
        // DomHost lives in the TRUSTED realm (it touches the DOM). The confined
        // calc only receives it and calls its methods — it cannot reach the DOM.
        const host = new DomHost(mount, (title) => win.setTitle(title), win);
        // Least authority: hand the confined app a FROZEN facade of ONLY the
        // Host methods — not the raw DomHost, whose internal handle map would
        // otherwise be reachable. Object.freeze is the no-lockdown increment;
        // full tamper-proofing of the capability would use lockdown()+harden().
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
        const { mountCalc } = await loadConfinedCalc();
        mountCalc(capability);
        win.setTitle("Calc (SES)");
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("calc-ses")) hideWindowGroup(w);
  }

  return { show, hide, isVisible };
}
