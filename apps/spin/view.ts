import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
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
  Input,
  TextArea,
  Select,
  StatusBar,
  Spacer,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  WebView,
  Tree,
  Badge,
  Notice,
  Table,
  Button,
  EmptyState,
  CodeEditor,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { DocumentLayout, type DocumentLayoutTab } from "../../sdk/gui/document-layout.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { spinTreeMenu } from "./context-menu.ts";
import { Surf } from "../../sdk/system/scripting/clients.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { siteRoot } from "../../sdk/system/web/config.ts";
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
  surfTargetPage,
  newItemDir,
  buildRequestContext,
  coerceValue,
  renderPreviewSource,
  type PageRef,
  type ConsoleEntry,
  type FileEntry,
} from "./store.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

const PREVIEW_DEBOUNCE_MS = 250;
const PREVIEW_TAB = "spin:preview";
const SPIN_DOCK_LAYOUT = closePanel(
  closePanel(
    closePanel(
      dockLayout(
        dockSplit(
          "x",
          [
            dockTabs(["pages"]),
            dockSplit("y", [dockCenter(), dockTabs(["console", "request", "store"])], [1, 170]),
          ],
          [180, 1],
        ),
      ),
      "console",
    ),
    "request",
  ),
  "store",
);

export type SpinView = MountedView<SpinViewControls>;

interface SpinViewControls {
  onShown(): Promise<void>;
  onQuit(): Promise<void>;
}

