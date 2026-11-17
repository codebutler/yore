// Atlas's Find panel: a search field over the index (cities, highways, pins,
// typed coordinates), one list with a header row per group, and Go To. The
// field keeps the focus while the arrows move the list's selection, like a
// combobox; Enter and double-click go to the place, so does the button.

import {
  Box,
  Button,
  ListView,
  SearchField,
  Text,
  type DockTree,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { computed, effect, signal, untrack } from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import { countLine, findRows, firstHit, goToTarget, moveSelection } from "../find-model.ts";
import { search, type Hit } from "../search-index.ts";

const HINT = "Type a city, a highway, or lat, lon.";

export function buildFindPanel(ctx: AtlasContext): Widget {
  const query = signal("");
  const selected = signal<string | null>(null);

  // null while the index has not arrived and there is something to look for.
  const result = computed(() => {
    const q = query.get().trim();
    const idx = ctx.index.get();
    if (!q) return { loading: false, found: null };
    if (!idx) return { loading: true, found: null };
    return { loading: false, found: search(idx, q) };
  });
  const rows = computed(() => {
    const found = result.get().found;
    return found ? findRows(found) : [];
  });

  // A new list starts with its first hit chosen, so Enter always has a target.
  effect(() => {
    const r = rows.get();
    untrack(() => {
      selected.set(firstHit(r));
    });
  });
  // The index may be missing because its first request failed.
  effect(() => {
    if (query.get().trim() && !ctx.index.get())
      untrack(() => {
        ctx.ensureIndex();
      });
  });

  const countText = computed(() => {
    const r = result.get();
    if (!query.get().trim()) return HINT;
    if (r.loading) return "Loading places…";
    return countLine(r.found?.total ?? 0);
  });

  /** The one place Go To happens: the map goes there and shows the place's callout. */
  const goTo = (hit: Hit): void => {
    ctx.engine.goTo(hit);
    ctx.engine.showCallout(hit);
  };
  const run = (): void => {
    const hit = goToTarget(rows.get(), selected.get());
    if (hit) goTo(hit);
  };

  const field = new SearchField({ placeholder: "City, highway or lat, lon", magnifier: false })
    .bindValue(query)
    .onInput((v) => {
      query.set(v);
    })
    .onEnter(() => {
      run();
    })
    .onKeys((k) => {
      if (k.kind !== "down") return;
      const dir = k.key === "ArrowDown" ? 1 : k.key === "ArrowUp" ? -1 : 0;
      if (!dir) return;
      k.preventDefault();
      selected.set(
        moveSelection(
          rows.get(),
          untrack(() => selected.get()),
          dir,
        ),
      );
    });

  const list = new ListView<string>()
    .grow()
    .minH(0)
    .bordered(true)
    .bindRows(
      computed(() =>
        rows.get().map((r) => ({
          id: r.id,
          label: r.label,
          detail: r.detail || undefined,
          marks: r.marks,
          muted: r.header,
        })),
      ),
    )
    .bindValue(selected)
    .onChange((id) => {
      if (id.startsWith("hdr:")) return;
      selected.set(id);
    })
    .onItemDoubleClick((id) => {
      const hit = rows.get().find((r) => r.id === id)?.hit;
      if (hit) goTo(hit);
    });

  const goButton = new Button("Go To")
    .bindEnabled(computed(() => rows.get().some((r) => !r.header)))
    .onClick(() => {
      run();
    });

  // ⌘F and bringing the tab to the front put the caret in the field.
  const focusField = (): void => {
    setTimeout(() => field.focus(), 0);
  };
  field.own(
    effect(() => {
      if (ctx.findRequested.get() > 0) untrack(focusField);
    }),
  );
  let inFront = true; // built the first time it shows
  ctx.dock.onLayoutChange(() => {
    const now = findInFront(ctx);
    if (now && !inFront) focusField();
    inFront = now;
  });
  focusField();

  return new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .grow()
    .minH(0)
    .children([
      field,
      new Text().opacity(0.7).size(13).bindText(countText),
      list,
      new Box().flexRow().justify("end").child(goButton),
    ]);
}

function findInFront(ctx: AtlasContext): boolean {
  const value = ctx.dock.value();
  if (value.hidden.includes("find")) return false;
  if (value.floating.some((f) => f.panel === "find")) return true;
  return activeIn(value.root, "find");
}

function activeIn(node: DockTree, panel: string): boolean {
  if (node.kind === "tabs") return node.active === panel;
  if (node.kind === "split") return node.children.some((c) => activeIn(c, panel));
  return false;
}
