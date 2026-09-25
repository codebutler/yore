// The Menu Editor panel (F6) — widgets only. The active form's titlebar menu
// as a Tree (drag to reorder or move into a submenu, F2 to retype an item's
// text) over a PropertyGrid for the selected item, with a toolbar for the
// commands a tree cannot express by dragging. Every change goes through the
// form store, which records it as one named History step; the designer's
// titlebar preview and the running form's menu read the same model.
//
// It replaces VB6's Menu Editor dialog (a flat caption list indented with
// "…" and arrow buttons): a tree shows the structure it edits, and the grid
// is the same Properties control the rest of Wrench uses.

import {
  Box,
  PropertyGrid,
  SplitView,
  ToolButton,
  Toolbar,
  ToolbarSeparator,
  Tree,
  computed,
  effect,
  signal,
  untrack,
  type PropertySection,
  type PropertyValues,
  type TreeNode,
} from "../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import {
  menuChildren,
  menuTree,
  type MenuNode,
  type MenuPropKey,
} from "../../sdk/wren/runtime/menu-model.ts";
import type { WrenchStore } from "./store.ts";

export interface MenuEditorOptions {
  /** Open the item's Click handler in the Code tab (created when missing). */
  readonly viewCode: (id: string) => void;
  /** A refused edit's reason. */
  readonly onRejected: (message: string) => void;
  readonly environment: () => UiEnvironment;
  /** Read-only (a Run, a peer with no host). */
  readonly locked: { get(): boolean };
}

const SEPARATOR_LABEL = "────────";

const SECTIONS: readonly PropertySection[] = [
  {
    id: "item",
    specs: [
      { key: "text", label: "Text", kind: "text", description: "What the menu shows." },
      {
        key: "name",
        label: "(Name)",
        kind: "text",
        description:
          "The item's name in code: FileOpen.checked = true. Its Click handler is <Name>_Click(event) unless Handler names another method. It follows the text until you rename it.",
      },
      {
        key: "checked",
        label: "Checked",
        kind: "boolean",
        description: "Shows a check mark beside the item.",
      },
      {
        key: "enabled",
        label: "Enabled",
        kind: "boolean",
        description: "A disabled item is greyed and its shortcut does nothing.",
      },
      {
        key: "visible",
        label: "Visible",
        kind: "boolean",
        description:
          "A hidden item is left out of the titlebar menu. popup still shows a hidden item's own items, so a hidden top-level item makes a handy popup menu.",
      },
      {
        key: "shortcut",
        label: "Shortcut",
        kind: "text",
        description:
          "A key that clicks the item while its form is focused: Ctrl+S, Ctrl+Shift+Z, Alt+X, F5. Ctrl means ⌘ on a Mac.",
      },
      {
        key: "handler",
        label: "Handler",
        kind: "text",
        description:
          "A method on the form that handles Click instead of <Name>_Click — give several items the same one (recent files). event.sender is the item that was picked.",
      },
      { key: "tag", label: "Tag", kind: "text", description: "Free text for your code." },
    ],
  },
];

