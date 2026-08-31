// compat-view.ts — the Executor Compatibility Database window (issue #597):
// a toolkit rendition of ARDI's old compat_search.php. A filter bar (name
// search, category select, rating segmented) over a SplitView — the results
// DataTable on the left, the selected app's detail pane (description,
// publisher/webpage links, user-submitted compatibility comments) on the
// right. Pure UI: the data + filter logic live in compat-store.ts.

import {
  Box,
  Span,
  Para,
  Bold,
  Label,
  Link,
  Dot,
  Badge as RetainedBadge,
  RBold as RetainedBold,
  RBox as RetainedBox,
  Notice as RetainedNotice,
  Select,
  Segmented,
  SearchField,
  SectionHeader,
  SplitView,
  DataTable,
  StatusBar,
  EmptyState,
  bindWidget,
  fg,
  success,
  warn,
  danger,
  rDanger as retainedDanger,
  rForeground as retainedFg,
  rSuccess as retainedSuccess,
  rWarning as retainedWarn,
  rWindow as retainedBgWindow,
  type SelectEntry,
} from "../../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../../sdk/gui/reactive.ts";
import {
  filterEntries,
  categoriesOf,
  RATINGS,
  type CompatEntry,
  type CompatRating,
} from "./compat-store.ts";

export interface CompatViewHandle {
  root: Box;
}

// The original ARDI list page color-coded each row's rating stripe:
// green HIGH, yellow MEDIUM, red LOW, grey NONE — mapped onto theme tokens.
function ratingColor(rating: CompatRating): string {
  switch (rating) {
    case "HIGH":
      return success();
    case "MEDIUM":
      return warn();
    case "LOW":
      return danger();
    default:
      return fg(0.35);
  }
}

function retainedRatingColor(rating: CompatRating) {
  switch (rating) {
    case "HIGH":
      return retainedSuccess();
    case "MEDIUM":
      return retainedWarn();
    case "LOW":
      return retainedDanger();
    default:
      return retainedFg(0.35);
  }
}

function ratingCell(rating: CompatRating): Box {
  return new Box()
    .flexRow()
    .gap(6)
    .child(new Dot(8).bg(ratingColor(rating)))
    .child(new Span(rating));
}

// A label/value line in the detail pane; `value` may be any widget (a Link).
function detailRow(label: string, value: string | { widget: true; w: Box | Span | Link }): Box {
  const row = new Box().flexRow().items("start").gap(8);
  row.child(new Label().flexNone().w(90).color(fg(0.55)).text(label));
  if (typeof value === "string") row.child(new Label().minW(0).text(value));
  else row.child(value.w);
  return row;
}

function commentCard(c: { tested_with: string; by: string; comment: string }): Box {
  const head = new Box()
    .flexRow()
    .gap(8)
    .flexWrap("wrap")
    .size(13)
    .color(fg(0.6))
    .child(new Bold(c.tested_with).color(fg(0.8)));
  if (c.by) head.child(new Span(`— ${c.by}`));
  const card = new Box().flexCol().gap(4).p(8).bg(fg(0.04)).border(fg(0.1)).child(head);
  if (c.comment) card.child(new Para(c.comment).m(0).lineHeight(1.35));
  return card;
}

