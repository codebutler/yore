/** @import * as PlaywrightTypes from "playwright" */
// Keep the boot-seeded windows (Tip of the Day + the welcome sticky) from
// intercepting an e2e script's clicks.
//
// Preferred: pass `?welcome=0` (or rely on `navigator.webdriver` / the
// legacy `yore.tips.disabled` localStorage key). `runStartupItems()` skips
// the Startup folder when `welcomeSuppressed()` is true — see
// sdk/system/environment/internal/boot-flags.ts. This sweep is defense in depth for older revs
// and for scripts that don't pass the param.
//
// Every machines/vnet e2e used to kill them ONCE, at a fixed point after boot
// (`killApp("tips")` + a `waitForTimeout`). That is a race: the Startup alias
// opens Tips whenever boot gets there, so on a loaded machine it can appear
// AFTER the one-shot kill — and then it composites above the app window and
// swallows every subsequent click until the 30s locator timeout.
//
// Usage — before the first page.goto:
//   await suppressBootWindows(page);

const BOOT_WINDOW_APPS = ["tips", "stickies"];

/** @param {PlaywrightTypes.Page} page */
export async function suppressBootWindows(page, apps = BOOT_WINDOW_APPS) {
  await page.addInitScript((ids) => {
    const sel = ids.map((id) => `.yore-window[app="${id}"]`).join(", ");
    // Detach rather than press the window's close button: closing a document
    // window (the welcome sticky) can raise an unsaved-changes modal, whose
    // backdrop blocks clicks just as thoroughly as the window did.
    const sweep = () => {
      for (const w of document.querySelectorAll(sel)) w.remove();
    };
    setInterval(sweep, 250);
    addEventListener("DOMContentLoaded", sweep);
  }, apps);
  await installWindowRootShim(page);
}

/**
 * Test-only `win.$root`: the app's content shadow root.
 *
 * Windows used to carry a `$root` expando and dozens of e2e scripts read it
 * (`win.$root.querySelector("canvas")`). The semantic-renderer migration (#971)
 * removed every raw window expando, and with it the scripts' only way in —
 * `win.querySelector` cannot pierce the shadow. The Machines suite had not run
 * since (its build step died first), so nothing noticed.
 *
 * This restores the accessor for scripts only, from the DOM as it is: the
 * first open shadow root under the window. Product code is untouched and
 * still must not grow a `$root`.
 */
/** @param {PlaywrightTypes.Page} page */
export async function installWindowRootShim(page) {
  await page.addInitScript(() => {
    if (Object.getOwnPropertyDescriptor(HTMLElement.prototype, "$root")) return;
    Object.defineProperty(HTMLElement.prototype, "$root", {
      configurable: true,
      get() {
        const owner = /** @type {unknown} */ (this);
        if (!(owner instanceof HTMLElement)) return null;
        const queue = [...owner.children];
        while (queue.length) {
          const el = queue.shift();
          if (!el) break;
          if (el.shadowRoot) return el.shadowRoot;
          queue.push(...el.children);
        }
        return null;
      },
    });
  });
}
