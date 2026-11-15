// DocumentTabs contract: retained rows, close-as-request, panes built once
// per id, hidden (not disposed) when inactive, disposed when the id leaves —
// and released alive for the cross-window move.

import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { DocumentTabs, type DocumentTab } from "./document-tabs.ts";

interface Tab extends DocumentTab {
  readonly id: string;
  readonly title: string;
}

function tab(id: string, title = id): Tab {
  return { id, title };
}

function pressTab(
  renderer: RecordingRenderer,
  id: string,
  button = 0,
  kind: "press" | "pointer" = button === 0 ? "press" : "pointer",
): void {
  renderer.emit({
    type: kind,
    ...(kind === "press"
      ? { clickCount: 1 }
      : {
          phase: "down" as const,
          pointerId: 1,
          pointerType: "mouse" as const,
          primary: true,
          buttons: button === 1 ? 4 : 1,
          movementX: 0,
          movementY: 0,
          pressure: 0.5,
        }),
    id,
    button,
    clientX: 10,
    clientY: 10,
    bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  } as never);
}

function stripRows(tabs: DocumentTabs): Box[] {
  // bar → strip → rows
  const bar = tabs.childNodes[0] as Box;
  const strip = bar.childNodes[0] as Box;
  return strip.childNodes as Box[];
}

test("DocumentTabs renders one retained row per tab and activates on press", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const activated: string[] = [];
  const tabs = new DocumentTabs()
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    })
    .onActivate((id) => activated.push(id));

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");

  const rows = stripRows(tabs);
  expect(rows).toHaveLength(2);
  const firstRow = rows[0];

  pressTab(renderer, rows[1].id);
  expect(active.get()).toBe("b");
  expect(activated).toEqual(["b"]);

  // A list update that keeps the item references keeps the row widgets.
  list.set([list.get()[1], list.get()[0]]);
  expect(stripRows(tabs)[1]).toBe(firstRow);

  mounted.dispose();
});

test("DocumentTabs close and middle-click are requests, not removals", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const closed: string[] = [];
  const tabs = new DocumentTabs()
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    })
    .onClose((id) => closed.push(id));

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");

  const row = stripRows(tabs)[0];
  const closeButton = row.childNodes[row.childNodes.length - 1] as Box;
  pressTab(renderer, closeButton.id, 0, "pointer");
  expect(closed).toEqual(["a"]);

  // Middle-click on the row body.
  pressTab(renderer, stripRows(tabs)[1].id, 1);
  expect(closed).toEqual(["a", "b"]);

  // The widget never removes a tab itself — the list is untouched.
  expect(list.get().map((item) => item.id)).toEqual(["a", "b"]);
  expect(stripRows(tabs)).toHaveLength(2);

  mounted.dispose();
});

test("DocumentTabs builds a pane once per id and hides rather than disposes it", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const built: string[] = [];
  const panes = new Map<string, Box>();
  const tabs = new DocumentTabs();
  tabs
    .onPaneNeeded((id) => {
      built.push(id);
      const pane = new Box();
      panes.set(id, pane);
      tabs.paneContent(id, pane);
    })
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    });

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");

  expect(built).toEqual(["a"]);
  expect(
    requiredFixtureValue(
      panes.get("a"),
      'DocumentTabs builds a pane once per id and hides rather than disposes it requires panes.get("a")',
    ).isHidden(),
  ).toBe(false);

  active.set("b");
  expect(built).toEqual(["a", "b"]);
  expect(
    requiredFixtureValue(
      panes.get("a"),
      'DocumentTabs builds a pane once per id and hides rather than disposes it requires panes.get("a")',
    ).isHidden(),
  ).toBe(true);
  expect(
    requiredFixtureValue(
      panes.get("a"),
      'DocumentTabs builds a pane once per id and hides rather than disposes it requires panes.get("a")',
    ).lifecycle,
  ).not.toBe("disposed");
  expect(
    requiredFixtureValue(
      panes.get("b"),
      'DocumentTabs builds a pane once per id and hides rather than disposes it requires panes.get("b")',
    ).isHidden(),
  ).toBe(false);

  // Switching back reuses the same pane — no rebuild, so a live session
  // survives a tab switch.
  active.set("a");
  expect(built).toEqual(["a", "b"]);
  expect(
    requiredFixtureValue(
      panes.get("a"),
      'DocumentTabs builds a pane once per id and hides rather than disposes it requires panes.get("a")',
    ).isHidden(),
  ).toBe(false);

  mounted.dispose();
});