function detailPane(entry: CompatEntry): Box {
  const pane = new Box().flexCol().gap(8).p(12).scroll().minH(0).grow();

  const title = new RetainedBox()
    .flexRow()
    .items("center")
    .gap(10)
    .flexWrap("wrap")
    .child(new RetainedBold(entry.name).size(18))
    .child(
      new RetainedBadge(entry.rating)
        .bg(retainedRatingColor(entry.rating))
        .color(retainedBgWindow()),
    );
  const titleSlot = new Box();
  titleSlot.mountRetainedRoot(title);
  pane.child(titleSlot);

  if (entry.note) {
    const noticeSlot = new Box();
    noticeSlot.mountRetainedRoot(new RetainedNotice().p(8).size(13).text(entry.note));
    pane.child(noticeSlot);
  }

  const facts = new Box().flexCol().gap(4).size(14);
  if (entry.category) facts.child(detailRow("Category", entry.category));
  if (entry.publisher) facts.child(detailRow("Publisher", entry.publisher));
  if (entry.publisher_website) {
    facts.child(
      detailRow("Pub. website", {
        widget: true,
        w: new Link(entry.publisher_website, entry.publisher_website, { accented: true }).wordBreak(
          "break-all",
        ),
      }),
    );
  }
  if (entry.webpage) {
    facts.child(
      detailRow("Webpage", {
        widget: true,
        w: new Link(entry.webpage, entry.webpage, { accented: true }).wordBreak("break-all"),
      }),
    );
  }
  pane.child(facts);

  if (entry.description) {
    pane.child(new Para(entry.description).m(0).lineHeight(1.4));
  }

  pane.child(new SectionHeader("Compatibility Comments").divider().padB(2).mT(6));
  if (entry.comments.length) {
    for (const c of entry.comments) pane.child(commentCard(c));
  } else {
    pane.child(new Label().color(fg(0.5)).italic().text("No compatibility comments."));
  }

  if (entry.source_url) {
    pane.child(
      new Box()
        .mT(6)
        .size(13)
        .child(new Link(entry.source_url, "View original archived page", { accented: true })),
    );
  }
  return pane;
}

export function buildCompatView(entries: CompatEntry[]): CompatViewHandle {
  const query = signal("");
  const category = signal("");
  const rating = signal<CompatRating | "">("");
  const selected = signal<CompatEntry | null>(null);

  const filtered = computed(() =>
    filterEntries(entries, { name: query.get(), category: category.get(), rating: rating.get() }),
  );

  // ── Filter bar ──
  const catEntries: SelectEntry[] = [
    { value: "", label: "All Categories" },
    ...categoriesOf(entries).map((c) => ({ value: c, label: c })),
  ];
  const catSelect = new Select(catEntries).value("").onChange((v) => category.set(v));
  const ratingSeg = new Segmented<CompatRating | "">(
    [{ value: "" as const, label: "All" }, ...RATINGS.map((r) => ({ value: r, label: r }))],
    rating,
    { variant: "pill" },
  ).w(300);
  const search = new SearchField(query, { placeholder: "Find application" })
    .grow()
    .border(fg(0.15));
  const bar = new Box()
    .flexRow()
    .gap(8)
    .padX(8)
    .padY(6)
    .borderBottom(fg(0.12))
    .children([search, catSelect, ratingSeg]);

  // ── Results table ──
  const table = new DataTable<CompatEntry>()
    .columns([
      { id: "name", header: "Application", accessor: (r) => r.name, sortable: true },
      {
        id: "category",
        header: "Category",
        accessor: (r) => r.category ?? "",
        sortable: true,
        width: 150,
      },
      {
        id: "rating",
        header: "Rating",
        accessor: (r) => RATINGS.indexOf(r.rating),
        cell: (r) => ratingCell(r.rating),
        sortable: true,
        width: 110,
      },
    ])
    .persist("executor-compat")
    .bindData(filtered)
    .rowClass((r) => (r === selected.get() ? "is-selected" : null))
    .onRowClick((row) => {
      selected.set(row);
      table.refresh();
    });
  const listPane = new Box().relative().flexCol().minW(0).minH(0).child(table);
  listPane.child(
    new EmptyState("No matching applications", { overlay: true }).bindVisible(
      computed(() => filtered.get().length === 0),
    ),
  );

  // ── Detail pane ──
  const detail = bindWidget(() => {
    const entry = selected.get();
    return entry
      ? detailPane(entry)
      : new Label()
          .flexCol()
          .grow()
          .justify("center")
          .items("center")
          .color(fg(0.5))
          .italic()
          .text("Select an application");
  })
    .flexCol()
    .minW(0)
    .minH(0);

  const split = new SplitView(listPane, detail, {
    persistKey: "executor-compat",
    min: 220,
    defaultPx: 380,
  })
    .grow()
    .minH(0);

  // ── Status bar ──
  const status = new StatusBar().child(
    new Span().bindText(
      computed(() => {
        const n = filtered.get().length;
        return n === entries.length
          ? `${n} applications`
          : `${n} of ${entries.length} applications`;
      }),
    ),
  );

  const root = new Box().flexCol().fill().minH(0);
  root.children([bar, split, status]);
  return { root };
}
