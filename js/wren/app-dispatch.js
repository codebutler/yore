// Wren↔registry bridge for the `App` namespace — pure JS, easier to test in
// isolation than wedged into stdlib.js. The dispatcher implements the
// Standard Suite (launch/activate/quit/kill/show/hide/isVisible/isRunning/
// windows/list/exists) plus a generic `tell` that calls a named method on
// the app's instance. Verb declarations (the dictionary) are NOT consulted
// here — that comes with PR C of docs/cross-app-scripting.md. v1's `tell`
// is back-compat with the existing ad-hoc intent methods (Mail.openCompose,
// Buzz.openIm, …) — any callable on the instance is fair game.
//
// Deps that are deliberately injected (not imported here) so
// app-dispatch.test.js can exercise the dispatch logic against stubs
// without booting the real app registry:
//
//   registry  — { APPS, openApp, quitApp, killApp, loadAppModule,
//                 appWindows, listRunningProcesses, isAppActive }
//   wm        — { activateWindow }           (window-manager bringToFront)
//   serialize(value) → JSON-able             (drops DOM nodes etc.; falls
//                                             back to null on cycles)
//   dictionary — optional { getVerbDecl(apps, appId, verb), validateArgs }
//                (real impl from js/scripting/dictionary.js; tests pass
//                 stubs or omit to exercise the back-compat path)
//
// The dispatcher throws Error instances with a `.code` string so the
// stdlib glue can wrap them in the {__err:{code, message}} envelope every
// other stdlib host method already uses.

const VISUAL_KINDS = new Set(["wallpaper", "saver", "game"]);
const WINDOWED_KINDS = new Set(["app"]);

class DispatchError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new DispatchError(code, message);
};

function entryOrThrow(registry, id) {
  const entry = registry.APPS[id];
  if (!entry) fail("UNKNOWN_APP", `no app "${id}"`);
  return entry;
}

function assertWindowed(entry, id, verb) {
  if (!WINDOWED_KINDS.has(entry.kind)) {
    fail("KIND_MISMATCH", `${id} is a ${entry.kind}, "${verb}" requires a windowed app`);
  }
}

// Lightweight window snapshot — what App.windows() returns. cb-window
// elements are DOM-only; scripts get plain records and can read/act
// through future Win proxies (PR D).
function snapshotWindow(winEl) {
  const r = winEl.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
  return {
    id: winEl.dataset?.instanceKey || winEl.dataset?.scriptId || null,
    app: winEl.getAttribute?.("app") || null,
    label: winEl.getAttribute?.("label") || null,
    group: winEl.getAttribute?.("group") || null,
    minimized: !!winEl.classList?.contains("minimized"),
    focused: !!winEl.classList?.contains("active"),
    bounds: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
  };
}

export const STANDARD_VERBS = new Set([
  "launch",
  "activate",
  "quit",
  "kill",
  "show",
  "hide",
  "isVisible",
  "isRunning",
  "windows",
  "windowCount",
]);

export function isStandardVerb(verb) {
  return STANDARD_VERBS.has(verb);
}

/**
 * Build a dispatcher bound to a particular registry/wm/serialize triple.
 * The stdlib glue passes the real implementations; the test passes stubs.
 */
