// A record-driven widget's own empty state (G2): no note until it is given
// text, then a note that shows exactly while the widget has nothing.

import { describe, expect, test } from "bun:test";
import { DataTable } from "./data-table.ts";
import { makeDesignSurface } from "./design-surface.ts";
import { DockLayout } from "./dock-layout.ts";
import { DocumentTabs } from "./document-tabs.ts";
import { EmptyState } from "./empty-state.ts";
import { IconGrid } from "./icon-grid.ts";
import { Text } from "./text.ts";
import { PropertyGrid } from "./property-grid.ts";
import { Sidebar } from "./sidebar.ts";
import { PdfPages } from "./pdf-pages.ts";
import { EngineSurface } from "./engine-surface.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import { Segmented } from "./segmented.ts";
import { ToolPalette } from "./tool-palette.ts";
import { Tree } from "./tree.ts";
import { ListView } from "./list-view.ts";
import type { Widget } from "./widget.ts";
import { signal } from "../../../std/signal.ts";

/** Every EmptyState anywhere under `root`. */
function notes(root: Widget): EmptyState[] {
  const found: EmptyState[] = [];
  const walk = (node: Widget) => {
    if (node instanceof EmptyState) found.push(node);
    for (const child of node.childNodes) walk(child as Widget);
  };
  walk(root);
  return found;
}

/** The one note's text, or null when it is hidden (or absent). */
function shown(root: Widget): string | null {
  const all = notes(root);
  const note = all.at(0);
  const more = all.slice(1);
  expect(more).toEqual([]);
  return note && note.isVisible() ? note.getText() : null;
}

describe("a record-driven widget's empty note", () => {
  test("is not a child until it has text: a widget keeps the tree it had", () => {
    for (const widget of [
      new PropertyGrid(),
      new DocumentTabs(),
      new ToolPalette(),
      new DataTable(),
      new Tree(),
      new DockLayout(),
      new IconGrid(),
      new ListView(),
      makeDesignSurface(),
      new Segmented([], { variant: "strip" }),
      new TabbedPane(),
      new Sidebar(),
      new PdfPages(),
      new EngineSurface(),
    ]) {
      expect(notes(widget)).toEqual([]);
      expect(widget.getEmpty()).toBe("");
      widget.empty("Nothing");
      expect(shown(widget)).toBe("Nothing");
      widget.empty("");
      expect(shown(widget)).toBeNull();
      widget.dispose();
    }
  });

  test("PropertyGrid: shown with no rows, hidden once a section has one", () => {
    const grid = new PropertyGrid().empty("No properties");
    expect(shown(grid)).toBe("No properties");
    grid.sections([{ id: "a", specs: [{ key: "x", label: "X", kind: "text" }] }]);
    expect(shown(grid)).toBeNull();
    grid.sections([]);
    expect(shown(grid)).toBe("No properties");
  });

  test("Tree and DataTable keep the note through their rebuilds", () => {
    const tree = new Tree().empty("No items");
    tree.nodes([{ id: "a", label: "A" }]);
    expect(shown(tree)).toBeNull();
    tree.nodes([]);
    expect(shown(tree)).toBe("No items");
    const table = new DataTable().empty("No rows");
    table.columns([{ id: "name", header: "Name" }]);
    expect(shown(table)).toBe("No rows");
    table.data([{ id: "r1", cells: ["Ada"] }]);
    expect(shown(table)).toBeNull();
  });

  test("DocumentTabs: a widget given to emptyState wins", () => {
    const tabs = new DocumentTabs().empty("No tabs");
    expect(shown(tabs)).toBe("No tabs");
    tabs.emptyState(new Text("Open a file"));
    expect(shown(tabs)).toBeNull();
  });

  test("ToolPalette and DockLayout: gone once they have tools, a panel or a center", () => {
    const palette = new ToolPalette().empty("No tools");
    palette.groups([{ items: [{ id: "pencil", icon: "pencil", label: "Pencil" }] }]);
    expect(shown(palette)).toBeNull();
    const dock = new DockLayout().empty("No panels");
    dock.center(new Text("work"));
    expect(shown(dock)).toBeNull();
  });
  test("keeps following the rows when the text it was first given came from an effect that runs again", () => {
    // A palette binds its note to the search in use (bindEmpty), so the
    // effect that first gave it text runs again when the search changes.
    const text = signal("No matches");
    const list = new ListView<string>().bindEmpty(text);
    expect(shown(list)).toBe("No matches");
    text.set("No symbols");
    list.rows([{ id: "a", label: "A" }]);
    expect(shown(list)).toBeNull();
    list.rows([]);
    expect(shown(list)).toBe("No symbols");
  });

  test("bindEmpty keeps following its text and the items after the text changes", () => {
    // The note is made inside bindEmpty's effect the first time; its own
    // bindings must outlive that effect's next run.
    const text = signal("No posts");
    const rows = signal([{ id: "a", label: "A" }]);
    const list = new ListView<string>().bindEmpty(text).bindRows(rows);
    expect(shown(list)).toBeNull();
    text.set("You haven't posted");
    rows.set([]);
    expect(shown(list)).toBe("You haven't posted");
    text.set("Nothing matches");
    expect(shown(list)).toBe("Nothing matches");
    rows.set([{ id: "b", label: "B" }]);
    expect(shown(list)).toBeNull();
  });
});
