// Weave view (sdk/gui toolkit, DOM-free) — the authoring side of the
// in-world web. Edits the pages of your one site (/Home/Site, served by
// net-web) as Markdown, with `<?wren ?>` script blocks supported. Surf is
// the read side; this is the write side.
//
// One fixed site per machine, auto-created — no name, no docroot picker, no
// "create" step. Pages live directly in /Home/Site as `webpage` records.
// Edits auto-save. A live preview runs the page through the same renderer
// the host uses, so scripts (e.g. the hit counter) execute as a visitor
// sees. DOM-owning wiring (CodeMirror, iframe, the New Page dialog body)
// lives in dom-host.js; the pages/preview splitters and the tree's dnd are
// the toolkit's SplitView + Tree widgets. The data model (preview-store
// observer, site seeding, tree walk, publish/mirror, page/folder VFS ops)
// lives in store.ts — this file is UI only: widget construction, tree/
// editor/dialog orchestration, and the actual DOM writes.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  TextArea,
  Select,
  StatusBar,
  StatusToggle,
  SplitView,
  Toolbar,
  ToolButton,
  TabbedPane,
  ContentFrame,
  Tree,
  Badge,
  Notice,
  Widget,
  FieldLabel,
  InlineCode,
  Para,
  Span,
  Table,
  TableRow,
  TableCell,
  Button,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { storage } from "../../app-state.js";