function spinView(cx: ViewCx): { root: Window; onShown(): Promise<void>; onQuit(): Promise<void> } {
  let disposed = false;
  const isLive = () => !disposed;
  const retirement = new AsyncRetirement();
  const returnedJobs = new Set<Promise<unknown>>();
  let quitCompletion: Promise<void> | null = null;
  let previewRevision = 0;
  let selectionRevision = 0;
  function returned<T>(completion: Promise<T>): Promise<T> {
    returnedJobs.add(completion);
    void completion.then(
      () => returnedJobs.delete(completion),
      () => returnedJobs.delete(completion),
    );
    return completion;
  }
  function own(completion: Promise<unknown>): void {
    retirement.own(completion);
  }
  // Spin edits the site in THIS window — every prompt/confirm is a sheet.
  let pages: PageRef[] = [];
  let currentPath: string | null = null;
  let layoutReady = false;
  const openPages = signal<string[]>([]);
  const activeTab = signal<string | null>(null);
  const editors = new Map<string, CodeEditor>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSavePath: string | null = null;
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

  const statusText = signal("");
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
  function makeEditor(path: string): CodeEditor {
    return new CodeEditor()
      .grow()
      .minW(0)
      .minH(0)
      .clip()
      .language(isHtmlPath(path) ? "html" : "markdown")
      .lineNumbers(isHtmlPath(path))
      .onChange(() => {
        scheduleSave(path);
        if (currentPath === path) schedulePreview();
      });
  }
  const activeEditor = () => (currentPath ? editors.get(currentPath) : undefined);

  // ── Preview pane (tabs + views) ─────────────────────────────────────
  const errorCount = computed(() => consoleEntries.get().filter((e) => e.kind === "error").length);
  const consoleBadge = new Badge()
    .mL(5)
    .bindText(computed(() => (errorCount.get() ? String(errorCount.get()) : "")))
    .bindVisible(computed(() => errorCount.get() > 0));

  const previewFrame = new WebView()
    .sandbox({ sameOrigin: true, forms: true })
    .ariaLabel("Preview")
    .grow()
    .fill()
    .minH(0)
    .noBorder()
    .background(bgWindow())
    .onForm((method, fields, action) => {
      routeFormToSimulator(method, { ...fields }, action);
    });

  const devViewBox = () => new Box().scroll().grow().wFull().minH(0).padY(8).padX(10).size(13);

  // ── Store inspector ─────────────────────────────────────────────────
  // The tinted icon+label action button (Button.icon) — the shared
  // server/spin icon-row recipe (tint face + leading Icon + optional
  // trailing Span), no local flex/gap/icon-child wiring needed.
  const storeBtn = (label: string, icon: string, onClick: () => unknown) => {
    const b = new Button().icon(icon, label || undefined).onClick(() => {
      if (!isLive()) return;
      const completion = onClick();
      return completion instanceof Promise ? returned(completion) : completion;
    });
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
        .child(
          storeBtn("Refresh", "reload", () => {
            storeTick.set(storeTick.get() + 1);
          }),
        )
        .child(
          storeBtn("Clear all", "trash", async () => {
            if (
              await confirmDialog("Clear the preview store? (The live store is untouched.)", {
                parent: cx.window,
              })
            ) {
              if (!isLive()) return;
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
            if (isLive()) schedulePreview();
          }),
        ),
    );

    const keys = Object.keys(snap).sort();
    if (keys.length === 0) {
      box.child(new EmptyState("Store is empty."));
      return box;
    }

    const table = new Table().wFull();
    for (const k of keys) {
      const tr = table.body().row();
      const td = () => tr.cell().borderBottom(fg(0.1)).padY(4).padX(6).lineAlign("top");
      td().weight(600).nowrap().foreground(accent(1)).text(k);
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
          if (next == null || !isLive()) return;
          previewStore.set(k, coerceValue(next));
          schedulePreview();
        });
      td()
        .align("right")
        .child(
          storeBtn("", "close", () => {
            previewStore.delete(k);
            schedulePreview();
          })
            .padY(1)
            .padX(4),
        );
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
    .onInput(() => {
      schedulePreview();
    });
  const reqQuery = reqField()
    .placeholder("name=World&sort=asc")
    .onInput(() => {
      schedulePreview();
    });
  const reqPost = new TextArea()
    .resize("vertical")
    .grow()
    .minW(0)
    .minH(60)
    .codeFont()
    .size(12)
    .spellcheck(false)
    .placeholder("entry=Hello")
    .onInput(() => {
      schedulePreview();
    });
  const reqRow = (name: string, control: Widget, area = false) =>
    new Text()
      .style("caption")
      .flexRow()
      .items(area ? "start" : "center")
      .gap(8)
      .mB(8)
      .child(new Text().style("inline").flexNone().w(70).foreground(fg(0.7)).text(name))
      .child(control);
  // padX 3→4: the chip() widget default (logged normalization, #420).
  const code = (t: string) => new Text(t).style("code").chip();
  const reqHint = new Text()
    .foreground(fg(0.6))
    .size(12)
    .lineHeight(1.5)
    .child(new Text().style("inline").text("Read by "))
    .child(code("Req.method"))
    .child(new Text().style("inline").text(" / "))
    .child(code("Req.path"))
    .child(new Text().style("inline").text(" / "))
    .child(code('Req.query("…")'))
    .child(new Text().style("inline").text(" / "))
    .child(code('Req.post("…")'))
    .child(new Text().style("inline").text(". The preview runs in a sandbox, so "))
    .child(code("Store.set"))
    .child(new Text().style("inline").text(" writes stay in the Store tab."));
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
        const row: Widget =
          e.kind === "log"
            ? new Box().padY(3).padX(6).mB(2).borderLeft(fg(0.25), 3).text(e.message)
            : new Notice("error")
                .padY(4)
                .padX(6)
                .mB(4)
                .text(
                  `${e.type === 0 ? "compile" : e.type === 1 ? "runtime" : "trace"} error · line ${String(e.line)}\n${e.message}`,
                );
        row.codeFont().size(12).lineHeight(1.5).preWrap().wordBreak("break-word");
        box.child(row);
      }
      return box;
    }),
  );

  const documentTabs = computed<readonly DocumentLayoutTab[]>(() => [
    ...openPages.get().map((path) => ({
      id: path,
      title: path.slice(path.lastIndexOf("/") + 1),
      icon: "file-text",
      closable: true,
    })),
    { id: PREVIEW_TAB, title: "Preview", icon: "eye", closable: false },
  ]);
  const documents = new DocumentLayout({ key: "spin", persistKey: "spin.documents" })
    .grow()
    .minW(0)
    .minH(0)
    .bindTabs(documentTabs)
    .bindActiveTab(activeTab)
    .onActivate((id) => {
      if (!isLive()) return;
      if (id === PREVIEW_TAB) own(doPreview());
      else own(selectPage(id));
    })
    .onClose((id) => {
      if (id === PREVIEW_TAB) return;
      if (isLive()) own(closePage(id));
    });
  documents.onPaneNeeded((id) =>
    documents.paneContent(
      id,
      id === PREVIEW_TAB ? previewFrame : (editors.get(id) ?? new EmptyState("Page unavailable.")),
    ),
  );

  // ── Pages tree ──────────────────────────────────────────────────────
  const tree = new Tree().grow().minW(0).minH(0).dnd();
  tree.onSelect((id, kind) => {
    if (!isLive()) return;
    treeSel = id;
    if (kind === "leaf") {
      selectedFolder = null;
      own(selectPage(id));
    } else {
      selectedFolder = id;
    }
  });
  tree.onToggle((id, isOpen) => {
    if (isOpen) expanded.add(id);
    else expanded.delete(id);
  });
  tree.onContext((d) => {
    openTreeMenu(d);
  });
  tree.onMove((sourceId, targetId) => {
    if (isLive()) own(moveItem(sourceId, targetId));
  });
  // Keyboard on the focused tree: Delete → Trash, F2 → rename, Enter → open.
  tree.onKeys(({ key, preventDefault }) => {
    if (!isLive()) return;
    const sel = treeSel;
    if (!sel) return;
    if (key === "Delete" || key === "Backspace") {
      preventDefault();
      own(
        loadPageRecord(sel)
          .then((rec: FileEntry | null) =>
            isLive() ? deleteItem(sel, rec?.type === "folder") : undefined,
          )
          .catch(() => {}),
      );
    } else if (key === "F2") {
      preventDefault();
      own(renameItem(sel));
    } else if (key === "Enter") {
      preventDefault();
      own(
        loadPageRecord(sel)
          .then((rec: FileEntry | null) => {
            if (!isLive()) return;
            if (rec && rec.type === "folder") {
              expanded.add(sel);
              return renderPageList();
            } else return selectPage(sel);
          })
          .catch(() => {}),
      );
    }
  });

  // ── Commands and the toolbar slot ───────────────────────────────────
  // Delete / F2 / Enter on the focused tree stay in `tree.onKeys` above: they
  // act on the tree's selection, not the window.
  const publishingSig = signal(false);
  const win = cx.window;
  win.addCommand(
    new Command("spin.new-page", "New Page")
      .icon("plus")
      .group("Pages")
      .tooltip("New page")
      .onRun(() => (isLive() ? returned(newPage(targetDir())) : undefined)),
  );
  win.addCommand(
    new Command("spin.new-folder", "New Folder")
      .icon("folder")
      .group("Pages")
      .tooltip("New folder")
      .onRun(() => (isLive() ? returned(newFolder(targetDir())) : undefined)),
  );
  win.addCommand(
    // No icon: a command without one shows its label, so Publish stays the
    // visible text button it was.
    new Command("spin.publish", "Publish")
      .group("Site")
      .tooltip("Publish to the live site")
      .bindEnabled(computed(() => !publishingSig.get()))
      .onRun(() => (isLive() ? returned(publishSite()) : undefined)),
  );
  win.addCommand(
    new Command("spin.open-in-surf", "Open in Surf")
      .icon("external-link")
      .group("Site")
      .onRun(() =>
        isLive() ? returned(viewInSurf(surfTargetPage(treeSel, pages, currentPath))) : undefined,
      ),
  );
  win.titleCommands([]);
  win.toolbar(
    ["spin.new-page", "spin.new-folder", "flexible-space", "spin.publish", "spin.open-in-surf"],
    { id: "main" },
  );

  // ── Statusbar ───────────────────────────────────────────────────────
  const dock = new DockLayout({ persistKey: "spin.dock", defaultLayout: SPIN_DOCK_LAYOUT })
    .panel({ id: "pages", title: "Pages", icon: "folder", minWidth: 140, content: tree })
    .panel({ id: "store", title: "Store", minWidth: 180, content: storePane })
    .panel({ id: "request", title: "Request", minWidth: 200, content: requestPane })
    .panel({
      id: "console",
      title: "Console",
      minWidth: 180,
      content: consolePane,
      headerTools: [consoleBadge],
    })
    .floating()
    .center(documents)
    .grow()
    .minW(0)
    .minH(0);
  const status = new StatusBar()
    .selectable()
    .tabularNums()
    .flexNone()
    .child(new Text().bindText(statusText))
    .child(new Spacer())
    .child(dock.panelsButton());

  // ── Assembly ────────────────────────────────────────────────────────
  const root = cx.window;
  root.fill().minW(360).minH(240).child(dock).child(status);

  // previewStore mutations (render.js's overlay writes during a render, the
  // Store tab's edit/delete/clear/reseed) fire here. Coalesce into one
  // refresh per microtask; only re-render if the Store tab is showing.
  const unsubPreviewStore = previewStore.subscribe(() => {
    if (!isLive() || storeRefreshScheduled) return;
    storeRefreshScheduled = true;
    queueMicrotask(() => {
      storeRefreshScheduled = false;
      if (isLive() && dock.isPanelVisible("store")) storeTick.set(storeTick.get() + 1);
    });
  });

  // ── Logic (widget orchestration only — the data model lives in store.ts) ──

  function routeFormToSimulator(
    method: string,
    fields: Record<string, string>,
    action: string,
  ): void {
    if (!isLive()) return;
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
    if (isLive()) own(doPreview());
  }

  async function refresh(): Promise<void> {
    if (!isLive()) return;
    await ensureSite();
    if (!isLive()) return;
    await renderPageList();
    if (!isLive()) return;
    updateStatus();
    if (!currentPath || !pages.some((p) => p.path === currentPath)) {
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages.at(0);
      if (idx) await selectPage(idx.path);
      else {
        currentPath = null;
        activeTab.set(PREVIEW_TAB);
      }
    }
  }

  async function renderPageList(): Promise<void> {
    if (!isLive()) return;
    const built = await buildSiteTree(siteRoot());
    if (!isLive()) return;
    pages = built.pages;
    tree.nodes(built.nodes).expanded([...expanded]);
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  async function selectPage(path: string): Promise<void> {
    if (!isLive()) return;
    const revision = ++selectionRevision;
    const isCurrent = () => isLive() && revision === selectionRevision;
    if (currentPath && currentPath !== path) await doSave(currentPath);
    if (!isCurrent()) return;
    let pageEditor = editors.get(path);
    if (!pageEditor) {
      const rec = await loadPageRecord(path);
      if (!rec || !isCurrent()) return;
      if (typeof rec.body !== "string") {
        markStatus("Not opened: the file is not UTF-8 text", 8000);
        return;
      }
      pageEditor = makeEditor(path);
      pageEditor.setValue(rec.body);
      editors.set(path, pageEditor);
      openPages.set([...openPages.get(), path]);
    }
    currentPath = path;
    activeTab.set(path);
    tree.value(path);
    treeSel = path;
    // Page-specific simulator state doesn't apply to the new page — reset so
    // the preview starts as a plain GET of it.
    resetSimulator();
    schedulePreview();
    updateStatus();
  }

  async function closePage(path: string): Promise<void> {
    if (!isLive()) return;
    await doSave(path);
    if (!isLive()) return;
    editors.get(path)?.dispose();
    editors.delete(path);
    openPages.set(openPages.get().filter((id) => id !== path));
    if (currentPath === path) {
      const next = openPages.get().at(-1);
      currentPath = null;
      if (next) await selectPage(next);
      else activeTab.set(PREVIEW_TAB);
    }
  }

  // Reset the request simulator to a plain GET of the current page (silent —
  // the caller decides whether to re-render).
  function resetSimulator(): void {
    reqMethodSig.set("GET");
    reqPath.value("");
    reqQuery.value("");
    reqPost.value("");
  }

  function scheduleSave(path: string): void {
    if (!isLive()) return;
    markStatus("Editing…");
    clearTimeout(saveTimer);
    pendingSavePath = path;
    saveTimer = setTimeout(() => {
      if (isLive()) own(doSave(path));
    }, 500);
  }

  async function doSave(path = currentPath): Promise<void> {
    if (!isLive() || !path) return;
    if (pendingSavePath === path) {
      clearTimeout(saveTimer);
      pendingSavePath = null;
    }
    const pageEditor = editors.get(path);
    if (!pageEditor) return;
    const ok = await savePage(path, pageEditor.getValue());
    if (isLive()) markStatus(ok ? "Saved" : "Save failed");
  }

  async function newPage(dir = siteRoot()): Promise<void> {
    if (!isLive()) return;
    // Page title, and its format beside it.
    const titleField = new Input({ bare: true }).flat().w("100%").boxBorder();
    const format = new Select([
      { value: "md", label: "Markdown" },
      { value: "html", label: "HTML" },
    ]).value("md");
    const body = new Box()
      .child(new Text().text("Page title"))
      .child(titleField)
      .child(
        new Box().flexRow().gap(8).mT(10).child(new Text("Format").style("inline")).child(format),
      );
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
    if (!isLive()) return;
    const ext: ".md" | ".html" = format.getValue() === "html" ? ".html" : ".md";
    const title = titleField.getValue().trim();
    await doSave();
    if (!isLive()) return;
    const created = await createPage(dir, title, ext);
    if (!created || !isLive()) return;
    if (dir !== siteRoot()) expanded.add(dir);
    await renderPageList();
    await selectPage(created.path);
    if (isLive()) activeEditor()?.focus();
  }

  const targetDir = () => newItemDir(selectedFolder, currentPath);

  async function newFolder(dir = siteRoot()): Promise<void> {
    if (!isLive()) return;
    const name = await promptDialog("Folder name", {
      parent: cx.window,
      title: "New Folder",
      okLabel: "Create",
      trim: true,
    });
    if (name == null || !isLive()) return;
    const path = await createFolder(dir, name);
    if (!path || !isLive()) return;
    if (dir !== siteRoot()) expanded.add(dir);
    expanded.add(path);
    selectedFolder = path;
    await renderPageList();
    if (!isLive()) return;
    tree.value(path);
    treeSel = path;
  }

  // Rename a page or folder in place (within its parent).
  async function renameItem(path: string): Promise<void> {
    if (!isLive() || !path) return;
    const slash = path.lastIndexOf("/");
    const oldName = path.slice(slash + 1);
    const next = await promptDialog("New name", {
      parent: cx.window,
      title: "Rename",
      defaultValue: oldName,
      okLabel: "Rename",
      trim: true,
    });
    if (next == null || !isLive()) return;
    const result = await renamePath(path, next, doSave);
    if (!isLive()) return;
    if (result.kind === "no-op" || result.kind === "error") return;
    if (result.kind === "conflict") {
      await alertDialog(`"${String(result.to.split("/").pop())}" already exists here.`, {
        parent: cx.window,
      });
      return;
    }
    // Keep the open page / expansion pointed at the new path.
    const selected = reparentPath(currentPath, path, result.to);
    await remapOpenPages(path, result.to);
    if (!isLive()) return;
    currentPath = selected;
    if (expanded.delete(path)) expanded.add(result.to);
    await renderPageList();
    if (currentPath) {
      await selectPage(currentPath);
    }
  }

  async function duplicatePage(path: string): Promise<void> {
    if (!isLive() || !path) return;
    const dst = await duplicatePath(path, doSave);
    if (!dst || !isLive()) return;
    await renderPageList();
    await selectPage(dst);
  }

  async function deleteItem(path: string, isFolder: boolean): Promise<void> {
    if (!isLive() || !path) return;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const ok = await confirmDialog(
      isFolder
        ? `Move folder "${name}" and everything in it to the Trash?`
        : `Move "${name}" to the Trash?`,
      { parent: cx.window },
    );
    if (!ok || !isLive()) return;
    if (!(await deletePath(path)) || !isLive()) return;
    expanded.delete(path);
    for (const id of openPages.get()) {
      if (id === path || id.startsWith(path + "/")) {
        editors.get(id)?.dispose();
        editors.delete(id);
      }
    }
    openPages.set(openPages.get().filter((id) => id !== path && !id.startsWith(path + "/")));
    if (currentPath === path || (currentPath && currentPath.startsWith(path + "/"))) {
      currentPath = null;
    }
    if (selectedFolder === path) selectedFolder = null;
    await renderPageList();
    if (!isLive()) return;
    if (!currentPath) {
      // Open whatever's left (prefer the root index), or clear the editor.
      const idx = pages.find((p) => /^index(\.\w+)?$/i.test(p.name)) || pages.at(0);
      if (idx) await selectPage(idx.path);
      else {
        activeTab.set(PREVIEW_TAB);
        tree.value(null);
        treeSel = null;
      }
    }
    updateStatus();
  }

  // Drag-drop move: source page/folder → target folder (null = site root).
  async function moveItem(sourceId: string, targetId: string | null): Promise<void> {
    if (!isLive()) return;
    const result = await movePath(sourceId, targetId, doSave);
    if (!isLive()) return;
    if (result.kind === "no-op" || result.kind === "error") return;
    if (result.kind === "conflict") {
      await alertDialog(`"${String(result.to.split("/").pop())}" already exists there.`, {
        parent: cx.window,
      });
      return;
    }
    const selected = reparentPath(currentPath, sourceId, result.to);
    await remapOpenPages(sourceId, result.to);
    if (!isLive()) return;
    currentPath = selected;
    if (expanded.delete(sourceId)) expanded.add(result.to);
    if (targetId) expanded.add(targetId);
    await renderPageList();
    if (currentPath) {
      await selectPage(currentPath);
    }
  }

  async function remapOpenPages(from: string, to: string): Promise<void> {
    const before = openPages.get();
    const affected = before.filter((id) => id === from || id.startsWith(from + "/"));
    for (const id of affected) {
      const next = reparentPath(id, from, to);
      editors.get(id)?.dispose();
      editors.delete(id);
      if (!next) continue;
      const rec = await loadPageRecord(next);
      if (!isLive()) return;
      if (typeof rec?.body !== "string") continue;
      const pageEditor = makeEditor(next);
      editors.set(next, pageEditor);
      pageEditor.setValue(rec.body);
    }
    openPages.set(
      before
        .map((id) => reparentPath(id, from, to))
        .filter((id): id is string => Boolean(id && editors.has(id))),
    );
    if (currentPath && affected.includes(currentPath)) {
      activeTab.set(reparentPath(currentPath, from, to));
    }
  }

  // Right-click menu, tailored to what was clicked (page / folder / empty).
  // New Page, New Folder and Open in Surf are the window's commands, which act
  // on the selection, so the click selects the row first — but it does not
  // OPEN a page: those commands read the selection (`treeSel`,
  // `selectedFolder`), and a right-click that opened the page would save the
  // open one and switch tabs before the user picked Rename or Delete.
  function openTreeMenu(d: { kind: string; id: string; x: number; y: number }): void {
    if (!isLive()) return;
    const kind = d.kind === "leaf" || d.kind === "branch" ? d.kind : "root";
    if (kind === "root") {
      selectedFolder = siteRoot();
      treeSel = null;
      tree.value(null);
    } else {
      treeSel = d.id;
      tree.value(d.id);
      selectedFolder = kind === "leaf" ? null : d.id;
    }
    const menu = spinTreeMenu(cx.window, kind, {
      rename: () => returned(renameItem(d.id)),
      duplicate: () => returned(duplicatePage(d.id)),
      remove: () => returned(deleteItem(d.id, kind === "branch")),
    });
    openMenu({ menu, x: d.x, y: d.y }, desktopEnvironment());
  }

  function schedulePreview(): void {
    previewRevision++;
    if (!isLive()) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (isLive()) own(doPreview());
    }, PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses —
  // always against the sandbox overlay. Errors and Console.log calls are
  // collected and shown in the Console tab.
  async function doPreview(): Promise<void> {
    const path = currentPath;
    const pageEditor = activeEditor();
    if (!isLive() || !pageEditor || !path) return;
    const revision = ++previewRevision;
    const isCurrent = () =>
      isLive() &&
      revision === previewRevision &&
      currentPath === path &&
      activeEditor() === pageEditor;
    const rel = "/" + String(path.split("/").pop());
    const sim = readSimulator(rel);
    await ensurePreviewStore(previewStore);
    if (!isCurrent()) return;
    const { html, entries } = await renderPreviewSource(pageEditor.getValue(), sim, previewStore);
    if (!isCurrent()) return;
    previewFrame.document(wrapPageDoc(html, { html: isHtmlPath(path) }));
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

  // Publish: mirror siteRoot() → publicRoot() so net-web serves the latest
  // edits to peers. Always a full reset. The KV store is unaffected.
  let publishing = false;
  async function publishSite(): Promise<void> {
    if (!isLive() || publishing) return;
    publishing = true;
    publishingSig.set(true);
    try {
      await doSave();
      if (!isLive()) return;
      const r = await publishToLive();
      const parts = [];
      if (r.written) parts.push(`${String(r.written)} page${r.written === 1 ? "" : "s"}`);
      if (r.removed) parts.push(`${String(r.removed)} removed`);
      markStatus(parts.length ? `Published — ${parts.join(", ")}` : "Published");
    } catch (e) {
      console.warn("[spin] publish failed:", e);
      markStatus("Publish failed");
    } finally {
      publishing = false;
      if (isLive()) publishingSig.set(false);
    }
  }

  // Open the current page in Surf at its real yore:// address.
  async function viewInSurf(path = currentPath): Promise<void> {
    if (!isLive() || !path) return;
    await doSave();
    if (!isLive()) return;
    let pubkey: string | null = null;
    try {
      pubkey = (await getIdentity()).pubkey;
    } catch {
      /* no identity → no-op */
    }
    if (!pubkey) return;
    if (isLive()) await Surf.openWindow({ url: "yore://" + pubkey + surfPathFor(path) });
  }

  function updateStatus(): void {
    if (!isLive()) return;
    const n = pages.length;
    statusText.set(`${String(n)} page${n === 1 ? "" : "s"}`);
  }

  function markStatus(text: string, lasting = 1200): void {
    if (!isLive()) return;
    statusText.set(text);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, lasting);
  }

  function onQuit(): Promise<void> {
    if (quitCompletion) return quitCompletion;
    const settle: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const receipt = new Promise<void>((resolve, reject) => {
      settle.resolve = resolve;
      settle.reject = reject;
    });
    quitCompletion = receipt;
    const resolve = settle.resolve,
      reject = settle.reject;
    if (!resolve || !reject) throw new Error("Spin quit was not initialized");
    const failures: unknown[] = [];
    // Read the pending edit while its editor is still attached. The final
    // write follows admitted saves so a slower old write cannot replace it.
    let finalSave: { path: string; body: string } | undefined;
    try {
      const path = pendingSavePath;
      const editor = path ? editors.get(path) : undefined;
      if (path && editor) finalSave = { path, body: editor.getValue() };
    } catch (error) {
      failures.push(error);
    }
    disposed = true;
    selectionRevision++;
    previewRevision++;
    clearTimeout(saveTimer);
    clearTimeout(statusTimer);
    clearTimeout(previewTimer);
    for (const pageEditor of editors.values()) {
      try {
        pageEditor.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      unsubPreviewStore();
    } catch (error) {
      failures.push(error);
    }
    const finish = async () => {
      await Promise.resolve();
      while (returnedJobs.size) await Promise.allSettled(returnedJobs);
      try {
        await retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      if (finalSave) {
        try {
          await savePage(finalSave.path, finalSave.body);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Spin quit failed");
    };
    finish().then(resolve, reject);
    return receipt;
  }

  function onShown(): Promise<void> {
    if (!isLive()) return Promise.resolve();
    return returned(show());
  }
  async function show(): Promise<void> {
    await refresh();
    if (!isLive()) return;
    if (layoutReady) return;
    layoutReady = true;
    const savedTabs = documents.restoredTabs();
    if (savedTabs.length) {
      for (const path of savedTabs) {
        if (path !== PREVIEW_TAB && pages.some((page) => page.path === path))
          await selectPage(path);
        if (!isLive()) return;
      }
      await documents.restore();
    } else if (currentPath) {
      documents.splitTab(PREVIEW_TAB, "right");
      activeTab.set(currentPath);
    }
  }

  return { root, onShown, onQuit };
}

export function buildSpinView(window: Window): SpinView {
  return mountView(window, spinView);
}
