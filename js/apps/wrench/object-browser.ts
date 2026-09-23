// Object Browser panel — UI only. VB6's F2 window over the same data the
// prelude and completion read (object-model.ts `browserLibraries`): a `Tree`
// of libraries and their classes on the left, and on the right the selected
// class's members above a description strip. Double-clicking a member types
// it into the code editor. Built from shared widgets only (Tree, SplitView,
// SelectList), as Scribe's Dictionary is.

import {
  Box,
  Label,
  SelectList,
  SplitView,
  Tree,
  computed,
  effect,
  signal,
  untrack,
  buttonColor as bgButton,
  foregroundColor as fg,
  type ReadSignal,
  type SelectListItem,
  type TreeNode,
} from "../../../sdk/gui/toolkit.ts";
import type { BrowserLibrary, ModelClass } from "../../wrench-runtime/object-model.ts";

const GROUP_ICON: Readonly<Record<ModelClass["group"], string>> = {
  form: "frame",
  control: "square",
  component: "clock",
  menu: "menu",
  library: "blocks",
};

export interface ObjectBrowser {
  readonly root: SplitView;
}

export function buildObjectBrowser(
  libraries: ReadSignal<readonly BrowserLibrary[]>,
  onInsert: (text: string) => void,
): ObjectBrowser {
  // `lib:<id>` branches, `cls:<id>:<index>` leaves.
  const selectedClass = signal<string | null>(null);
  const selectedMember = signal<string | null>(null);
  const expanded = new Set(["lib:project", "lib:wrench"]);

  const tree = new Tree().grow().minH(0);
  effect(() => {
    const nodes: TreeNode[] = libraries.get().map((lib) => ({
      id: `lib:${lib.id}`,
      label: lib.label,
      icon: lib.icon,
      count: lib.classes.length,
      children: lib.classes.map((cls, index) => ({
        id: `cls:${lib.id}:${index}`,
        label: cls.name,
        icon: GROUP_ICON[cls.group],
      })),
    }));
    untrack(() => tree.nodes(nodes).expanded(expanded).value(selectedClass.get()));
  });
  tree
    .onSelect((id, kind) => {
      if (kind !== "leaf") return;
      selectedClass.set(id);
      selectedMember.set(null);
      tree.value(id);
    })
    .onToggle((id, open) => {
      if (open) expanded.add(id);
      else expanded.delete(id);
    });

  const current = computed((): ModelClass | null => {
    const id = selectedClass.get();
    if (!id) return null;
    const [, lib, index] = id.split(":");
    return libraries.get().find((l) => l.id === lib)?.classes[Number(index)] ?? null;
  });
  const members = computed((): readonly SelectListItem[] =>
    (current.get()?.members ?? []).map((m, index) => ({
      id: String(index),
      label: m.kind === "constant" ? `${m.signature} = ${m.value ?? ""}` : m.signature,
    })),
  );
  const member = computed(() => {
    const id = selectedMember.get();
    return id === null ? null : (current.get()?.members[Number(id)] ?? null);
  });
  const list = new SelectList(members, selectedMember, {
    empty: "Choose a class on the left.",
    onChange: (id) => selectedMember.set(id),
    onDblClick: (id) => {
      const cls = current.get();
      const m = cls?.members[Number(id)];
      if (!cls || !m) return;
      // Events are handlers: type the handler's name. Everything else is
      // reached through its class or object: `Text1.text`, `Keys.enter`.
      onInsert(m.kind === "event" ? m.signature : `${cls.name}.${m.signature}`);
    },
  })
    .grow()
    .minH(0)
    .scrollY()
    .size(14);

  const title = new Label()
    .weight(700)
    .size(13)
    .bindText(
      computed(() => {
        const m = member.get();
        const cls = current.get();
        if (m)
          return `${m.kind === "event" ? "Event" : m.kind[0]!.toUpperCase() + m.kind.slice(1)} ${m.signature}${m.readOnly ? " (read-only)" : ""}`;
        return cls ? `Class ${cls.name}` : "";
      }),
    );
  const body = new Label()
    .size(12)
    .color(fg(0.75))
    .lineHeight(1.3)
    .preWrap()
    .bindText(computed(() => member.get()?.description ?? current.get()?.description ?? ""));
  const details = new Box()
    .flexCol()
    .gap(2)
    .padX(8)
    .padY(6)
    .minH(0)
    .overflow("auto")
    .bg(bgButton())
    .ariaLabel("Member description")
    .children([title, body]);

  const right = new SplitView(list, details, {
    axis: "y",
    mode: "px",
    fixedPane: "b",
    defaultPx: 80,
    min: 40,
    max: 240,
    persistKey: "wrench.browser.description",
  });
  const root = new SplitView(tree, right, {
    axis: "x",
    mode: "px",
    fixedPane: "a",
    defaultPx: 180,
    min: 110,
    max: 400,
    persistKey: "wrench.browser.classes",
  });
  root.ariaLabel("Object Browser");
  return { root };
}