export function createAppDispatcher({ registry, wm, serialize = (v) => v, dictionary = null }) {
  // ── Registry queries ───────────────────────────────────────────────
  function listApps() {
    const running = new Set();
    for (const row of registry.listRunningProcesses()) running.add(row.id);
    const out = [];
    for (const [id, entry] of Object.entries(registry.APPS)) {
      out.push({
        id,
        label: entry.label,
        kind: entry.kind,
        category: entry.category || entry.kind,
        icon: entry.icon || null,
        isRunning: running.has(id),
      });
    }
    return out;
  }

  function exists(id) {
    return !!registry.APPS[id];
  }

  function isRunning(id) {
    if (!registry.APPS[id]) return false;
    for (const row of registry.listRunningProcesses()) {
      if (row.id === id) return true;
    }
    return false;
  }

  // ── Standard Suite ─────────────────────────────────────────────────
  // For windowed apps, we await mod.show() directly rather than going
  // through openApp — the registry's openApp deliberately doesn't await
  // mod.show() (many callers don't care), but scripts need deterministic
  // completion ("App.launch then App.windows" must see the mounted window).
  // For visuals we still go through openApp so mutual exclusion holds.
  async function launch(id) {
    const entry = entryOrThrow(registry, id);
    if (WINDOWED_KINDS.has(entry.kind)) {
      const mod = await registry.loadAppModule(id);
      if (typeof mod.show !== "function") {
        fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export show()`);
      }
      await mod.show();
    } else {
      await registry.openApp(id);
    }
  }

  async function activate(id) {
    const entry = entryOrThrow(registry, id);
    await launch(id);
    // For windowed apps, also bring a window to the front. Visual kinds
    // are already foreground by virtue of starting.
    if (WINDOWED_KINDS.has(entry.kind)) {
      const wins = registry.appWindows(id);
      const first = wins.find((w) => !w.classList?.contains("minimized")) || wins[0];
      if (first) wm.activateWindow(first);
    }
  }

  async function quit(id) {
    entryOrThrow(registry, id);
    await registry.quitApp(id);
  }

  function kill(id) {
    entryOrThrow(registry, id);
    registry.killApp(id);
  }

  async function show(id) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "show");
    const mod = await registry.loadAppModule(id);
    if (typeof mod.show !== "function") {
      fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export show()`);
    }
    await mod.show();
  }

  async function hide(id) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "hide");
    const mod = await registry.loadAppModule(id);
    if (typeof mod.hide !== "function") {
      fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export hide()`);
    }
    await mod.hide();
  }

  function isVisible(id) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "isVisible");
    return registry.isAppActive(id);
  }

  function windows(id) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "windows");
    return registry.appWindows(id).map(snapshotWindow);
  }

  function windowCount(id) {
    return windows(id).length;
  }

  // ── Generic tell ───────────────────────────────────────────────────
  // Standard Suite checked first so an app can't shadow `launch`/`quit`
  // with an identically-named intent method. Then the dictionary: if the
  // manifest declares this verb, validate args against the schema and
  // route to the JS method (verb name or jsMethod override). Otherwise
  // fall back to PR A's behavior — call any callable method by name —
  // so apps with intent methods but no manifest dictionary still work.
  async function tell(id, verb, args) {
    entryOrThrow(registry, id);
    if (STANDARD_VERBS.has(verb)) {
      return await standardCall(id, verb, args);
    }
    const mod = await registry.loadAppModule(id);
    const decl = dictionary?.getVerbDecl
      ? dictionary.getVerbDecl(registry.APPS, id, verb)
      : null;
    let fn;
    let validatedArgs = args;
    if (decl) {
      const jsMethod = decl.jsMethod || verb;
      fn = mod[jsMethod];
      if (typeof fn !== "function") {
        fail(
          "VERB_NOT_IMPLEMENTED",
          `${id}'s manifest declares "${verb}" but instance doesn't export ${jsMethod}()`,
        );
      }
      validatedArgs = dictionary.validateArgs(decl, args, `${id}.${verb}`);
    } else {
      // Back-compat path — preserves PR A behaviour.
      fn = mod[verb];
      if (typeof fn !== "function") {
        fail("UNKNOWN_VERB", `${id} doesn't respond to "${verb}"`);
      }
    }
    const result = await fn(validatedArgs);
    return serialize(result);
  }

  async function standardCall(id, verb, args) {
    switch (verb) {
      case "launch":
        await launch(id);
        return null;
      case "activate":
        await activate(id);
        return null;
      case "quit":
        await quit(id);
        return null;
      case "kill":
        kill(id);
        return null;
      case "show":
        await show(id);
        return null;
      case "hide":
        await hide(id);
        return null;
      case "isVisible":
        return isVisible(id);
      case "isRunning":
        return isRunning(id);
      case "windows":
        return windows(id);
      case "windowCount":
        return windowCount(id);
      default:
        fail("UNKNOWN_VERB", `Standard verb "${verb}" not implemented`);
    }
  }

  return {
    listApps,
    exists,
    isRunning,
    launch,
    activate,
    quit,
    kill,
    show,
    hide,
    isVisible,
    windows,
    windowCount,
    tell,
  };
}

export { DispatchError };
