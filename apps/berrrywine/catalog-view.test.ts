import { expect, spyOn, test } from "bun:test";
import { Window, IconGrid, DataTable, Segmented } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { buildDemosView, type DemosViewOpts } from "./catalog-view.ts";
import type { WineDemo } from "./catalog.ts";

const demo: WineDemo = { id: "fixture", label: "Fixture", group: "Fixture", exe: "fixture.exe" };
function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function fixture(opts: Omit<DemosViewOpts, "groups">) {
  const host = recordingEnvironment(800);
  const window = new Window({ frame: { name: "wine-catalog-completion" } });
  host.environment.mount(window);
  window.visible(true);
  const options = { groups: ["Fixture"], ...opts };
  const view = buildDemosView(window, options);
  view.handle.setRows([{ demo, installed: true }]);
  function press(node: WidgetNode, clickCount = 1) {
    return host.renderer.emit({
      type: "press",
      id: node.id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount,
      pointerType: "mouse",
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  }
  return {
    host,
    window,
    view,
    options,
    press,
    dispose() {
      view.dispose();
      window.dispose();
      host.environment.dispose();
    },
  };
}

test("catalog command surfaces preserve callback receiver, eager order, and exact native completion", async () => {
  const pending = Promise.withResolvers<number>();
  const calls: string[] = [];
  const f = fixture({
    onOpen() {
      expect(this).toBe(f.options);
      calls.push("open");
      return pending.promise;
    },
    onRun(value) {
      expect(this).toBe(f.options);
      expect(value).toBe(demo);
      calls.push("run");
      return 42;
    },
    onRemove(value) {
      expect(this).toBe(f.options);
      expect(value).toBe(demo);
      calls.push("remove");
    },
  });
  const own = spyOn(f.host.environment.retirement, "own");
  try {
    for (const id of ["berrrywine.open", "berrrywine.run", "berrrywine.remove"]) {
      const button = required(f.window.command(id), id).toolButton();
      f.window.child(button);
      f.press(button);
    }
    expect(calls).toEqual(["open", "run", "remove"]);
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    pending.resolve(7);
    await f.host.environment.retirement.settled();
  } finally {
    pending.resolve(7);
    own.mockRestore();
    f.dispose();
  }
});

test("catalog icon activation owns its callback's original Promise even when the callback disposes the window", async () => {
  const pending = Promise.withResolvers<number>();
  const failure = { run: "failed after catalog disposal" };
  const f = fixture({
    onOpen() {},
    onRemove() {},
    onRun(value) {
      expect(this).toBe(f.options);
      expect(value).toBe(demo);
      f.window.dispose();
      return pending.promise;
    },
  });
  const own = spyOn(f.host.environment.retirement, "own");
  try {
    const grid = required(
      nodes(f.window).find((node): node is IconGrid => node instanceof IconGrid),
      "catalog icon grid",
    );
    f.press(required(grid.tileWidget(demo.id), "catalog demo tile"), 2);
    expect(f.window.lifecycle).toBe("disposed");
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    const settled = f.host.environment.retirement.settled().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await settled).toBe(failure);
  } finally {
    pending.resolve(7);
    own.mockRestore();
    f.dispose();
  }
});

test("choosing another program keeps the icons, so a second press on one opens it", () => {
  const calls: string[] = [];
  const f = fixture({
    onOpen() {},
    onRemove() {},
    onRun(value) {
      calls.push(value.id);
    },
  });
  try {
    const other = { ...demo, id: "other" };
    f.view.handle.setRows([demo, other].map((program) => ({ demo: program, installed: true })));
    const grid = required(
      nodes(f.window).find((node): node is IconGrid => node instanceof IconGrid),
      "catalog icon grid",
    );
    const tile = required(grid.tileWidget("other"), "the other tile");
    f.press(tile);
    expect(grid.selectedIds()).toEqual(["other"]);
    expect(grid.tileWidget("other")).toBe(tile);
    f.press(tile, 2);
    expect(calls).toEqual(["other"]);
  } finally {
    f.dispose();
  }
});

test("catalog table keyboard activation owns its original run completion and preserves the selected demo", async () => {
  const pending = Promise.withResolvers<number>();
  const calls: WineDemo[] = [];
  const f = fixture({
    onOpen() {},
    onRemove() {},
    onRun(value) {
      expect(this).toBe(f.options);
      calls.push(value);
      return pending.promise;
    },
  });
  const own = spyOn(f.host.environment.retirement, "own");
  try {
    const toggle = required(
      f.window
        .toolbarItems()
        .find((item) => item.id === "berrrywine.view")
        ?.getContent(),
      "catalog view toggle",
    );
    if (!(toggle instanceof Segmented)) throw new Error("Catalog view toggle is not segmented");
    // The recording window has no desktop toolbar realization; mount its
    // declared content before delivering the same native change event.
    f.window.child(toggle);
    f.host.renderer.emit({ type: "change", id: toggle.id, value: "list", checked: null });
    const table = required(
      nodes(f.window).find((node): node is DataTable => node instanceof DataTable),
      "catalog data table",
    );
    f.host.renderer.emit({
      type: "key",
      id: table.id,
      kind: "down",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
    f.host.renderer.emit({
      type: "key",
      id: table.id,
      kind: "up",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
    expect(calls).toEqual([demo]);
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    pending.resolve(7);
    await f.host.environment.retirement.settled();
  } finally {
    pending.resolve(7);
    own.mockRestore();
    f.dispose();
  }
});