export function buildMenuEditor(store: WrenchStore, opts: MenuEditorOptions): Box {
  const selected = signal<string | null>(null);
  const menus = store.menus;
  // A selection the model no longer has (deleted, undone) is none.
  const current = computed(() => {
    const id = selected.get();
    return id ? (menus.get().find((m) => m.id === id) ?? null) : null;
  });

  const toNode = (node: MenuNode): TreeNode => {
    const m = node.item;
    return {
      id: m.id,
      label: m.separator ? SEPARATOR_LABEL : m.text || "(no text)",
      ...(m.separator ? { renamable: false } : {}),
      ...(m.visible ? {} : { muted: true }),
      ...(node.children.length ? { children: node.children.map(toNode) } : {}),
    };
  };
  const nodes = computed(() => menuTree(menus.get()).map(toNode));
  const parents = computed(() =>
    menus
      .get()
      .filter((m) => !m.separator)
      .map((m) => m.id),
  );

  function focusAfter(id: string | null): void {
    if (id) selected.set(id);
  }
  /** A new item (or separator) just after the selected one, or last. */
  function add(separator: boolean): void {
    const at = current.get();
    const place = at
      ? {
          parent: at.parent ?? null,
          index: menuChildren(menus.get(), at.parent ?? null).indexOf(at) + 1,
        }
      : { parent: null, index: menuChildren(menus.get(), null).length };
    focusAfter(store.addMenu(place.parent, place.index, separator));
  }
  /** A new item at the end of the selected item's submenu. */
  function addChild(): void {
    const at = current.get();
    if (!at || at.separator) return;
    focusAfter(store.addMenu(at.id, menuChildren(menus.get(), at.id).length));
  }

  const tree = new Tree()
    .grow()
    .minH(0)
    .ariaLabel("Menu items")
    .onSelect((id) => selected.set(id))
    .onRename((id, text) => {
      const message = store.setMenuProp(id, "text", text);
      if (message) opts.onRejected(message);
    })
    // Anything goes anywhere except into a separator (it holds nothing).
    .sortable((move) => move.parent === null || parents.get().includes(move.parent))
    .onReorder((move) => void store.moveMenu(move.id, move.parent, move.index))
    .onKeys((key, preventDefault) => {
      const at = current.get();
      if (at && (key === "Delete" || key === "Backspace")) {
        preventDefault();
        store.deleteMenus([at.id]);
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      selected.set(detail.id);
      const item = menus.get().find((m) => m.id === detail.id);
      if (!item) return;
      openContextMenu(
        detail.x,
        detail.y,
        [
          ...(item.separator
            ? []
            : [
                { label: "View Code", iconName: "script", action: () => opts.viewCode(item.id) },
                { label: "Add Submenu Item", iconName: "plus", action: addChild },
                { separator: true },
              ]),
          { label: "Delete", iconName: "trash", action: () => store.deleteMenus([item.id]) },
        ],
        opts.environment(),
      );
    });
  tree.own(
    effect(() => {
      const list = nodes.get();
      const value = current.get()?.id ?? null;
      const open = parents.get();
      untrack(() => tree.nodes(list).expanded(open).value(value));
    }),
  );

  const values = computed<PropertyValues>(() => {
    const m = current.get();
    const none: PropertyValues = {};
    if (!m || m.separator) return none;
    const record: PropertyValues = {
      text: m.text,
      name: m.name,
      checked: m.checked,
      enabled: m.enabled,
      visible: m.visible,
      shortcut: m.shortcut ?? "",
      handler: m.handler ?? "",
      tag: m.tag,
    };
    return record;
  });
  const grid = new PropertyGrid({ persistKey: "wrench.menu-editor" })
    .bindSections(computed(() => (current.get() && !current.get()!.separator ? SECTIONS : [])))
    .bindValues(values)
    .onEdit((edit) => {
      const id = current.get()?.id;
      // Text fields preview every keystroke; the model changes on commit.
      if (!id || edit.phase !== "commit") return;
      const value = typeof edit.value === "boolean" ? edit.value : String(edit.value ?? "");
      const message = store.setMenuProp(id, edit.key as MenuPropKey, value);
      if (message) opts.onRejected(message);
    });

  const tool = (icon: string, tip: string, run: () => void) =>
    new ToolButton().icon(icon).tooltip(tip).ariaLabel(tip).onClick(run);
  const none = computed(() => current.get() === null);
  const cannot = (step: "up" | "down" | "indent" | "outdent") =>
    computed(() => {
      const at = current.get();
      menus.get();
      return !at || !store.canStepMenu(at.id, step);
    });
  const step = (s: "up" | "down" | "indent" | "outdent") => () => {
    const at = current.get();
    if (at) store.stepMenu(at.id, s);
  };
  const toolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Menu Editor")
    .children([
      tool("plus", "Add Item", () => add(false)),
      tool("minus", "Add Separator", () => add(true)),
      tool("trash", "Delete", () => {
        const at = current.get();
        if (at) store.deleteMenus([at.id]);
      }).bindEnabled(computed(() => !none.get())),
      new ToolbarSeparator(),
      tool("arrow-up", "Move Up", step("up")).bindEnabled(computed(() => !cannot("up").get())),
      tool("arrow-down", "Move Down", step("down")).bindEnabled(
        computed(() => !cannot("down").get()),
      ),
      tool("arrow-left", "Outdent (out of its submenu)", step("outdent")).bindEnabled(
        computed(() => !cannot("outdent").get()),
      ),
      tool("arrow-right", "Indent (into the submenu above)", step("indent")).bindEnabled(
        computed(() => !cannot("indent").get()),
      ),
      new ToolbarSeparator(),
      tool("script", "View Code", () => {
        const at = current.get();
        if (at && !at.separator) opts.viewCode(at.id);
      }).bindEnabled(computed(() => !(!current.get() || current.get()!.separator))),
    ]);

  const split = new SplitView(tree, grid, {
    axis: "y",
    mode: "px",
    fixedPane: "b",
    defaultPx: 220,
    min: 120,
    max: 480,
    persistKey: "wrench.menu-editor.split",
  });
  return new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Menu Editor")
    .children([toolbar, split])
    .bindInert(computed(() => opts.locked.get()));
}
