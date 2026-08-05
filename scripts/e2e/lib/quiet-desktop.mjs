// Keep the boot-seeded windows (Tip of the Day + the welcome sticky) from
// intercepting an e2e script's clicks.
//
// Every machines/vnet e2e used to kill them ONCE, at a fixed point after boot
// (`killApp("tips")` + a `waitForTimeout`). That is a race: the Startup alias
// opens Tips whenever boot gets there, so on a loaded machine it can appear
// AFTER the one-shot kill — and then it composites above the app window and
// swallows every subsequent click until the 30s locator timeout. That race is
// invisible on an idle runner and near-certain when several e2e scripts share
// one machine, which is exactly what run-parallel.mjs does.
//
// So instead of killing once, sweep: an init script (runs on every document,
// before app code) closes those windows through the app's own close button
// whenever they show up. No app-side flag exists for this (`yore.tips.disabled`
// is read by nobody — several scripts set it to no effect), and the sweep needs
// no app change.
//
// Usage — before the first page.goto:
//   await suppressBootWindows(page);

const BOOT_WINDOW_APPS = ["tips", "stickies"];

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
}
