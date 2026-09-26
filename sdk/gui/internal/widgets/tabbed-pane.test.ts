import { expect, test } from "bun:test";
import { signal } from "../../reactive.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { TabbedPane } from "./tabbed-pane.ts";

test("TabbedPane binds pane visibility and activates tabs through retained events", () => {
  const current = signal<"pages" | "find">("pages");
  const pages = new Box();
  const find = new Box();
  const changes: string[] = [];
  const tabs = new TabbedPane(
    [
      { value: "pages", label: "Pages" },
      { value: "find", label: "Find" },
    ],
    current,
    { variant: "subtle" },
  )
    .pane("pages", pages)
    .pane("find", find)
    .onChange((value) => changes.push(value));

  expect(tabs.state.paint.recipe).toBe("tabs-subtle");
  expect(tabs.state.semantics.role).toBe("tablist");
  expect(pages.isHidden()).toBe(false);
  expect(find.isHidden()).toBe(true);

  const renderer = new RecordingRenderer();
  const mounted = tabs.mount(renderer, "root");
  const findTab = tabs.childNodes[1];
  renderer.emit({
    type: "press",
    id: findTab.id,
    button: 0,
    clientX: 20,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  expect(current.get()).toBe("find");
  expect(changes).toEqual(["find"]);
  expect(pages.isHidden()).toBe(true);
  expect(find.isHidden()).toBe(false);
  mounted.dispose();
});
