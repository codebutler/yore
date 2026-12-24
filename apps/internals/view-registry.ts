// view-registry.ts — the Registry tab: a localStorage key/value browser +
// editor. The tree shaping is store.ts's pure dotted/colon/slash-path
// splitter over the flat key list; the localStorage reads/writes and the
// cross-tab `storage` event live in sys-driver.ts (the no-DOM gate's
// webworker lib doesn't type `localStorage` — a Window-only API).

import {
  AddressField,
  Box,
  CodeEditor,
  EmptyState,
  Tree,
  ListDetail,
  signal,
  computed,
  effect,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  autoLength,
  type Widget,
  type Window,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { readAllKeys, getItem, setItem, removeItem, onStorageChange } from "./sys-driver.ts";
import {
  buildRegTree,
  regLeavesUnder,
  toTreeViewNodes,
  ancestorPathIds,
  regCrumbs,
  regKeySuggestions,
  registryValuePreview,
  registryValueLanguage,
  jsonFoldRanges,
  REGISTRY_LARGE_THRESHOLD,
} from "./store.ts";
import { monBtn, monToolbar } from "./chrome.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

type Selection = { kind: "leaf"; key: string } | { kind: "branch"; path: string } | null;

// `win` is Internals' own window: the registry's save/create/delete dialogs
// are questions about what this window is showing, so they open as sheets on
// it rather than blocking the whole desktop.
export function buildRegistryTab(win: Window): Box {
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
    .background(accent(0.03))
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
  const countLabel = new Text()
    .mL(autoLength())
    .size(12)
    .opacity(0.6)
    .padR(4)
    .bindText(
      computed(() => `${String(keys.get().length)} key${keys.get().length === 1 ? "" : "s"}`),
    );

  // The classic disabled Delete face: base.css button:disabled's bg-button
  // + not-allowed cursor won over .mon-btn's class rules, and
  // .mon-btn[disabled] added opacity .4 — inline styles beat base.css here,
  // so bind all three to the disabled state explicitly.
  const delDisabled = computed(() => selection.get()?.kind !== "leaf");
  const delBtn = monBtn("Delete")
    .bindEnabled(computed(() => !delDisabled.get()))
    .bindBackground(computed(() => (delDisabled.get() ? bgButton() : accent(0.08))))
    .onClick(() => void onDelete());
  // Where you are, regedit-style: the selection's branches as crumbs (each
  // selects that branch), and a key typed (with suggestions) to go to it.
  const address = new AddressField({
    label: "Key",
    typeLabel: "Type a key",
    browseLabel: "Show the selected key",
  })
    .placeholder("Type a key")
    .grow()
    .minW(80)
    .onNavigate((path) => {
      selection.set({ kind: "branch", path });
      editing.set(false);
    })
    .onInput((text) =>
      address.completions(
        regKeySuggestions(keys.get(), text).map((key) => ({ address: key, label: key })),
      ),
    )
    .onSubmit((text) => {
      const key = text.trim();
      if (getItem(key) == null) {
        address.edit(text);
        return;
      }
      selection.set({ kind: "leaf", key });
      editing.set(false);
      for (const path of ancestorPathIds(key)) treeView.expand(path);
    });
  address.own(
    effect(() => {
      const sel = selection.get();
      address
        .value(sel ? (sel.kind === "leaf" ? `key:${sel.key}` : `branch:${sel.path}`) : "")
        .crumbs(sel ? regCrumbs(sel) : [])
        .editText(sel?.kind === "leaf" ? sel.key : "");
    }),
  );

  const toolbar = monToolbar()
    .child(monBtn("New Key").onClick(() => void onNewKey()))
    .child(delBtn)
    .child(monBtn("Refresh").onClick(refresh))
    .child(address)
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
  // fresh/unpersisted profile.
  const panes = new ListDetail(treeView, detail, {
    min: 160,
    max: 400,
    defaultPx: 220,
    persistKey: "internals.registry.split",
  });

  const root = new Box().flexCol().fill().minH(0).child(toolbar).child(panes);

  function renderDetail() {
    const sel = selection.get();
    if (!sel) return new EmptyState("No key selected");
    if (sel.kind === "branch") return renderBranchDetail(sel.path);
    return renderLeafDetail(sel.key);
  }

  // .mon-reg-keypath
  function keyPath(text: string): Text {
    return new Text()
      .size(13)
      .padY(4)
      .padX(6)
      .border(accent(0.3))
      .background(accent(0.05))
      .wordBreak("break-all")
      .flexNone()
      .text(text);
  }
  // .mon-reg-meta
  function meta(text: string): Text {
    return new Text().size(12).opacity(0.6).flexNone().text(text);
  }

  function renderBranchDetail(path: string): Widget {
    const leaves = regLeavesUnder(tree.get(), path);
    const wrap = new Box().flexCol().gap(8);
    wrap.child(keyPath(path.split("|").join(" › ")));
    wrap.child(
      meta(`${String(leaves.length)} key${leaves.length === 1 ? "" : "s"} under this branch`),
    );
    // .mon-reg-branch-list
    const list = new Box().size(13);
    for (const k of leaves) {
      list.child(
        new Text()
          .padY(2)
          .padX(4)
          .cursor("pointer")
          .clip()
          .ellipsis()
          .hover(new Style().background(accent(0.1)))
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

  function valueEditor(raw: string, text: string): CodeEditor {
    return new CodeEditor()
      .language(registryValueLanguage(raw))
      .lineNumbers()
      .doc(text)
      .foldRanges(jsonFoldRanges(text))
      .background(accent(0.03))
      .grow();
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
      // A code editor: JSON values highlight, match brackets and fold.
      const ta = valueEditor(raw, raw).border(accent(0.4)).minH(120);
      ta.onChange((text) => void ta.foldRanges(jsonFoldRanges(text)));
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
              await alertDialog(`Couldn’t save: ${(err as Error).message}`, {
                parent: win,
                title: "Registry",
              });
              return;
            }
            editing.set(false);
            refresh();
          }),
        )
        .child(
          monBtn("Cancel").onClick(() => {
            editing.set(false);
          }),
        );
      wrap.child(ta).child(actions);
      return wrap;
    }

    // .mon-reg-value — read-only, pretty-printed; a large value is a note.
    const preview = registryValuePreview(raw);
    wrap.child(
      raw.length > REGISTRY_LARGE_THRESHOLD
        ? new Text()
            .size(13)
            .padY(6)
            .padX(8)
            .border(accent(0.25))
            .background(accent(0.03))
            .grow()
            .minH(60)
            .foreground(fg(0.9))
            .text(preview)
        : valueEditor(raw, preview).readOnly(true).border(accent(0.25)).minH(60),
    );
    wrap.child(
      new Box()
        .flexRow()
        .items("center")
        .justify("end")
        .gap(6)
        .flexNone()
        .child(
          monBtn("Edit").onClick(() => {
            editing.set(true);
          }),
        ),
    );
    return wrap;
  }

  async function onNewKey(): Promise<void> {
    const trimmed = await promptDialog("New key (full path):", {
      parent: win,
      title: "New Key",
      okLabel: "Create",
    });
    if (!trimmed) return;
    if (
      getItem(trimmed) != null &&
      !(await confirmDialog(`Replace “${trimmed}” with an empty key?`, {
        parent: win,
        title: "Replace Key",
        okLabel: "Replace",
        destructive: true,
      }))
    )
      return;
    try {
      setItem(trimmed, "");
    } catch (err) {
      await alertDialog(`Couldn’t create the key: ${(err as Error).message}`, {
        parent: win,
        title: "Registry",
      });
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
        parent: win,
        title: "Delete Key",
        okLabel: "Delete",
        destructive: true,
      }))
    )
      return;
    try {
      removeItem(sel.key);
    } catch (err) {
      await alertDialog(`Couldn’t delete the key: ${(err as Error).message}`, {
        parent: win,
        title: "Registry",
      });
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
