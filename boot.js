// boot.js — the ONE stays-.js bootstrap (issue #625, #170 Phase 2).
//
// The entire js/ + sdk/ tree is TypeScript, served through sw.js's on-the-fly
// sucrase transpiler. That only works when the page is ALREADY controlled by
// sw.js at the moment a module is fetched — so this file (a plain classic
// script, the first and only <script> that runs app code) must get the page
// SW-controlled BEFORE importing shell/main.ts. It replaces two older pieces:
//
//   - coi-serviceworker.js's page-side bootstrap: sw.js stamps the same
//     COOP/COEP isolation headers coi injected (see withIsolationHeaders in
//     sw.js), so one worker now does both jobs and the historical coi↔sw.js
//     registration flap is structurally impossible — coi never registers.
//   - shell/main.js's own sw.js registration + `swControlled` gate: main is now
//     imported only after control is established, so its whole static import
//     closure (manifests, app-registry, taskbar) can be .ts.
//
// Boot matrix:
//   - dev-server (native COOP/COEP): first visit registers sw.js, waits for
//     clients.claim() to take control (no reload — claim controls an
//     uncontrolled page in place), sees crossOriginIsolated already true,
//     imports main. Repeat visits are controlled from navigation.
//   - GitHub Pages (no headers): first visit additionally reloads ONCE after
//     control, because this document was fetched before sw.js could stamp
//     COOP/COEP on it (crossOriginIsolated is fixed at document creation).
//     Same single-reload cost as the old coi bootstrap. The reloaded document
//     is served by sw.js → isolated → import main.
//   - Hard refresh (shift-reload): the browser loads the page permanently
//     uncontrolled (claim cannot retake it, and no new worker activates since
//     sw.js is unchanged). Detectable as: registration has an active worker,
//     nothing installing/waiting, controller still null. One soft reload
//     restores control.
//   - SW unavailable (denied registration, private-browsing quirks, insecure
//     context): the .ts tree can never load, so boot shows a clear error
//     instead of dying on an opaque module-MIME failure.
//
// Reload-loop guard: any bootstrap-triggered reload sets a sessionStorage
// flag; if the condition that caused it still holds after the reload we STOP
// reloading — proceed degraded (non-isolated: SharedArrayBuffer features die,
// desktop still boots) or show the error, never spin.

