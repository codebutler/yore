// Browser geometry regression for intrinsic tab sizing. Run after desktop boot:
// bunx agent-browser --session <session> eval \
//   '(async()=> (await import("/docs/repros/tabbed-pane-sizing.mjs")).checkTabSizing())()'
// The native layout engine also covers these cases in scene-layout.test.ts.
import { Box, TabbedPane } from "../../sdk/gui/toolkit.ts";
import { customDialog } from "../../sdk/system/dialog.ts";

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

export async function checkTabSizing() {
  const results = [];
  let naturalStripHeight;
  for (const height of [undefined, 300, 100]) {
    const page = new Box().flexNone().h(160).text("A page with an intrinsic height");
    const tabs = new TabbedPane([
      { value: "a", label: "Example" },
      { value: "b", label: "Hidden taller page" },
    ])
      .pane("a", page)
      .pane("b", new Box().flexNone().h(500));
    const body = new Box().flexCol().w(320).child(tabs);
    if (height !== undefined) body.h(height);
    const dialog = customDialog({ title: "Tab sizing regression", body });
    try {
      const deadline = performance.now() + 10000;
      while (body.lifecycle !== "mounted") {
        if (performance.now() > deadline) throw new Error("Dialog did not mount");
        await frame();
      }
      // measure() includes the opening transform. The non-shrinking page
      // is our ruler: wait until its authored 160px is fully presented.
      while (Math.abs(page.measure().height - 160) > 0.01) {
        if (performance.now() > deadline) throw new Error("Dialog geometry did not settle");
        await frame();
      }
      await frame();
      const strip = tabs.strip.measure().height;
      naturalStripHeight ??= strip;
      const expected = height ?? strip + 160;
      const measured = {
        height: height ?? "intrinsic",
        body: body.measure().height,
        tabs: tabs.measure().height,
        panes: tabs.panes.measure().height,
        strip,
      };
      for (const [part, actual, wanted] of [
        ["body", measured.body, expected],
        ["tabs", measured.tabs, expected],
        ["panes", measured.panes, expected - strip],
        ["strip", strip, naturalStripHeight],
      ]) {
        if (Math.abs(actual - wanted) > 0.5)
          throw new Error(`${part}: expected ${wanted}, got ${actual}: ${JSON.stringify(measured)}`);
      }
      if (strip <= 0) throw new Error("Tab strip collapsed");
      results.push(measured);
    } finally {
      dialog.dismiss();
      await dialog.result();
    }
  }
  return results;
}
