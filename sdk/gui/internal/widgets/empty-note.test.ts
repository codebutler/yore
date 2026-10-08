// A record-driven widget's own empty state (G2): no note until it is given
// text, then a note that shows exactly while the widget has nothing.

import { describe, expect, test } from "bun:test";
import { bindPdfEngine } from "../../../platform/pdf.ts";
import { CardTable } from "../../card-table.ts";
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
import { PdfThumbnails } from "./pdf-thumbnails.ts";
import { EngineSurface } from "./engine-surface.ts";
import { CameraSource } from "./camera-source.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import { Segmented } from "./segmented.ts";
import { ToolPalette } from "./tool-palette.ts";
import { Tree } from "./tree.ts";
import { ListView } from "./list-view.ts";
import type { Widget } from "./widget.ts";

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
  const [note, ...more] = notes(root);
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
      new CardTable(),
      new Segmented([], { variant: "strip" }),
      new TabbedPane(),
      new Sidebar(),
      new PdfPages(),
      new PdfThumbnails(),
      new EngineSurface(),
      new CameraSource(),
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

  test("PdfThumbnails follows its PdfPages: shown until a document is open", () => {
    // An engine whose documents never finish opening: the note follows `open`.
    const release = bindPdfEngine({ open: () => new Promise(() => {}) });
    const pdf = new PdfPages();
    const thumbs = new PdfThumbnails().empty("No document").pages(pdf);
    expect(shown(thumbs)).toBe("No document");
    pdf.open(new Uint8Array([37, 80, 68, 70]));
    expect(shown(thumbs)).toBeNull();
    expect(shown(pdf.empty("No document"))).toBeNull();
    pdf.close();
    expect(shown(thumbs)).toBe("No document");
    release();
  });
});