test("DocumentTabs disposes a pane when its id leaves the list", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const panes = new Map<string, Box>();
  const tabs = new DocumentTabs();
  tabs
    .onPaneNeeded((id) => {
      const pane = new Box();
      panes.set(id, pane);
      tabs.paneContent(id, pane);
    })
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    });

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  const pane = requiredFixtureValue(
    panes.get("a"),
    'DocumentTabs disposes a pane when its id leaves the list requires panes.get("a")',
  );
  expect(pane.lifecycle).not.toBe("disposed");

  list.set([list.get()[1]]);
  expect(pane.lifecycle).toBe("disposed");
  expect(tabs.paneFor("a")).toBeNull();
  expect(stripRows(tabs)).toHaveLength(1);

  mounted.dispose();
});

test("DocumentTabs releaseContent hands a live pane back without disposing it", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const panes = new Map<string, Box>();
  const tabs = new DocumentTabs();
  tabs
    .onPaneNeeded((id) => {
      const pane = new Box();
      panes.set(id, pane);
      tabs.paneContent(id, pane);
    })
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    });

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  const pane = requiredFixtureValue(
    panes.get("a"),
    'DocumentTabs releaseContent hands a live pane back without disposing it requires panes.get("a")',
  );

  expect(tabs.releaseContent("a")).toBe(pane);
  expect(tabs.paneFor("a")).toBeNull();

  // The tab leaving the list must NOT dispose a pane the app took over.
  list.set([list.get()[1]]);
  expect(pane.lifecycle).not.toBe("disposed");
  expect(pane.isHidden()).toBe(false);

  mounted.dispose();
});

test("bindActive after bindTabs still updates the selected tab", () => {
  const list = signal<readonly Tab[]>([tab("a"), tab("b")]);
  const active = signal<string | null>("a");
  const tabs = new DocumentTabs()
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  const rows = stripRows(tabs);
  expect(widgetKernel(rows[0]).state.semantics.selected).toBe(true);
  expect(widgetKernel(rows[1]).state.semantics.selected).toBe(false);
  expect(widgetKernel(rows[0]).state.semantics).toMatchObject({ role: "tab", focusable: true });

  active.set("b");
  expect(widgetKernel(rows[0]).state.semantics.selected).toBe(false);
  expect(widgetKernel(rows[1]).state.semantics.selected).toBe(true);

  renderer.emit({
    type: "key",
    id: rows[0].id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(active.get()).toBe("a");
  expect(widgetKernel(rows[0]).state.semantics.selected).toBe(true);

  mounted.dispose();
});

test("DocumentTabs shows its empty state only while the list is empty", () => {
  const list = signal<readonly Tab[]>([]);
  const active = signal<string | null>(null);
  const empty = new Box();
  const tabs = new DocumentTabs()
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => {
      active.set(id);
    })
    .emptyState(empty);

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  expect(empty.isHidden()).toBe(false);

  list.set([tab("a")]);
  expect(empty.isHidden()).toBe(true);

  list.set([]);
  expect(empty.isHidden()).toBe(false);
  mounted.dispose();
});

test("a new record for a tab id updates its row in place", () => {
  const list = signal<readonly DocumentTab[]>([{ id: "a", title: "One" }]);
  const tabs = new DocumentTabs().bindTabs(list);
  const mounted = widgetKernel(tabs).mount(new RecordingRenderer(), "root");
  const row = stripRows(tabs)[0];
  const texts = () =>
    row.childNodes.map((node) => widgetKernel(node).state.content.text).filter((text) => !!text);
  expect(texts()).toContain("One");
  list.set([{ id: "a", title: "Renamed", dirty: true }]);
  expect(stripRows(tabs)[0]).toBe(row);
  expect(texts()).toContain("Renamed");
  mounted.dispose();
});
