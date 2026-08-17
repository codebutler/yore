// view-registry.ts — the Registry tab: a localStorage key/value browser +
// editor. The tree shaping is store.ts's pure dotted/colon/slash-path
// splitter over the flat key list; the localStorage reads/writes and the
// cross-tab `storage` event live in sys-driver.ts (the no-DOM gate's
// webworker lib doesn't type `localStorage` — a Window-only API).

import {
  Box,
  Label,
  TextArea,
  EmptyState,
  Tree,
  ListDetail,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../dialog.ts";
import { readAllKeys, getItem, setItem, removeItem, onStorageChange } from "./sys-driver.ts";
import {
  buildRegTree,
  regLeavesUnder,
  toTreeViewNodes,
  ancestorPathIds,
  registryValuePreview,
} from "./store.ts";
import { monBtn, monToolbar } from "./chrome.ts";

type Selection = { kind: "leaf"; key: string } | { kind: "branch"; path: string } | null;

export function buildRegistryTab(): Box {
  const keys = signal<string[]>(readAllKeys());
  const tree = computed(() => buildRegTree(keys.get()));
  const selection = signal<Selection>(null);
  const editing = signal(false);

  function refresh(): void {
    keys.set(readAllKeys());
    const sel = selection.get();
    if (sel?.kind === "leaf" && getItem(sel.key) == null) {
      selection.set(null);
      editing.set(false);
    }
  }

  // yore-tree.mon-reg-tree — 220px rail with an accent gutter (now a resizable
  // ListDetail pane A instead of a fixed-width Box — `defaultPx: 220` keeps
  // the classic width on a fresh/unpersisted profile; the tree's own flex
  // basis is superseded by ListDetail's wrapper, so no `.flexNone().w(220)`
  // here).
  const treeView = new Tree()
    .boxBorder()
    .borderRight(accent(0.3))
    .bg(accent(0.03))
    .padY(4)
    .onSelect((id, kind) => {
      selection.set(kind === "branch" ? { kind: "branch", path: id } : { kind: "leaf", key: id });
      editing.set(false);
    });
  treeView.own(
    effect(() => {
      treeView.nodes(toTreeViewNodes(tree.get(), ""));
      const sel = selection.get();
      treeView.value(sel ? (sel.kind === "leaf" ? sel.key : sel.path) : null);
    }),
  );

  // .mon-reg-count
  const countLabel = new Label()
    .mL("auto")
    .size(12)
    .opacity(0.6)
    .padR(4)
    .bindText(computed(() => `${keys.get().length} key${keys.get().length === 1 ? "" : "s"}`));

  // The classic disabled Delete face: base.css button:disabled's bg-button
  // + not-allowed cursor won over .mon-btn's class rules, and
  // .mon-btn[disabled] added opacity .4 — inline styles beat base.css here,
  // so bind all three to the disabled state explicitly.
  const delDisabled = computed(() => selection.get()?.kind !== "leaf");
  const delBtn = monBtn("Delete")
    .bindDisabled(delDisabled)
    .bindStyle(
      "opacity",
      computed(() => (delDisabled.get() ? "0.4" : "1")),
    )
    .bindStyle(
      "background",
      computed(() => (delDisabled.get() ? "var(--bg-button)" : accent(0.08))),
    )
    .bindStyle(
      "cursor",
      computed(() => (delDisabled.get() ? "var(--cursor-not-allowed)" : "var(--cursor-pointer)")),
    )
    .onClick(() => void onDelete());
  const toolbar = monToolbar()
    .child(monBtn("New Key").onClick(() => void onNewKey()))
    .child(delBtn)
    .child(monBtn("Refresh").onClick(refresh))
    .child(countLabel);

  // .mon-reg-detail
  const detail = bindWidget(() => renderDetail())
    .flexCol()
    .grow()
    .minW(0)
    .scroll()
    .padY(8)
    .padX(10)
    .gap(8);

  // .mon-reg-panes — a resizable master/detail split (was a fixed-220px
  // Box pair): `defaultPx: 220` matches the classic rail width on a
  // fresh/unpersisted profile; `detailBg: "none"` since the classic detail
  // pane painted no background of its own.
  const panes = new ListDetail(treeView, detail, {
    mode: "px",
    min: 160,
    max: 400,
    defaultPx: 220,
    persistKey: "internals.registry.split",
    detailBg: "none",
  })
    .grow()
    .minH(0);

  const root = new Box().flexCol().fill().minH(0).child(toolbar).child(panes);

  function renderDetail(): Widget {
    const sel = selection.get();
    if (!sel) return new EmptyState().osStyle().text("Select a key to view its value.");
    if (sel.kind === "branch") return renderBranchDetail(sel.path);
    return renderLeafDetail(sel.key);
  }

  // .mon-reg-keypath
  function keyPath(text: string): Label {
    return new Label()
      .size(13)
      .padY(4)
      .padX(6)
      .border(accent(0.3))
      .bg(accent(0.05))
      .wordBreak("break-all")
      .flexNone()
      .text(text);
  }
  // .mon-reg-meta
  function meta(text: string): Label {
    return new Label().size(12).opacity(0.6).flexNone().text(text);
  }

  function renderBranchDetail(path: string): Widget {
    const leaves = regLeavesUnder(tree.get(), path);
    const wrap = new Box().flexCol().gap(8);
    wrap.child(keyPath(path.split("|").join(" › ")));
    wrap.child(meta(`${leaves.length} key${leaves.length === 1 ? "" : "s"} under this branch`));
    // .mon-reg-branch-list
    const list = new Box().size(13);
    for (const k of leaves) {
      list.child(
        new Label()
          .padY(2)
          .padX(4)
          .cursor("pointer")
          .clip()
          .ellipsis()
          .hover((s) => s.bg(accent(0.1)))
          .tooltip(k)
          .text(k)
          .onClick(() => {
            selection.set({ kind: "leaf", key: k });
            editing.set(false);
          }),
      );
    }
    wrap.child(list);
    return wrap;
  }

  function renderLeafDetail(key: string): Widget {
    const raw = getItem(key);
    const wrap = new Box().flexCol().gap(8).grow().minH(0);
    wrap.child(keyPath(key));
    if (raw == null) {
      wrap.child(meta("(key no longer exists)"));
      return wrap;
    }
    wrap.child(meta(`${raw.length.toLocaleString()} chars`));

    if (editing.get()) {
      // .mon-reg-edit
      const ta = new TextArea()
        .value(raw)
        .size(13)
        .padY(6)
        .padX(8)
        .border(accent(0.4))
        .bg(accent(0.03))
        .color(fg(0.95))
        .resize("vertical")
        .minH(120)
        .grow()
        .spellcheck(false);
      queueMicrotask(() => void ta.focus());
      const actions = new Box()
        .flexRow()
        .items("center")
        .justify("end")
        .gap(6)
        .flexNone()
        .child(
          monBtn("Save").onClick(async () => {
            try {
              setItem(key, ta.getValue());
            } catch (err) {
              await alertDialog(`Failed to save: ${(err as Error).message}`, { title: "Error" });
              return;
            }
            editing.set(false);
            refresh();
          }),
        )
        .child(monBtn("Cancel").onClick(() => editing.set(false)));
      wrap.child(ta).child(actions);
      return wrap;
    }

    // .mon-reg-value
    wrap.child(
      new Label()
        .size(13)
        .padY(6)
        .padX(8)
        .border(accent(0.25))
        .bg(accent(0.03))
        .scroll()
        .whiteSpace("pre")
        .grow()
        .minH(60)
        .color(fg(0.9))
        .selectable()
        .text(registryValuePreview(raw)),
    );
    wrap.child(
      new Box()
        .flexRow()
        .items("center")
        .justify("end")
        .gap(6)
        .flexNone()
        .child(monBtn("Edit").onClick(() => editing.set(true))),
    );
    return wrap;
  }

  async function onNewKey(): Promise<void> {
    const trimmed = await promptDialog("New key (full path):", {
      title: "New key",
      okLabel: "Create",
    });
    if (!trimmed) return;
    if (
      getItem(trimmed) != null &&
      !(await confirmDialog(`Key "${trimmed}" already exists. Overwrite with empty value?`))
    )
      return;
    try {
      setItem(trimmed, "");
    } catch (err) {
      await alertDialog(`Failed to create key: ${(err as Error).message}`, { title: "Error" });
      return;
    }
    refresh();
    for (const p of ancestorPathIds(trimmed)) treeView.expand(p);
    selection.set({ kind: "leaf", key: trimmed });
    editing.set(false);
  }

  async function onDelete(): Promise<void> {
    const sel = selection.get();
    if (sel?.kind !== "leaf") return;
    if (
      !(await confirmDialog(`Delete key "${sel.key}"? This cannot be undone.`, {
        title: "Delete key",
        okLabel: "Delete",
      }))
    )
      return;
    try {
      removeItem(sel.key);
    } catch (err) {
      await alertDialog(`Failed to delete: ${(err as Error).message}`, { title: "Error" });
      return;
    }
    selection.set(null);
    editing.set(false);
    refresh();
  }

  root.own(
    onStorageChange(() => {
      if (editing.get()) {
        keys.set(readAllKeys());
        return;
      }
      refresh();
    }),
  );

  return root;
}