(() => {
  // Apply the persisted accent before CSS paints so a non-blue choice
  // doesn't flash the default. Key MUST stay in sync with sdk/system/appearance/internal/accent-prefs.ts.
  try {
    const accent = localStorage.getItem("yore.accent");
    if (accent) document.documentElement.setAttribute("data-accent", accent);
  } catch {
    // private-mode / blocked storage — stay at the CSS default (blue)
  }

  const script = document.currentScript;
  const base = script && script.src ? script.src : document.baseURI;
  const swUrl = new URL("sw.js", base).href;
  const mainUrl = new URL("./shell/main.ts", base).href;
  const RELOAD_FLAG = "yore.boot.swReloaded";
  const VITE_SW_RELOAD_FLAG = "yore.boot.viteSwRemoved";
  const viteDev = window.__YORE_VITE_DEV__ === true;

  const fatal = (title, detail) => {
    // boot.js is a <head> script, so the early failures (no serviceWorker at
    // all; register() rejecting in a microtask) land while the parser hasn't
    // reached <body> yet — `document.body` is still null and the panel used to
    // die on `null.innerHTML`, leaving a blank white page. Defer until there's
    // a body to mount into.
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => fatal(title, detail), { once: true });
      return;
    }
    document.body.innerHTML = "";
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;" +
      "justify-content:center;gap:12px;background:#000;color:#aaa;" +
      "font-family:monospace;font-size:14px;text-align:center;padding:24px;z-index:2147483647";
    const h = document.createElement("div");
    h.textContent = title;
    h.style.cssText = "color:#fff;font-size:18px";
    const p = document.createElement("div");
    p.textContent = detail;
    p.style.maxWidth = "60ch";
    box.append(h, p);
    document.body.append(box);
  };

  const reloadOnce = () => {
    if (sessionStorage.getItem(RELOAD_FLAG)) return false;
    sessionStorage.setItem(RELOAD_FLAG, "1");
    location.reload();
    return true;
  };

  const boot = async () => {
    const sw = navigator.serviceWorker;
    if (viteDev) {
      // Vite serves and transforms the TypeScript graph itself. A production
      // sw.js left over from a dev-server.py session would intercept those
      // transformed modules and run Sucrase over them a second time, defeating
      // Vite's module graph and HMR client. Remove our registration and reload
      // once if it still controls this document. Vite supplies COOP/COEP
      // directly, so development remains cross-origin isolated without a SW.
      const reg = sw ? await sw.getRegistration(new URL(".", swUrl).href) : undefined;
      const controlledByOurs = sw?.controller?.scriptURL === swUrl;
      if (reg?.active?.scriptURL === swUrl) await reg.unregister();
      if (controlledByOurs) {
        if (!sessionStorage.getItem(VITE_SW_RELOAD_FLAG)) {
          sessionStorage.setItem(VITE_SW_RELOAD_FLAG, "1");
          location.reload();
          return;
        }
        fatal(
          "Yore development server could not release the production service worker",
          "Close this tab, then reopen the Vite development URL.",
        );
        return;
      }
      sessionStorage.removeItem(VITE_SW_RELOAD_FLAG);
      await import(/* @vite-ignore */ mainUrl);
      return;
    }

    if (!sw) {
      fatal(
        "Yore cannot start in this browser",
        window.isSecureContext
          ? "Service workers are unavailable (private-browsing mode or a browser policy?). Yore needs one to run its TypeScript source."
          : "This page must be served over HTTPS or localhost — service workers need a secure context.",
      );
      return;
    }

    let reg;
    try {
      // `type: "module"` — sw.js statically imports the vendored sucrase
      // bundle. `updateViaCache: "none"` keeps the SW script itself fresh
      // through gh-pages' fixed max-age.
      reg = await sw.register(swUrl, { type: "module", updateViaCache: "none" });
    } catch (err) {
      fatal(
        "Yore cannot start: service-worker registration failed",
        String((err && err.message) || err),
      );
      return;
    }

    const ours = () => !!(sw.controller && sw.controller.scriptURL === swUrl);

    if (!ours()) {
      // A hard-refreshed page is uncontrollable for its whole lifetime, and
      // with sw.js already active there is no upcoming activation whose
      // clients.claim() could fire controllerchange — reload immediately
      // instead of waiting out a timeout.
      if (reg.active && !reg.installing && !reg.waiting) {
        if (reloadOnce()) return;
      } else {
        // Fresh install (or takeover from an older registration): activation
        // is coming; its clients.claim() flips `controller` and fires
        // controllerchange. Timeout is a safety net only.
        await new Promise((resolve) => {
          const done = () => {
            sw.removeEventListener("controllerchange", onChange);
            resolve();
          };
          const onChange = () => {
            if (ours()) done();
          };
          sw.addEventListener("controllerchange", onChange);
          if (ours()) done();
          setTimeout(done, 5000);
        });
      }
    }

    if (!ours()) {
      // Still uncontrolled after the wait — one soft reload restores control
      // (a normal navigation attaches to the active worker).
      if (reloadOnce()) return;
      fatal(
        "Yore cannot start: the page never came under service-worker control",
        "A reload did not help. Try closing this tab and opening the site again.",
      );
      return;
    }

    // Controlled: every fetch from here on (including the import below) goes
    // through the transpiler. Now make sure the DOCUMENT is cross-origin
    // isolated — on hosts that can't send COOP/COEP (GitHub Pages) the first
    // visit's HTML was fetched pre-control, so isolation needs one reload to
    // let sw.js stamp the headers on the document itself.
    if (!window.crossOriginIsolated) {
      if (reloadOnce()) return;
      // Reloaded and STILL not isolated (unexpected) — boot degraded rather
      // than loop: SharedArrayBuffer consumers (Terminal/Linux wasm bridges)
      // will fail, the rest of the desktop works.
      console.warn("[boot] proceeding without cross-origin isolation");
    }

    sessionStorage.removeItem(RELOAD_FLAG);
    await import(/* @vite-ignore */ mainUrl);
  };

  boot().catch((err) => {
    console.error("[boot]", err);
    fatal("Yore failed to start", String((err && err.message) || err));
  });
})();
