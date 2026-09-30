import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Spin view (sdk/gui toolkit, DOM-free) — the authoring side of the
// in-world web. Edits the pages of your one site (/Home/Site, served by
// net-web) as Markdown, with `<?wren ?>` script blocks supported. Surf is
// the read side; this is the write side.
//
// One fixed site per machine, auto-created — no name, no docroot picker, no
// "create" step. Pages live directly in /Home/Site as `webpage` records.
// Edits auto-save. A live preview runs the page through the same renderer
// the host uses, so scripts (e.g. the hit counter) execute as a visitor
// sees. The editor is the toolkit's `CodeEditor` widget (CodeMirror,
// lazily mounted); the New Page dialog is a `customDialog` (sdk/system/dialog.ts);
// the preview iframe's form/link interception is owned by the retained
// WebView capability, so this app receives only typed navigation values. The
// pages/preview splitters and the
// tree's dnd are the toolkit's SplitView + Tree widgets. The data model
// (preview-store observer, site seeding, tree walk, publish/mirror,
// page/folder VFS ops) lives in store.ts — this file is UI only: widget
// construction and tree/editor/dialog orchestration.

import {
  Box,
  Label,
  Icon,
  Input,
  TextArea,
  Select,
  StatusBar,
  Spacer,
  StatusToggle,
  SplitView,
  Toolbar,
  ToolButton,
  TabbedPane,
  WebView,
  Tree,
  Badge,
  Notice,
  FieldLabel,
  InlineCode,
  Para,
  Span,
  Table,
  TableRow,
  TableCell,
  Button,
  EmptyState,
  CodeEditor,
  bindWidget,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  type Widget,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { SITE_ROOT } from "../../sdk/system/web/config.ts";
import { wrapPageDoc, isHtmlPath } from "../../sdk/lib/markdown.ts";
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
  reparentPath,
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
  type FileEntry,
} from "./store.ts";

const PREVIEW_DEBOUNCE_MS = 250;
// Pre-widget key: the split now persists tree visibility itself and reads
// this once to carry an existing preference over.
const TREE_SHOWN_KEY = "yore.spin.treeShown";

export interface SpinView {
  onShown(): Promise<void>;
  dispose(): void;
}