import { promptDialog, confirmDialog, alertDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { openApp } from "../../app-registry.js";
import { getIdentity } from "../../net-fs/identity.js";
import { SITE_ROOT } from "../../net-web/config.js";
import { wrapPageDoc, isHtmlPath } from "../../markdown.js";
import { mountEditor, wireFrame, promptNewPage } from "./dom-host.js";
import {
  EventMap,
  ensureSite,
  ensurePreviewStore,
  buildSiteTree,
  loadPageRecord,
  savePage,
  createPage,
  createFolder,
  renamePath,
  duplicatePath,
  deletePath,
  movePath,
  publishToLive,
  surfPathFor,
  buildRequestContext,
  coerceValue,
  renderPreviewSource,
  type PageRef,
  type ConsoleEntry,
  type VfsEntry,
} from "./store.ts";

const PREVIEW_DEBOUNCE_MS = 250;
const TREE_SHOWN_KEY = "cb.weave.treeShown";

// The classic per-app rules inline styles can't express: two one-off control
// tweaks. (The splitters' hit-area/hover/drag styling now lives once in the
// toolkit's SplitView component.)
const WEAVE_CSS = `
.weave-dev-view { overflow: auto; }
.weave-req-post { resize: vertical; }
.weave-publish-label { font-size: 12px; letter-spacing: 0.02em; }
.weave-text .cm-editor { height: 100%; }`;

export interface WeaveView {
  onShown(): Promise<void>;
  dispose(): void;
}

function weaveView(cx: ViewCx): { root: Window; onShown(): Promise<void>; onQuit(): void } {
  let pages: PageRef[] = [];
  let currentPath: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // The "preview store" — an in-memory shadow of the real IDB that backs
  // every preview render. Lazily seeded from kvSnapshot on first use; renders
  // + Store-tab edits/deletes/clears all operate against it, never the real
  // DB. The author tests against this sandbox; the live KV is inspected from
  // the separate Server app.
  const previewStore = new EventMap();
  let storeRefreshScheduled = false;
  // Tree state: which folders are open, and the folder new items land in
  // (a selected folder, else the open page's folder, else the site root).
  const expanded = new Set<string>();
  let selectedFolder: string | null = null;
  let treeSel: string | null = null; // mirrors cb-tree's selection for keyboard ops

  const previewingSig = signal(false);
  const treeShown = signal(storage.get(TREE_SHOWN_KEY) !== "0");
  const statusText = signal("");
  const devView = signal("preview");
  const consoleEntries = signal<ConsoleEntry[]>([]);
  const storeTick = signal(0);

  // ── Editor ──────────────────────────────────────────────────────────
  const editorHost = new Box().cls("weave-text").grow().minW(0).minH(0).clip();
  let editorHostEl: unknown = null;
  editorHost.hostEl((el) => (editorHostEl = el));
  // Mounted on first show, NOT at build: CodeMirror injects its theme into
  // the mount point's containing root, and at build time the widget isn't in
  // the window's shadow root yet — a premature mount styles the document
  // instead and the editor renders bare.
  let editor!: ReturnType<typeof mountEditor>;

  // The SplitView's ratio mode gives pane A (this wrap) the sheet-backed
  // resting `flex: 1 1 0` itself (its `tk-split-ratio-a` class) — no local
  // micro-sheet needed here anymore.
  const areaWrap = new Box().flexRow().items("stretch").minW(0).child(editorHost);

  // ── Preview pane (tabs + views) ─────────────────────────────────────
  const errorCount = computed(() => consoleEntries.get().filter((e) => e.kind === "error").length);
  const consoleBadge = new Badge()
    .mL(5)
    .bindText(computed(() => (errorCount.get() ? String(errorCount.get()) : "")))
    .bindVisible(computed(() => errorCount.get() > 0));

  const previewFrame = new ContentFrame()
    .sandbox("allow-same-origin allow-forms")
    .attr("aria-label", "Preview")
    .grow()
    .wFull()
    .minH(0)
    .noBorder()
    .boxBorder()
    .bg("var(--bg-window)");
  let frameEl: unknown = null;
  previewFrame.hostEl((el) => (frameEl = el));

  const devViewBox = () =>
    new Box().cls("weave-dev-view").grow().wFull().minH(0).boxBorder().padY(8).padX(10).size(13);

  // ── Store inspector ─────────────────────────────────────────────────
  const storeBtn = (label: string, icon: string, onClick: () => void) => {
    const b = new Button()
      .attr("type", "button")
      .minW("auto") // no dialog minimum, but keep flex items' auto content-min (unset had it)
      .inlineFlex()
      .gap(4)
      .padY(2)
      .padX(8)
      .border(fg(0.2))
      .rounded(3)
      .bg("var(--bg-button)")
      .color(fg())
      .cursor("pointer")
      .size(12)
      .hover((s) => s.bg(accent(0.12)))
      .child(new Icon(icon))
      .onClick(onClick);
    if (label) b.child(new Span().text(label));
    else b.tooltip("Delete");
    return b;
  };

  // Store inspector: a live view of the sandboxed preview store. Values are
  // click-to-edit; rows delete; "Clear all" wipes it; "Reseed from live"
  // re-snapshots the real DB. Any mutation re-renders the preview.
  const storeView = bindWidget(() => {
    storeTick.get();
    const box = new Box();
    const snap = Object.fromEntries(previewStore);

    box.child(
      new Notice()
        .mB(6)
        .padY(4)
        .padX(8)
        .color(fg(0.75))
        .size(12)
        .text("Preview store — edits stay sandboxed. Inspect the live store in Server."),
    );
    box.child(
      new Box()
        .flexRow()
        .items("stretch") // classic bar had no align-items → equal-height buttons
        .gap(6)
        .mB(8)
        .child(storeBtn("Refresh", "reload", () => storeTick.set(storeTick.get() + 1)))
        .child(
          storeBtn("Clear all", "trash", async () => {
            if (await confirmDialog("Clear the preview store? (The live store is untouched.)")) {
              previewStore.clear();
              schedulePreview();
            }
          }),
        )
        .child(
          storeBtn("Reseed from live", "download", async () => {
            previewStore.clear();
            previewStore.seeded = false;
            await ensurePreviewStore(previewStore);
            schedulePreview();
          }),
        ),
    );

    const keys = Object.keys(snap).sort();
    if (keys.length === 0) {
      box.child(new Box().color(fg(0.55)).italic().text("Store is empty."));
      return box;
    }

    const table = new Table().wFull().borderCollapse();
    for (const k of keys) {
      const td = () => new TableCell().borderBottom(fg(0.1)).padY(4).padX(6).vAlign("top");
      const tr = new TableRow()
        .child(td().weight(600).nowrap().color(accent(1)).text(k))
        .child(
          td()
            .wFull()
            .preWrap()
            .wordBreak("break-word")
            .cursor("text")
            .hover((s) => s.bg(accent(0.08)))
            .text(String(snap[k]))
            .tooltip("Click to edit")
            .onClick(async () => {
              const next = await promptDialog(`Value for "${k}"`, {
                defaultValue: String(snap[k]),
              });
              if (next == null) return;
              previewStore.set(k, coerceValue(next));
              schedulePreview();
            }),
        )
        .child(
          td()
            .align("right")
            .child(
              storeBtn("", "close", () => {
                previewStore.delete(k);
                schedulePreview();
              })
                .padY(1)
                .padX(4),
            ),
        );
      table.child(tr);
    }
    box.child(table);
    return box;
  });
  const storePane = devViewBox().child(storeView);

  // ── Request simulator ───────────────────────────────────────────────
  const reqMethodSig = signal("GET");
  const reqMethod = new Select([
    { value: "GET", label: "GET" },
    { value: "POST", label: "POST" },
  ])
    .bindValue(reqMethodSig)
    .onChange((v) => {
      reqMethodSig.set(v);
      schedulePreview();
    });
  const reqField = () =>
    new Input({ bare: true })
      .growAuto()
      .minW(0)
      .font('"Geist Mono", monospace')
      .size(12)
      .attr("spellcheck", "false");
  const reqPath = reqField()
    .placeholder("/index.md")
    .onInput(() => schedulePreview());
  const reqQuery = reqField()
    .placeholder("name=World&sort=asc")
    .onInput(() => schedulePreview());
  const reqPost = new TextArea()
    .cls("weave-req-post")
    .growAuto()
    .minW(0)
    .minH(60)
    .font('"Geist Mono", monospace')
    .size(12)
    .spellcheck(false)
    .placeholder("entry=Hello")
    .onInput(() => schedulePreview());
  const reqRow = (name: string, control: Widget, area = false) =>
    new FieldLabel()
      .flexRow()
      .items(area ? "start" : "center")
      .gap(8)
      .mB(8)
      .child(new Span().flex("0 0 70px").color(fg(0.7)).text(name))
      .child(control);
  const code = (t: string) => new InlineCode().bg(accent(0.1)).padX(3).padY(0).rounded(2).text(t);
  const reqHint = new Para()
    .color(fg(0.6))
    .size(12)
    .lineHeight(1.5)
    .child(new Span().text("Read by "))
    .child(code("Req.method"))
    .child(new Span().text(" / "))
    .child(code("Req.path"))
    .child(new Span().text(" / "))
    .child(code('Req.query("…")'))
    .child(new Span().text(" / "))
    .child(code('Req.post("…")'))
    .child(new Span().text(". Persistence (toolbar above) decides whether "))
    .child(code("Store.set"))
    .child(new Span().text(" writes hit the real store."));
  const requestPane = devViewBox()
    .child(reqRow("Method", reqMethod))
    .child(reqRow("Path", reqPath))
    .child(reqRow("Query", reqQuery))
    .child(reqRow("POST body", reqPost, true))
    .child(reqHint);

  // ── Console ─────────────────────────────────────────────────────────
  const consolePane = devViewBox().child(
    bindWidget(() => {
      const entries = consoleEntries.get();
      const box = new Box();
      if (entries.length === 0) {
        box.child(
          new Box()
            .color(fg(0.55))
            .italic()
            .text("No output yet — call Console.log(…) in a script to print here."),
        );
        return box;
      }
      for (const e of entries) {
        const row: Box =
          e.kind === "log"
            ? new Box().padY(3).padX(6).mB(2).borderLeft(fg(0.25), 3).text(e.message)
            : new Notice("error")
                .padY(4)
                .padX(6)
                .mB(4)
                .text(
                  `${e.type === 0 ? "compile" : e.type === 1 ? "runtime" : "trace"} error · line ${e.line}\n${e.message}`,
                );
        row
          .font('"Geist Mono", monospace')
          .size(12)
          .lineHeight(1.5)
          .preWrap()
          .wordBreak("break-word");
        box.child(row);
      }
      return box;
    }),
  );

  // One dev view shows, the rest hide (TabbedPane.pane wires the
  // bindVisible). The iframe ("preview") keeps its content across switches;
  // the Store view rebuilds each time it's shown. Bumping storeTick from a
  // plain "tab-change" listener (not a `devView`-observing effect) matters:
  // firing the bump reactively re-entered Solid's update batch mid-flush
  // (the store tab's rebuild touches other signals) and blew the call stack.
  // A DOM event handler runs outside that batch, exactly like the classic
  // `showDevView` it replaces.
  const devtabs = new TabbedPane(
    [
      { value: "preview", label: "Preview" },
      { value: "store", label: "Store" },
      { value: "request", label: "Request" },
      { value: "console", label: "Console", trailing: consoleBadge },
    ],
    devView,
    { variant: "subtle" },
  )
    .flexNone()
    .borderBottom(fg(0.15))
    .pane("preview", previewFrame)
    .pane("store", storePane)
    .pane("request", requestPane)
    .pane("console", consolePane)
    .on("tab-change", (e) => {
      const value = (e as CustomEvent<{ value: string }>).detail?.value;
      if (value === "store") storeTick.set(storeTick.get() + 1);
    });

  const previewPane = new Box()
    .flexCol()
    .flex("1 1 0")
    .minW(0)
    .child(devtabs)
    .child(
      new Box()
        .grow()
        .minH(0)
        .flexRow()
        .items("stretch")
        .child(previewFrame)
        .child(storePane)
        .child(requestPane)
        .child(consolePane),
    );

  // ── Pages tree ──────────────────────────────────────────────────────
  const tree = new Tree().flexNone().w(168).minW(0).dnd();
  tree.onSelect((id, kind) => {
    treeSel = id;
    if (kind === "leaf") {
      selectedFolder = null;
      void selectPage(id);
    } else {
      selectedFolder = id;
    }
  });
  tree.onToggle((id, isOpen) => {
    if (isOpen) expanded.add(id);
    else expanded.delete(id);
  });
  tree.onContext((d) => openTreeMenu(d));
  tree.onMove((sourceId, targetId) => void moveItem(sourceId, targetId));
  // Keyboard on the focused tree: Delete → Trash, F2 → rename, Enter → open.
  tree.onKeys((key, preventDefault) => {
    const sel = treeSel;
    if (!sel) return;
    if (key === "Delete" || key === "Backspace") {
      preventDefault();
      loadPageRecord(sel)
        .then((rec: VfsEntry | null) => deleteItem(sel, rec?.type === "folder"))
        .catch(() => {});
    } else if (key === "F2") {
      preventDefault();
      void renameItem(sel);
    } else if (key === "Enter") {
      preventDefault();
      loadPageRecord(sel)
        .then((rec: VfsEntry | null) => {
          if (rec && rec.type === "folder") {
            expanded.add(sel);
            void renderPageList();
          } else void selectPage(sel);
        })
        .catch(() => {});
    }
  });

  // ── Toolbar ─────────────────────────────────────────────────────────
  const publishingSig = signal(false);
  // Button's defaults (72px min-width, .1/.18 hover/active wash) are the
  // dialog-chrome face, not the cb-toolbar face — reset to the cb-toolbar >
  // button values (base.css) this control actually painted.
  const publishBtn = new Button()
    .cls("weave-publish")
    .minW(0)
    .hover((s) => s.bg(accent(0.12)))
    .active((s) => s.bg(accent(0.2)))
    .inlineFlex()
    .gap(4)
    .padY(0)
    .padL(6)
    .padR(8)
    .tooltip("Publish to the live site")
    .bindAttr(
      "disabled",
      computed(() => (publishingSig.get() ? "" : null)),
    )
    .child(new Icon("upload"))
    .child(new Span().cls("weave-publish-label").text("Publish"))
    .onClick(() => void publishSite());
  const toolBtn = (icon: string, tip: string, onClick: () => void) =>
    new ToolButton().attr("icon", "").tooltip(tip).child(new Icon(icon)).onClick(onClick);
  const toolbar = new Toolbar()
    .flexNone()
    .child(toolBtn("plus", "New page", () => void newPage(targetDir())))
    .child(toolBtn("folder", "New folder", () => void newFolder(targetDir())))
    .child(new Span().flex("1 1 auto"))
    .child(publishBtn)
    .child(toolBtn("external-link", "Open in Surf", () => void viewInSurf()));

  // ── Statusbar ───────────────────────────────────────────────────────
  const treeToggle = new StatusToggle(treeShown, {
    icon: "sidebar",
    tipOn: "Hide pages",
    tipOff: "Show pages",
  }).mR(6);
  treeToggle.own(effect(() => storage.set(TREE_SHOWN_KEY, treeShown.get() ? "1" : "0")));
  const previewToggle = new StatusToggle(previewingSig, {
    icon: (on) => (on ? "eye" : "eye-off"),
    tipOn: "Hide preview",
    tipOff: "Show preview",
  }).mL("auto");
  previewToggle.own(
    effect(() => {
      if (previewingSig.get()) void doPreview();
    }),
  );
  const status = new StatusBar()
    .cls("cb-selectable")
    .tabularNums()
    .flexNone()
    .child(treeToggle)
    .child(new Label().bindText(statusText))
    .child(previewToggle);

  // ── Assembly ────────────────────────────────────────────────────────
  const edit = new SplitView(areaWrap, previewPane, {
    mode: "ratio",
    persistKey: "cb.weave.previewSplit",
    min: 0.2,
    max: 0.8,
  })
    .grow()
    .minW(0)
    .cls("weave-edit")
    .rootCss(WEAVE_CSS)
    .bindShowB(previewingSig);

  const main = new SplitView(tree, edit, {
    persistKey: "weave.tree.w",
    min: 120,
    max: 360,
  })
    .grow()
    .minH(0)
    .bindShowA(treeShown);
  const root = new Window(cx.chrome)
    .fill()
    .minW(360)
    .minH(240)
    .child(toolbar)
    .child(main)
    .child(status);

  // Forms inside the preview iframe go nowhere on their own (the srcdoc doc
  // has no real URL) — intercept and route into the request simulator.
  wireFrame(frameEl, {
    onPost: (fields: Record<string, string>, action: string) =>
      routeFormToSimulator("POST", fields, action),
    onGet: (fields: Record<string, string>, action: string) =>
      routeFormToSimulator("GET", fields, action),
  });

  // previewStore mutations (render.js's overlay writes during a render, the
  // Store tab's edit/delete/clear/reseed) fire here. Coalesce into one
  // refresh per microtask; only re-render if the Store tab is showing.
  const unsubPreviewStore = previewStore.subscribe(() => {
    if (storeRefreshScheduled) return;
    storeRefreshScheduled = true;
    queueMicrotask(() => {
      storeRefreshScheduled = false;
      if (devView.get() === "store") storeTick.set(storeTick.get() + 1);
    });
  });

  // ── Logic (widget orchestration only — the data model lives in store.ts) ──

  function routeFormToSimulator(
    method: string,
    fields: Record<string, string>,
    action: string,
  ): void {
    const pairs = Object.entries(fields).map(([k, v]) => `${k}=${v}`);
    reqMethodSig.set(method);
    if (method === "POST") {
      reqPost.value(pairs.join("\n"));
      reqQuery.value("");
    } else {
      reqQuery.value(pairs.join("&"));
      reqPost.value("");
    }
    // Empty action means "submit to the current document URL" — clear the
    // path so the renderer falls back to the current page's rel.
    reqPath.value(action || "");
    void doPreview();
  }

  async function refresh(): Promise<void> {
    await ensureSite();
    await renderPageList();
    if (!currentPath || !pages.some((p) => p.path === currentPath)) {
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages[0];
      if (idx) await selectPage(idx.path);
      else {
        currentPath = null;
        editor.setValue("");
        editor.setReadOnly(true);
      }
    }
    updateStatus();
  }

  async function renderPageList(): Promise<void> {
    const built = await buildSiteTree(SITE_ROOT);
    pages = built.pages;
    tree.nodes(built.nodes).expanded(expanded);
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  async function selectPage(path: string): Promise<void> {
    currentPath = path;
    tree.value(path);
    treeSel = path;
    const rec = await loadPageRecord(path);
    editor.setValue(rec && typeof rec.body === "string" ? rec.body : "");
    editor.setLanguage(isHtmlPath(path) ? "html" : "markdown");
    editor.setReadOnly(false);
    // Page-specific simulator state doesn't apply to the new page — reset so
    // the preview starts as a plain GET of it.
    resetSimulator();
    if (previewingSig.get()) void doPreview();
    updateStatus();
  }

  // Reset the request simulator to a plain GET of the current page (silent —
  // the caller decides whether to re-render).
  function resetSimulator(): void {
    reqMethodSig.set("GET");
    reqPath.value("");
    reqQuery.value("");
    reqPost.value("");
  }

  function scheduleSave(): void {
    markStatus("Editing…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void doSave(), 500);
  }

  async function doSave(): Promise<void> {
    if (!currentPath) return;
    const ok = await savePage(currentPath, editor.getValue());
    markStatus(ok ? "Saved" : "Save failed");
  }

  async function newPage(dir = SITE_ROOT): Promise<void> {
    const res = await promptNewPage();
    if (!res) return;
    await doSave();
    const created = await createPage(dir, res.title, res.ext);
    if (!created) return;
    if (dir !== SITE_ROOT) expanded.add(dir);
    await renderPageList();
    await selectPage(created.path);
    editor.focus();
  }

  // The folder new items land in: an explicitly selected folder, else the
  // open page's folder, else the site root.
  function targetDir(): string {
    if (selectedFolder) return selectedFolder;
    if (currentPath) {
      const slash = currentPath.lastIndexOf("/");
      return slash > 0 ? currentPath.slice(0, slash) : SITE_ROOT;
    }
    return SITE_ROOT;
  }

  async function newFolder(dir = SITE_ROOT): Promise<void> {
    const name = await promptDialog("Folder name", {
      title: "New Folder",
      okLabel: "Create",
      trim: true,
    });
    if (name == null) return;
    const path = await createFolder(dir, name);
    if (!path) return;
    if (dir !== SITE_ROOT) expanded.add(dir);
    expanded.add(path);
    selectedFolder = path;
    await renderPageList();
    tree.value(path);
    treeSel = path;
  }

  // Rename a page or folder in place (within its parent).
  async function renameItem(path: string): Promise<void> {
    if (!path) return;
    const slash = path.lastIndexOf("/");
    const oldName = path.slice(slash + 1);
    const next = await promptDialog("New name", {
      title: "Rename",
      defaultValue: oldName,
      okLabel: "Rename",
      trim: true,
    });
    if (next == null) return;
    const result = await renamePath(path, next, doSave);
    if (result.kind === "no-op" || result.kind === "error") return;
    if (result.kind === "conflict") {
      await alertDialog(`"${result.to.split("/").pop()}" already exists here.`);
      return;
    }
    // Keep the open page / expansion pointed at the new path.
    if (currentPath === path) currentPath = result.to;
    else if (currentPath && currentPath.startsWith(path + "/")) {
      currentPath = result.to + currentPath.slice(path.length);
    }
    if (expanded.delete(path)) expanded.add(result.to);
    await renderPageList();
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  async function duplicatePage(path: string): Promise<void> {
    if (!path) return;
    const dst = await duplicatePath(path, doSave);
    if (!dst) return;
    await renderPageList();
    await selectPage(dst);
  }

  async function deleteItem(path: string, isFolder: boolean): Promise<void> {
    if (!path) return;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const ok = await confirmDialog(
      isFolder
        ? `Move folder "${name}" and everything in it to the Trash?`
        : `Move "${name}" to the Trash?`,
    );
    if (!ok) return;
    if (!(await deletePath(path))) return;
    expanded.delete(path);
    if (currentPath === path || (currentPath && currentPath.startsWith(path + "/"))) {
      currentPath = null;
    }
    if (selectedFolder === path) selectedFolder = null;
    await renderPageList();
    if (!currentPath) {
      // Open whatever's left (prefer the root index), or clear the editor.
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages[0];
      if (idx) await selectPage(idx.path);
      else {
        editor.setValue("");
        editor.setReadOnly(true);
        tree.value(null);
        treeSel = null;
      }
    }
    updateStatus();
  }

  // Drag-drop move: source page/folder → target folder (null = site root).
  async function moveItem(sourceId: string, targetId: string | null): Promise<void> {
    const result = await movePath(sourceId, targetId, doSave);
    if (result.kind === "no-op" || result.kind === "error") return;
    if (result.kind === "conflict") {
      await alertDialog(`"${result.to.split("/").pop()}" already exists there.`);
      return;
    }
    if (currentPath === sourceId) currentPath = result.to;
    else if (currentPath && currentPath.startsWith(sourceId + "/")) {
      currentPath = result.to + currentPath.slice(sourceId.length);
    }
    if (expanded.delete(sourceId)) expanded.add(result.to);
    if (targetId) expanded.add(targetId);
    await renderPageList();
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  // Right-click menu, tailored to what was clicked (page / folder / empty).
  function openTreeMenu(d: { kind: string; id: string; x: number; y: number }): void {
    let items;
    if (d.kind === "leaf") {
      items = [
        { label: "Open in Surf", icon: "px-external-link", action: () => void viewInSurf(d.id) },
        { label: "Rename", icon: "px-edit", action: () => void renameItem(d.id) },
        { label: "Duplicate", icon: "px-copy", action: () => void duplicatePage(d.id) },
        { separator: true },
        { label: "Delete", icon: "px-trash", action: () => void deleteItem(d.id, false) },
      ];
    } else if (d.kind === "branch") {
      items = [
        { label: "New Page", icon: "px-plus", action: () => void newPage(d.id) },
        { label: "New Folder", icon: "px-folder", action: () => void newFolder(d.id) },
        { separator: true },
        { label: "Rename", icon: "px-edit", action: () => void renameItem(d.id) },
        { label: "Delete", icon: "px-trash", action: () => void deleteItem(d.id, true) },
      ];
    } else {
      items = [
        { label: "New Page", icon: "px-plus", action: () => void newPage(SITE_ROOT) },
        { label: "New Folder", icon: "px-folder", action: () => void newFolder(SITE_ROOT) },
      ];
    }
    openMenu({ x: d.x, y: d.y, items });
  }

  function schedulePreview(): void {
    if (!previewingSig.get()) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void doPreview(), PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses —
  // always against the sandbox overlay. Errors and Console.log calls are
  // collected and shown in the Console tab.
  async function doPreview(): Promise<void> {
    if (!previewingSig.get()) return;
    const rel = "/" + (currentPath ? currentPath.split("/").pop() : "");
    const sim = readSimulator(rel);
    await ensurePreviewStore(previewStore);
    const { html, entries } = await renderPreviewSource(editor.getValue(), sim, previewStore);
    previewFrame.srcdoc(wrapPageDoc(html, { html: isHtmlPath(currentPath || "") }));
    consoleEntries.set(entries);
  }

  // Build the request context from the Request-simulator fields.
  function readSimulator(rel: string) {
    return buildRequestContext(
      reqMethodSig.get(),
      reqPath.getValue(),
      reqQuery.getValue(),
      reqPost.getValue(),
      rel,
    );
  }

  // Publish: mirror SITE_ROOT → PUBLIC_ROOT so net-web serves the latest
  // edits to peers. Always a full reset. The KV store is unaffected.
  let publishing = false;
  async function publishSite(): Promise<void> {
    if (publishing) return;
    publishing = true;
    publishingSig.set(true);
    try {
      await doSave();
      const r = await publishToLive();
      const parts = [];
      if (r.written) parts.push(`${r.written} page${r.written === 1 ? "" : "s"}`);
      if (r.removed) parts.push(`${r.removed} removed`);
      markStatus(parts.length ? `Published — ${parts.join(", ")}` : "Published");
    } catch (e) {
      console.warn("[weave] publish failed:", e);
      markStatus("Publish failed");
    } finally {
      publishing = false;
      publishingSig.set(false);
    }
  }

  // Open the current page in Surf at its real surf:// address.
  async function viewInSurf(path = currentPath): Promise<void> {
    if (!path) return;
    await doSave();
    let pubkey: string | null = null;
    try {
      pubkey = (await getIdentity()).pubkey;
    } catch {
      /* no identity → no-op */
    }
    if (!pubkey) return;
    openApp("surf", { url: "surf://" + pubkey + surfPathFor(path) });
  }

  function updateStatus(): void {
    const n = pages.length;
    statusText.set(`${n} page${n === 1 ? "" : "s"}`);
  }

  function markStatus(text: string): void {
    statusText.set(text);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, 1200);
  }

  function onQuit(): void {
    clearTimeout(saveTimer);
    clearTimeout(statusTimer);
    clearTimeout(previewTimer);
    editor?.destroy();
    unsubPreviewStore();
  }

  async function onShown(): Promise<void> {
    if (!editor) {
      editor = mountEditor(editorHostEl, () => {
        scheduleSave();
        schedulePreview();
      });
    }
    await refresh();
  }

  return { root, onShown, onQuit };
}

export function buildWeaveView(chrome: WindowChrome): WeaveView & { onQuit(): void } {
  return mountView(chrome, weaveView);
}
