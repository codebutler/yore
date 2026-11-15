// The Tests dock panel: a toolbar (Run All, Rerun Failed, Stop, a filter),
// the results as a sortable table, and beside it the selected test's detail —
// its status and time, a failure's message (expected and received values
// included) and Wren stack, and what it printed (its own lines, then the
// program's under TestRun.start/open). Widgets over the Tests model (tests-model.ts); every
// command goes back to the window through the callbacks.
import {
  Box,
  Button,
  Console,
  DataTable,
  EmptyState,
  Icon,
  Menu,
  SearchField,
  Spacer,
  SplitView,
  StatusBar,
  Text,
  Toolbar,
  computed,
  dangerColor,
  effect,
  untrack,
  foregroundColor,
  successColor,
  accentColor,
  type ConsoleEntry,
  type DataTableRow,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { ImageDiffView } from "../../sdk/gui/image-diff.ts";
import { root as reactiveRoot } from "../../sdk/std/signal.ts";
import type { Color } from "../../sdk/std/color.ts";
import type { SnapshotEntry } from "../../sdk/wren/runtime/testing/protocol.ts";
import type { TestRow, TestRowStatus, TestsModel } from "./tests-model.ts";

export interface TestsViewOptions {
  readonly model: TestsModel;
  onRunAll(): unknown;
  onRerunFailed(): unknown;
  onStop(): unknown;
  /** Run one row's test (a file-level row: its whole file). */
  onRunRow(row: TestRow): unknown;
  /** Run it under the debugger: its breakpoints stop, and so does a failure. */
  onDebugRow(row: TestRow): unknown;
  /** Show a test file's Code tab at a line. */
  onGoTo(file: string, line: number): unknown;
  /** Open a menu at a viewport point (a right-click's). */
  openMenu(x: number, y: number, menu: Menu): void;
  /** Run tests on save was switched (the panel menu's row). */
  onTestsOnSave(on: boolean): unknown;
  /** Run Tests' key, as the platform spells it ("Ctrl+;"), or null. */
  runTestsKey: string | null;
  /** Keep the picture a test drew as its snapshot `name` (a new one's Keep). */
  onAcceptSnapshot(row: TestRow, name: string): unknown;
  /** Throw away the picture a test drew for snapshot `name`. */
  onRejectSnapshot(row: TestRow, name: string): unknown;
  /** Accept every snapshot the run left for review. */
  onAcceptAllSnapshots(): unknown;
}

export interface TestsView {
  readonly root: Widget;
  /** The panel's own menu (its header's ⋯): Run tests on save, Show Details. */
  readonly menu: Menu;
}

/** How each status shows: its glyph, its tint, and where it sorts (a
 *  failure first). */
const LOOK: Record<TestRowStatus, { icon: string; color: () => Color; rank: number }> = {
  fail: { icon: "close", color: () => dangerColor(), rank: 0 },
  "new-snapshot": { icon: "plus", color: () => accentColor(), rank: 1 },
  pending: { icon: "clock", color: () => foregroundColor(0.6), rank: 2 },
  none: { icon: "clock", color: () => foregroundColor(0.35), rank: 3 },
  pass: { icon: "check", color: () => successColor(), rank: 4 },
  skip: { icon: "minus", color: () => foregroundColor(0.5), rank: 5 },
};

const STATUS_TEXT: Record<TestRowStatus, string> = {
  pass: "Passed",
  fail: "Failed",
  skip: "Skipped",
  "new-snapshot": "New snapshot",
  pending: "Running",
  none: "Not run",
};

/** A row's name: its path, or its file's name for a file-level row. */
export function testRowName(row: TestRow): string {
  return row.path.length ? row.path.join(" › ") : row.fileName;
}

/** A row's time ("12 ms"), or "" before it has one. */
export function testRowTime(row: TestRow): string {
  return row.ms === null ? "" : `${String(Math.round(row.ms))} ms`;
}

/** Where a double-click goes: a failure's line, else the test's own. */
export function testRowLine(row: TestRow): number | null {
  return row.result?.failure?.line ?? row.line;
}

/** A result's printed lines as Console entries: the test's own as stdout,
 *  the program's as info, marked "program: ". */
export function testOutputEntries(row: TestRow): ConsoleEntry[] {
  return (row.result?.output ?? []).map((line) =>
    line.source === "program"
      ? { kind: "info" as const, text: `program: ${line.text}` }
      : { kind: "stdout" as const, text: line.text },
  );
}

/** The commands for one test — a Tests row's right-click menu, a ▶'s menu:
 *  Run, Debug, and Go to Test when there is a line to go to. */
export function testCommandItems(cmds: {
  run(): unknown;
  debug(): unknown;
  goTo?: (() => unknown) | null;
}): Menu[] {
  const items = [
    new Menu("Run").icon("play").onClick(() => cmds.run()),
    new Menu("Debug").icon("bug").onClick(() => cmds.debug()),
  ];
  if (cmds.goTo !== undefined) {
    const goTo = cmds.goTo;
    items.push(new Menu("Go to Test").enabled(goTo !== null).onClick(() => goTo?.()));
  }
  return items;
}

export function createTestsView(opts: TestsViewOptions): TestsView {
  const { model } = opts;
  const busy = computed(() => {
    const phase = model.phase.get();
    return phase === "running" || phase === "waiting";
  });

  // ── Toolbar ─────────────────────────────────────────────────────────────
  const tool = (icon: string, label: string, run: () => unknown) =>
    new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label).onClick(run);
  const search = new SearchField({ placeholder: "Filter tests" })
    .w(180)
    .minW(80)
    .bindValue(model.filter)
    .onInput((text) => {
      model.filter.set(text);
    });
  const toolbar = new Toolbar().children([
    tool("play", "Run All Tests", () => opts.onRunAll())
      .shortcut(opts.runTestsKey)
      .bindEnabled(computed(() => !busy.get())),
    tool("reload", "Rerun Failed", () => opts.onRerunFailed()).bindEnabled(
      computed(() => !busy.get() && model.failed.get().length > 0),
    ),
    tool("stop", "Stop", () => opts.onStop()).bindEnabled(busy),
    tool("check", "Accept All Snapshots", () => opts.onAcceptAllSnapshots()).bindVisible(
      computed(() => model.pendingSnapshots.get() > 0),
    ),
    new Spacer(),
    search,
  ]);

  // ── The results table ───────────────────────────────────────────────────
  const rowsById = computed(() => new Map(model.rows.get().map((r) => [r.id, r])));
  const tableRows = computed<readonly DataTableRow[]>(() => {
    const selected = model.selected.get();
    return model.rows.get().map((row) => {
      const look = LOOK[row.status];
      const name = testRowName(row);
      return {
        id: row.id,
        cells: [
          new Icon(look.icon)
            .w(14)
            .h(14)
            .foreground(look.color())
            .ariaLabel(STATUS_TEXT[row.status]),
          name,
          row.fileName,
          testRowTime(row),
        ],
        // The status sorts by text ("0" fail … "5" skip): a numeric key
        // sorts descending on the first click, and a failure must lead.
        sortKeys: [String(look.rank), name, row.fileName, row.ms ?? -1],
        selected: row.id === selected,
        muted: row.status === "none" || row.status === "skip",
      };
    });
  });
  const runKey = opts.runTestsKey ? ` (${opts.runTestsKey})` : "";
  const table = new DataTable()
    .columns([
      { id: "status", header: "Status", width: 72, sortable: true, align: "center" },
      { id: "test", header: "Test", width: 230, sortable: true },
      { id: "file", header: "File", width: 120, sortable: true },
      { id: "time", header: "Time", width: 64, sortable: true, align: "right" },
    ])
    .persist("wrench.tests.table")
    .rowSelection()
    .bindData(tableRows)
    .empty(`No tests yet. Run Tests${runKey} runs every test file.`)
    .onRowClick(({ id }) => {
      model.selected.set(id);
    })
    .onRowDblClick((id) => {
      const row = rowsById.get().get(id);
      const line = row ? testRowLine(row) : null;
      if (row && line !== null) opts.onGoTo(row.file, line);
    })
    .onRowContextMenu(({ id, x, y }) => {
      const row = rowsById.get().get(id);
      if (!row) return;
      model.selected.set(id);
      const line = row.line;
      opts.openMenu(
        x,
        y,
        new Menu().replaceItems(
          testCommandItems({
            run: () => opts.onRunRow(row),
            debug: () => opts.onDebugRow(row),
            goTo: line !== null ? () => opts.onGoTo(row.file, line) : null,
          }),
        ),
      );
    })
    .grow()
    .minW(0)
    .minH(0);

  // ── The selected test's detail ──────────────────────────────────────────
  const selected = model.selectedRow;
  const output = new Console({ prompt: null }).grow().minH(0);
  // The selection changes (or its result arrives): the transcript is that
  // row's output, from the top.
  let shown: TestRow | null = null;
  output.own(
    effect(() => {
      const row = selected.get();
      if (row === shown) return;
      shown = row;
      output.clear();
      if (row) output.appendEntries(testOutputEntries(row));
    }),
  );

  const header = new Text("").style("bold").bindText(
    computed(() => {
      const row = selected.get();
      if (!row) return "";
      const time = testRowTime(row);
      return `${testRowName(row)} — ${STATUS_TEXT[row.status]}${time ? ` (${time})` : ""}`;
    }),
  );
  const fileLine = new Text("")
    .style("caption")
    .bindText(computed(() => selected.get()?.fileName ?? ""));
  const failure = computed(() => selected.get()?.result?.failure ?? null);
  const message = new Text("")
    .style("codeBlock")
    .preWrap()
    .foreground(dangerColor())
    .bindText(computed(() => failure.get()?.message ?? ""));
  const stack = new Text("")
    .style("codeBlock")
    .preWrap()
    .foreground(foregroundColor(0.7))
    .bindText(
      computed(() =>
        (failure.get()?.stack ?? []).map((f) => `at ${f.fn} (line ${String(f.line)})`).join("\n"),
      ),
    )
    .bindVisible(computed(() => (failure.get()?.stack?.length ?? 0) > 0));
  const goToLine = new Button("")
    .look("ghost")
    .bindText(computed(() => `Go to line ${String(failure.get()?.line ?? "")}`))
    .bindVisible(computed(() => !!failure.get()?.line))
    .onClick(() => {
      const row = selected.get();
      const line = failure.get()?.line;
      if (row && line) return opts.onGoTo(row.file, line);
      return;
    });
  const failureBox = new Box()
    .flexCol()
    .gap(4)
    .children([message, stack, new Box().flexRow().child(goToLine)])
    .bindVisible(computed(() => failure.get() !== null));
  // Each picture snapshot the test left for review: the stored picture
  // against the one it drew (a new one alone), with Accept and Reject. The
  // views are kept by snapshot name while the same test stays selected, so
  // accepting one leaves the others' mode and zoom as they were; another
  // test's selection builds its own.
  const snapshotsBox = new Box().flexCol().gap(10);
  interface Review {
    readonly section: Box;
    readonly caption: Text;
    readonly view: ImageDiffView;
    entry: SnapshotEntry;
    /** Ends the review's reactive root. */
    readonly dispose: () => void;
  }
  let reviews = new Map<string, Review>();
  let reviewedId: string | null = null;
  let reviewedRow: TestRow | null = null;
  // Each review lives in a reactive root of its own: made inside the
  // effect below, its view's effects would otherwise belong to that effect
  // and be disposed on its next run (a kept view would stop responding).
  const reviewOf = (entry: SnapshotEntry): Review =>
    reactiveRoot((dispose) => {
      const caption = new Text("").style("section");
      const view = new ImageDiffView()
        .onAccept(() => reviewedRow && opts.onAcceptSnapshot(reviewedRow, entry.name))
        .onReject(() => reviewedRow && opts.onRejectSnapshot(reviewedRow, entry.name))
        .h(420)
        .flexNone();
      const section = new Box().flexCol().gap(4).children([caption, view]);
      return { section, caption, view, entry, dispose };
    });
  const drop = (review: Review) => {
    review.section.dispose();
    review.dispose();
  };
  const show = (review: Review, entry: SnapshotEntry) => {
    review.entry = entry;
    review.caption.text(
      `Snapshot "${entry.name}" — ${entry.status === "new" ? "new" : "different"}`,
    );
    review.view.value(entry).acceptLabel(entry.status === "new" ? "Keep" : "Accept");
  };
  snapshotsBox.own(
    effect(() => {
      const row = selected.get();
      // Built untracked: nothing a view reads while it is made re-runs this.
      untrack(() => {
        reviewedRow = row;
        const id = row?.id ?? null;
        const kept = id === reviewedId ? reviews : new Map<string, Review>();
        reviewedId = id;
        const next = new Map<string, Review>();
        for (const entry of row?.result?.snapshots ?? []) {
          const review = kept.get(entry.name) ?? reviewOf(entry);
          if (!kept.has(entry.name) || review.entry !== entry) show(review, entry);
          next.set(entry.name, review);
        }
        snapshotsBox.replaceChildren([...next.values()].map((r) => r.section));
        for (const [name, review] of reviews) if (next.get(name) !== review) drop(review);
        reviews = next;
      });
    }),
  );
  snapshotsBox.own(() => {
    for (const review of reviews.values()) drop(review);
    reviews = new Map();
  });
  const notRun = new Text("Not run yet.").foreground(foregroundColor(0.6)).bindVisible(
    computed(() => {
      const row = selected.get();
      return row !== null && !row.result;
    }),
  );
  const outputTitle = new Text("Output").style("section").divider();
  // In a short panel the detail scrolls: the transcript keeps room for a
  // few lines (it scrolls itself) instead of shrinking to nothing.
  const outputBox = new Box()
    .flexCol()
    .grow()
    .minH(120)
    .children([outputTitle, output])
    .bindVisible(computed(() => !!selected.get()?.result));
  const detailBody = new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .grow()
    .minH(0)
    .minW(0)
    .scrollY()
    .children([header, fileLine, notRun, failureBox, snapshotsBox, outputBox])
    .bindVisible(computed(() => selected.get() !== null));
  const detail = new Box()
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .children([
      detailBody,
      new EmptyState("Select a test to see its output.").bindVisible(
        computed(() => selected.get() === null),
      ),
    ]);

  const split = new SplitView(table, detail, {
    mode: "ratio",
    persistKey: "wrench.tests.split",
    persistShown: true,
    min: 0.25,
    max: 0.8,
    defaultRatio: 0.55,
  });

  // The detail pane shows unless the user hid it: the split remembers that
  // (persistShown) and shows it as it was once it is on screen.

  // ── The panel's menu ────────────────────────────────────────────────────
  const menu = new Menu();
  menu.onOpen(() =>
    menu.replaceItems([
      new Menu("Run tests on save")
        .indicator("check")
        .checked(model.testsOnSave.get())
        .onClick(() => opts.onTestsOnSave(!model.testsOnSave.get())),
      new Menu("Show Details")
        .indicator("check")
        .checked(split.isShowB())
        .onClick(() => split.showB(!split.isShowB())),
    ]),
  );

  // ── Status bar ──────────────────────────────────────────────────────────
  const status = new StatusBar().child(new Text("").bindText(model.summary));

  const root = new Box().flexCol().grow().minH(0).minW(0).children([toolbar, split, status]);
  return { root, menu };
}