function spinView(cx: ViewCx): { root: Window; onShown(): Promise<void>; onQuit(): void } {
  // Spin edits the site in THIS window — every prompt/confirm is a sheet.
  let pages: PageRef[] = [];
  let currentPath: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // The "preview store" — an in-memory shadow of the real IDB that backs
  // every preview render. Lazily seeded from kvSnapshot on first use; renders
  // + Store-tab edits/deletes/clears all operate against it, never the real
  // DB. The author tests against this sandbox; the live KV is inspected from
  // the YoreNet panel's Web Site tab.
  const previewStore = new EventMap();
  let storeRefreshScheduled = false;
  // Tree state: which folders are open, and the folder new items land in
  // (a selected folder, else the open page's folder, else the site root).
  const expanded = new Set<string>();
  let selectedFolder: string | null = null;
  let treeSel: string | null = null; // mirrors yore-tree's selection for keyboard ops

  const previewingSig = signal(false);
  const treeShown = signal(true);
  const statusText = signal("");
  const devView = signal("preview");
  const consoleEntries = signal<ConsoleEntry[]>([]);
  const storeTick = signal(0);

  // ── Editor ──────────────────────────────────────────────────────────
  // CodeEditor (CodeMirror) owns its own deferred-mount ordering (waits for
  // its element to be connected + sized in the window's shadow root before
  // constructing the EditorView — a premature mount would style the
  // document instead of the widget and render bare) — no local mount timing
  // to hand-roll here anymore. No local CSS for it either: CodeMirror's own
  // EditorView.theme (`&: { height: "100%" }` in the renderer vendor adapter) already
  // sizes .cm-editor to fill it.
  const editor = new CodeEditor()
    .grow()
    .minW(0)
    .minH(0)
    .clip()
    .onChange(() => {
      scheduleSave();
      schedulePreview();
    });

  // The SplitView's ratio mode gives pane A (this wrap) the sheet-backed
  // resting `flex: 1 1 0` itself (its `yore-split-ratio-a` class) — no local
  // micro-sheet needed here anymore.
  const areaWrap = new Box().flexRow().items("stretch").minW(0).child(editor);

  // ── Preview pane (tabs + views) ─────────────────────────────────────
  const errorCount = computed(() => consoleEntries.get().filter((e) => e.kind === "error").length);
  const consoleBadge = new Badge()
    .mL(5)
    .bindText(computed(() => (errorCount.get() ? String(errorCount.get()) : "")))
    .bindVisible(computed(() => errorCount.get() > 0));

  const previewFrame = new WebView()
    .sandbox("allow-same-origin allow-forms")
    .ariaLabel("Preview")
    .grow()
    .wFull()
    .minH(0)
    .noBorder()
    .background(bgWindow())
    .onForm((method, fields, action) => routeFormToSimulator(method, { ...fields }, action));

  const devViewBox = () => new Box().scroll().grow().wFull().minH(0).padY(8).padX(10).size(13);

  // ── Store inspector ─────────────────────────────────────────────────
  // The tinted icon+label action button (Button.icon) — the shared
  // server/spin icon-row recipe (tint face + leading Icon + optional
  // trailing Span), no local flex/gap/icon-child wiring needed.
  const storeBtn = (label: string, icon: string, onClick: () => void) => {
    const b = new Button().icon(icon, label || undefined).onClick(onClick);
    if (!label) b.tooltip("Delete");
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
        .foreground(fg(0.75))
        .size(12)
        .text(
          "Preview store — edits stay sandboxed. Inspect the live store in " +
            "Settings → YoreNet → Web Site → Live KV.",
        ),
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
            if (
              await confirmDialog("Clear the preview store? (The live store is untouched.)", {
                parent: cx.window,
              })
            ) {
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
      box.child(new EmptyState("Store is empty."));
      return box;
    }

    const table = new Table().wFull().borderCollapse();
    for (const k of keys) {
      const td = () => new TableCell().borderBottom(fg(0.1)).padY(4).padX(6).lineAlign("top");
      const tr = new TableRow()
        .child(td().weight(600).nowrap().foreground(accent(1)).text(k))
        .child(
          td()
            .wFull()
            .preWrap()
            .wordBreak("break-word")
            .cursor("text")
            .hover(new Style().background(accent(0.08)))
            .text(String(snap[k]))
            .tooltip("Click to edit")
            .onClick(async () => {
              const next = await promptDialog(`Value for "${k}"`, {
                parent: cx.window,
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
    new Input({ bare: true }).grow().minW(0).codeFont().size(12).spellcheck(false);
  const reqPath = reqField()
    .placeholder("/index.md")
    .onInput(() => schedulePreview());
  const reqQuery = reqField()
    .placeholder("name=World&sort=asc")
    .onInput(() => schedulePreview());
  const reqPost = new TextArea()
    .resize("vertical")
    .grow()
    .minW(0)
    .minH(60)
    .codeFont()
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
      .child(new Span().flexNone().w(70).foreground(fg(0.7)).text(name))
      .child(control);
  // padX 3→4: the chip() widget default (logged normalization, #420).
  const code = (t: string) => new InlineCode(t).chip();
  const reqHint = new Para()
    .foreground(fg(0.6))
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
        box.child(new EmptyState("No output yet — call Console.log(…) in a script to print here."));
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
        row.codeFont().size(12).lineHeight(1.5).preWrap().wordBreak("break-word");
        box.child(row);
      }
      return box;
    }),
  );

  // One dev view shows, the rest hide (TabbedPane.pane wires the
  // bindVisible). The iframe ("preview") keeps its content across switches;
  // the Store view rebuilds each time it's shown. Bumping storeTick from a
  // plain onChange callback (not a `devView`-observing effect) matters:
  // firing the bump reactively re-entered Solid's update batch mid-flush
  // (the store tab's rebuild touches other signals) and blew the call stack.
  // The activation callback runs outside that batch, exactly like the classic
  // `showDevView` it replaces.
  const devtabs = new TabbedPane(
    [
      { value: "preview", label: "Preview" },
      { value: "store", label: "Store" },
      { value: "request", label: "Request" },
      { value: "console", label: "Console", trailing: consoleBadge },
    ],
    { variant: "subtle" },
  )
    .bindValue(devView)
    .onChange((value) => devView.set(value))
    .flexNone()
    .borderBottom(fg(0.15))
    .pane("preview", previewFrame)
    .pane("store", storePane)
    .pane("request", requestPane)
    .pane("console", consolePane)
    .onChange((value) => {
      if (value === "store") storeTick.set(storeTick.get() + 1);
    });

  devtabs.panes.flexRow().items("stretch");
  const previewPane = new Box().flexCol().grow().minW(0).child(devtabs).child(devtabs.panes);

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
  tree.onKeys(({ key, preventDefault }) => {
    const sel = treeSel;
    if (!sel) return;
    if (key === "Delete" || key === "Backspace") {
      preventDefault();
      loadPageRecord(sel)
        .then((rec: FileEntry | null) => deleteItem(sel, rec?.type === "folder"))
        .catch(() => {});
    } else if (key === "F2") {
      preventDefault();
      void renameItem(sel);
    } else if (key === "Enter") {
      preventDefault();
      loadPageRecord(sel)
        .then((rec: FileEntry | null) => {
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
  // Standard toolbar button (ToolButton = the shared .yore-toolbar-btn face).
  const publishBtn = new ToolButton()
    .tooltip("Publish to the live site")
    .bindEnabled(computed(() => !publishingSig.get()))
    .child(new Icon("upload"))
    .child(new Span().size(12).letterSpacing(0.02).text("Publish"))
    .onClick(() => void publishSite());
  const toolBtn = (icon: string, tip: string, onClick: () => void) =>
    new ToolButton().icon(icon).tooltip(tip).onClick(onClick);
  const toolbar = new Toolbar()
    .flexNone()
    .child(toolBtn("plus", "New page", () => void newPage(targetDir())))
    .child(toolBtn("folder", "New folder", () => void newFolder(targetDir())))
    .child(new Spacer())
    .child(publishBtn)
    .child(toolBtn("external-link", "Open in Surf", () => void viewInSurf()));

  // ── Statusbar ───────────────────────────────────────────────────────
  const treeToggle = new StatusToggle({
    icon: "sidebar",
    tipOn: "Hide pages",
    tipOff: "Show pages",
  })
    .bindPressed(treeShown)
    .onToggle((on) => treeShown.set(on))
    .mR(6);
  const previewToggle = new StatusToggle({
    icon: "eye",
    offIcon: "eye-off",
    tipOn: "Hide preview",
    tipOff: "Show preview",
  })
    .bindPressed(previewingSig)
    .onToggle((on) => previewingSig.set(on));
  previewToggle.own(
    effect(() => {
      if (previewingSig.get()) void doPreview();
    }),
  );
  const status = new StatusBar()
    .selectable()
    .tabularNums()
    .flexNone()
    .child(treeToggle)
    .child(new Label().bindText(statusText))
    .child(new Spacer())
    .child(previewToggle);

  // ── Assembly ────────────────────────────────────────────────────────
  const edit = new SplitView(areaWrap, previewPane, {
    mode: "ratio",
    persistKey: "yore.spin.previewSplit",
    min: 0.2,
    max: 0.8,
  }).bindShowB(previewingSig);

  const main = new SplitView(tree, edit, {
    persistKey: "spin.tree.w",
    persistShown: true,
    min: 120,
    max: 360,
  });
  treeShown.set(main.storedShown("a", TREE_SHOWN_KEY) ?? treeShown.get());
  main.bindShowA(treeShown);
  const root = cx.window;
  root.fill().minW(360).minH(240).child(toolbar).child(main).child(status);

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
        editor.readOnly(true);
      }
    }
    updateStatus();
  }

  async function renderPageList(): Promise<void> {
    const built = await buildSiteTree(SITE_ROOT);
    pages = built.pages;
    tree.nodes(built.nodes).expanded([...expanded]);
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
    // HTML pages are code (with nested CSS, JS and <?wren ?>): line numbers.
    // Markdown pages are prose and read better without a gutter.
    editor.language(isHtmlPath(path) ? "html" : "markdown").lineNumbers(isHtmlPath(path));
    editor.readOnly(false);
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
    // Page title, and its format beside it.
    const titleField = new Input({ bare: true }).flat().w("100%").boxBorder();
    const format = new Select([
      { value: "md", label: "Markdown" },
      { value: "html", label: "HTML" },
    ]).value("md");
    const body = new Box()
      .child(new Label().text("Page title"))
      .child(titleField)
      .child(new Box().flexRow().gap(8).mT(10).child(new Span("Format")).child(format));
    if (
      !(await customDialog({
        parent: cx.window,
        title: "New Page",
        body,
        okLabel: "Create",
      }).result())
    ) {
      return;
    }
    const ext: ".md" | ".html" = format.getValue() === "html" ? ".html" : ".md";
    const title = titleField.getValue().trim();
    await doSave();
    const created = await createPage(dir, title, ext);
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
      parent: cx.window,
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
      parent: cx.window,
      title: "Rename",
      defaultValue: oldName,
      okLabel: "Rename",
      trim: true,
    });
    if (next == null) return;
    const result = await renamePath(path, next, doSave);
    if (result.kind === "no-op" || result.kind === "error") return;
    if (result.kind === "conflict") {
      await alertDialog(`"${result.to.split("/").pop()}" already exists here.`, {
        parent: cx.window,
      });
      return;
    }
    // Keep the open page / expansion pointed at the new path.
    currentPath = reparentPath(currentPath, path, result.to);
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
      { parent: cx.window },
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
        editor.readOnly(true);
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
      await alertDialog(`"${result.to.split("/").pop()}" already exists there.`, {
        parent: cx.window,
      });
      return;
    }
    currentPath = reparentPath(currentPath, sourceId, result.to);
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
        {
          label: "Open in Surf",
          iconName: "external-link",
          action: () => void viewInSurf(d.id),
        },
        { label: "Rename", iconName: "edit", action: () => void renameItem(d.id) },
        { label: "Duplicate", iconName: "copy", action: () => void duplicatePage(d.id) },
        { separator: true },
        {
          label: "Delete",
          iconName: "trash",
          action: () => void deleteItem(d.id, false),
        },
      ];
    } else if (d.kind === "branch") {
      items = [
        { label: "New Page", iconName: "plus", action: () => void newPage(d.id) },
        { label: "New Folder", iconName: "folder", action: () => void newFolder(d.id) },
        { separator: true },
        { label: "Rename", iconName: "edit", action: () => void renameItem(d.id) },
        { label: "Delete", iconName: "trash", action: () => void deleteItem(d.id, true) },
      ];
    } else {
      items = [
        { label: "New Page", iconName: "plus", action: () => void newPage(SITE_ROOT) },
        { label: "New Folder", iconName: "folder", action: () => void newFolder(SITE_ROOT) },
      ];
    }
    openMenu({ x: d.x, y: d.y, items }, desktopEnvironment());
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
    previewFrame.document(wrapPageDoc(html, { html: isHtmlPath(currentPath || "") }));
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
      console.warn("[spin] publish failed:", e);
      markStatus("Publish failed");
    } finally {
      publishing = false;
      publishingSig.set(false);
    }
  }

  // Open the current page in Surf at its real yore:// address.
  async function viewInSurf(path = currentPath): Promise<void> {
    if (!path) return;
    await doSave();
    let pubkey: string | null = null;
    try {
      pubkey = ((await getIdentity()) as { pubkey: string }).pubkey;
    } catch {
      /* no identity → no-op */
    }
    if (!pubkey) return;
    openApp("surf", { url: "yore://" + pubkey + surfPathFor(path) });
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
    editor.dispose();
    unsubPreviewStore();
  }

  async function onShown(): Promise<void> {
    await refresh();
  }

  return { root, onShown, onQuit };
}

export function buildSpinView(window: Window): SpinView & { onQuit(): void } {
  return mountView(window, spinView);
}
