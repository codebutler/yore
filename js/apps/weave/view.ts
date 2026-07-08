// Weave view (sdk/gui toolkit, DOM-free) — the authoring side of the
// in-world web. Edits the pages of your one site (/Home/Site, served by
// net-web) as Markdown, with `<?wren ?>` script blocks supported. Surf is
// the read side; this is the write side.
//
// One fixed site per machine, auto-created — no name, no docroot picker, no
// "create" step. Pages live directly in /Home/Site as `webpage` records.
// Edits auto-save. A live preview runs the page through the same renderer
// the host uses, so scripts (e.g. the hit counter) execute as a visitor
// sees. DOM-owning wiring (CodeMirror, splitters, iframe, the New Page
// dialog body, cb-tree extras) lives in dom-host.js.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  TextArea,
  Select,
  StatusBar,
  Toolbar,
  ToolButton,
  Tree,
  Widget,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type TreeNode,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { storage } from "../../app-state.js";
import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  patch as vfsPatch,
  mkdir,
  rename as vfsRename,
  move as vfsMove,
  copy as vfsCopy,
  moveToTrash,
  remove as vfsRemove,
  appFolderIcon,
} from "../../vfs/index.js";
import { promptDialog, confirmDialog, alertDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { openApp } from "../../app-registry.js";
import { getIdentity } from "../../net-fs/identity.js";
import { SITE_ROOT, PUBLIC_ROOT } from "../../net-web/config.js";
import { renderPage } from "../../net-web/render.js";
import { kvSnapshot } from "../../net-web/storage.js";
import { wrapPageDoc, isHtmlPath } from "../../markdown.js";
import {
  storedSplit,
  mountEditor,
  applySplit,
  clearSplit,
  wireEditorSplitter,
  wirePagesSplitter,
  setFrameContent,
  wireFrame,
  enableTreeDnd,
  setTreeValue,
  promptNewPage,
} from "./dom-host.js";

const PREVIEW_DEBOUNCE_MS = 250;
const TREE_SHOWN_KEY = "cb.weave.treeShown";

// The classic per-app rules inline styles can't express: the splitters'
// hit-area pseudo-element + js-toggled `.is-dragging` state (backgrounds
// live here so the class rules can win), plus two one-off control tweaks.
const WEAVE_CSS = `
.weave-splitter { background: rgb(var(--c-fg) / 0.18); }
.weave-splitter::before { content: ""; position: absolute; inset: 0 -4px; }
.weave-splitter:hover,
.weave-splitter.is-dragging { background: rgb(var(--c-accent) / 0.6); }
.weave-dev-view { overflow: auto; }
.weave-req-post { resize: vertical; }
.weave-publish-label { font-size: 12px; letter-spacing: 0.02em; }
.weave-text .cm-editor { height: 100%; }
.weave-area-wrap { flex: 1 1 0; }`;

// Map that fires a "change" event after every set/delete/clear. Backs
// Weave's preview store so the Store tab + any future observer refresh
// without the writer (render.js's storeOverlay path, the Store tab's own
// handlers) having to know who's watching. Reads pass through unchanged.
class EventMap extends Map<string, unknown> {
  private _target = new EventTarget();
  override set(k: string, v: unknown): this {
    super.set(k, v);
    this._target.dispatchEvent(new Event("change"));
    return this;
  }
  override delete(k: string): boolean {
    const r = super.delete(k);
    this._target.dispatchEvent(new Event("change"));
    return r;
  }
  override clear(): void {
    super.clear();
    this._target.dispatchEvent(new Event("change"));
  }
  // Subscribe to "change" events. Returns an unsubscribe function. Fires
  // synchronously after each mutation; if a mutation burst could cause N
  // redundant renders, coalesce on the subscriber side (queueMicrotask).
  subscribe(fn: () => void): () => void {
    const h = () => fn();
    this._target.addEventListener("change", h);
    return () => this._target.removeEventListener("change", h);
  }
}

function starterIndex(hostname: string): string {
  return `# Welcome to ${hostname}

This is the home page of my site. Edit it in Weave — it's plain Markdown.

<?wren
var n = (Store.get("hits") || 0) + 1
Store.set("hits", n)
?>**You are visitor number <?= n ?>.**

The counter above is a \`<?wren ?>\` script. It runs on this machine every
time the page is served, and keeps its tally in a sandboxed store.
`;
}

interface PageRef {
  path: string;
  name: string;
}
interface ConsoleEntry {
  kind: "log" | "error";
  message: string;
  type?: number;
  line?: number;
}
interface VfsEntry {
  type?: string;
  name: string;
  path: string;
  icon?: string;
  body?: unknown;
}

export interface WeaveView {
  onShown(): Promise<void>;
  dispose(): void;
}

function weaveView(cx: ViewCx): { root: Window; onShown(): Promise<void>; onQuit(): void } {
  let pages: PageRef[] = [];
  let currentPath: string | null = null;
  let previewing = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // The "preview store" — an in-memory shadow of the real IDB that backs
  // every preview render. Lazily seeded from kvSnapshot on first use; renders
  // + Store-tab edits/deletes/clears all operate against it, never the real
  // DB. The author tests against this sandbox; the live KV is inspected from
  // the separate Server app.
  const previewStore = new EventMap();
  let previewStoreSeeded = false;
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

  // Base flex lives in the micro-sheet (.weave-area-wrap), NOT inline: the
  // splitter writes the split ratio to style.flex and clearSplit resets it to
  // "" — which must fall back to the sheet's `1 1 0` (the classic layering).
  const areaWrap = new Box()
    .cls("weave-area-wrap")
    .flexRow()
    .items("stretch")
    .minW(0)
    .child(editorHost);
  let areaWrapEl: unknown = null;
  areaWrap.hostEl((el) => (areaWrapEl = el));

  // ── Preview pane (tabs + views) ─────────────────────────────────────
  const errorCount = computed(() => consoleEntries.get().filter((e) => e.kind === "error").length);
  const devtabs = new Widget("cb-tabs")
    .attr("variant", "subtle")
    .flexNone()
    .borderBottom(fg(0.15))
    .child(new Widget("cb-tab").attr("value", "preview").attr("active", "").text("Preview"))
    .child(new Widget("cb-tab").attr("value", "store").text("Store"))
    .child(new Widget("cb-tab").attr("value", "request").text("Request"))
    .child(
      new Widget("cb-tab")
        .attr("value", "console")
        .text("Console")
        .child(
          new Label()
            .mL(5)
            .padX(5)
            .rounded(8)
            .size(11)
            .bg(accent(0.25))
            .color(fg())
            .bindText(computed(() => (errorCount.get() ? String(errorCount.get()) : "")))
            .bindVisible(computed(() => errorCount.get() > 0)),
        ),
    )
    .on("tab-change", (e) => {
      const value = (e as CustomEvent<{ value: string }>).detail?.value;
      if (value) showDevView(value);
    });

  const previewFrame = new Widget("iframe")
    .attr("sandbox", "allow-same-origin allow-forms")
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
    const b = new Widget("button")
      .attr("type", "button")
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
    if (label) b.child(new Widget("span").text(label));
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
      new Box()
        .mB(6)
        .padY(4)
        .padX(8)
        .borderLeft(accent(0.5), 3)
        .bg(accent(0.06))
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
            previewStoreSeeded = false;
            await ensurePreviewStore();
            schedulePreview();
          }),
        ),
    );

    const keys = Object.keys(snap).sort();
    if (keys.length === 0) {
      box.child(new Box().color(fg(0.55)).italic().text("Store is empty."));
      return box;
    }

    const table = new Widget("table").wFull().borderCollapse();
    for (const k of keys) {
      const td = () => new Widget("td").borderBottom(fg(0.1)).padY(4).padX(6).vAlign("top");
      const tr = new Widget("tr")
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
    new Widget("label")
      .flexRow()
      .items(area ? "start" : "center")
      .gap(8)
      .mB(8)
      .child(new Widget("span").flex("0 0 70px").color(fg(0.7)).text(name))
      .child(control);
  const code = (t: string) => new Widget("code").bg(accent(0.1)).padX(3).padY(0).rounded(2).text(t);
  const reqHint = new Widget("p")
    .color(fg(0.6))
    .size(12)
    .lineHeight(1.5)
    .child(new Widget("span").text("Read by "))
    .child(code("Req.method"))
    .child(new Widget("span").text(" / "))
    .child(code("Req.path"))
    .child(new Widget("span").text(" / "))
    .child(code('Req.query("…")'))
    .child(new Widget("span").text(" / "))
    .child(code('Req.post("…")'))
    .child(new Widget("span").text(". Persistence (toolbar above) decides whether "))
    .child(code("Store.set"))
    .child(new Widget("span").text(" writes hit the real store."));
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
        const row = new Box()
          .font('"Geist Mono", monospace')
          .size(12)
          .lineHeight(1.5)
          .preWrap()
          .wordBreak("break-word");
        if (e.kind === "log") {
          row.padY(3).padX(6).mB(2).borderLeft(fg(0.25), 3).text(e.message);
        } else {
          const kind = e.type === 0 ? "compile" : e.type === 1 ? "runtime" : "trace";
          row
            .padY(4)
            .padX(6)
            .mB(4)
            .borderLeft("rgb(220 60 60)", 3)
            .bg("rgb(220 60 60 / 0.08)")
            .text(`${kind} error · line ${e.line}\n${e.message}`);
        }
        box.child(row);
      }
      return box;
    }),
  );

  // Show one dev view, hide the rest. The iframe ("preview") keeps its
  // content across switches; the Store view rebuilds each time it's shown.
  function showDevView(value: string): void {
    devView.set(value);
    if (value === "store") storeTick.set(storeTick.get() + 1);
  }
  previewFrame.bindVisible(computed(() => devView.get() === "preview"));
  storePane.bindVisible(computed(() => devView.get() === "store"));
  requestPane.bindVisible(computed(() => devView.get() === "request"));
  consolePane.bindVisible(computed(() => devView.get() === "console"));

  const previewPane = new Box()
    .flex("1 1 0")
    .minW(0)
    .flexCol()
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
    )
    .bindVisible(previewingSig);

  const splitter = new Box()
    .cls("weave-splitter")
    .flexNone()
    .w(1)
    .relative()
    .cursor("col-resize")
    .z(1)
    .rootCss(WEAVE_CSS)
    .bindVisible(previewingSig);

  // ── Pages tree ──────────────────────────────────────────────────────
  const tree = new Tree().flexNone().w(168).minW(0).bindVisible(treeShown);
  let treeEl: unknown = null;
  tree.hostEl((el) => (treeEl = el));
  enableTreeDnd(treeEl);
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
  tree.on("tree-context", (e) => {
    const d = (e as CustomEvent<{ kind: string; id: string; x: number; y: number }>).detail;
    if (d) openTreeMenu(d);
  });
  tree.on("tree-move", (e) => {
    const d = (e as CustomEvent<{ sourceId: string; targetId: string | null }>).detail;
    if (d) void moveItem(d.sourceId, d.targetId);
  });
  // Keyboard on the focused tree: Delete → Trash, F2 → rename, Enter → open.
  tree.on("keydown", (e) => {
    const ke = e as Event & { key: string };
    const sel = treeSel;
    if (!sel) return;
    if (ke.key === "Delete" || ke.key === "Backspace") {
      e.preventDefault();
      vfsStat(sel)
        .then((rec: VfsEntry | null) => deleteItem(sel, rec?.type === "folder"))
        .catch(() => {});
    } else if (ke.key === "F2") {
      e.preventDefault();
      void renameItem(sel);
    } else if (ke.key === "Enter") {
      e.preventDefault();
      vfsStat(sel)
        .then((rec: VfsEntry | null) => {
          if (rec && rec.type === "folder") {
            expanded.add(sel);
            void renderPageList();
          } else void selectPage(sel);
        })
        .catch(() => {});
    }
  });

  const pagesSplitter = new Box()
    .cls("weave-splitter")
    .flexNone()
    .w(1)
    .relative()
    .cursor("col-resize")
    .z(1)
    .bindVisible(treeShown);
  let pagesSplitterEl: unknown = null;
  let editorSplitterEl: unknown = null;
  pagesSplitter.hostEl((el) => (pagesSplitterEl = el));
  splitter.hostEl((el) => (editorSplitterEl = el));
  wirePagesSplitter(pagesSplitterEl, treeEl);

  // ── Toolbar ─────────────────────────────────────────────────────────
  const publishingSig = signal(false);
  const publishBtn = new Widget("button")
    .cls("weave-publish")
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
    .child(new Widget("span").cls("weave-publish-label").text("Publish"))
    .onClick(() => void publishSite());
  const toolBtn = (icon: string, tip: string, onClick: () => void) =>
    new ToolButton().attr("icon", "").tooltip(tip).child(new Icon(icon)).onClick(onClick);
  const toolbar = new Toolbar()
    .flexNone()
    .child(toolBtn("plus", "New page", () => void newPage(targetDir())))
    .child(toolBtn("folder", "New folder", () => void newFolder(targetDir())))
    .child(new Widget("span").flex("1 1 auto"))
    .child(publishBtn)
    .child(toolBtn("external-link", "Open in Surf", () => void viewInSurf()));

  // ── Statusbar ───────────────────────────────────────────────────────
  const footToggle = () =>
    new Widget("button")
      .attr("type", "button")
      .inlineFlex()
      .justify("center")
      .flexNone()
      .padY(1)
      .padX(3)
      .noBorder()
      .bg("transparent")
      .color("inherit")
      .cursor("pointer")
      .hover((s) => s.color(fg(0.85)));
  const treeToggle = footToggle()
    .mR(6)
    .selected(
      computed(() => treeShown.get()),
      (s) => s.color(accent(1)),
    )
    .bindAttr(
      "aria-pressed",
      computed(() => (treeShown.get() ? "true" : "false")),
    )
    .child(new Icon("sidebar").w(15).h(15))
    .onClick(() => {
      const next = !treeShown.get();
      treeShown.set(next);
      storage.set(TREE_SHOWN_KEY, next ? "1" : "0");
    });
  treeToggle.own(effect(() => treeToggle.tooltip(treeShown.get() ? "Hide pages" : "Show pages")));
  const previewToggle = footToggle()
    .mL("auto")
    .selected(
      computed(() => previewingSig.get()),
      (s) => s.color(accent(1)),
    )
    .bindAttr(
      "aria-pressed",
      computed(() => (previewingSig.get() ? "true" : "false")),
    )
    .child(
      bindWidget(() => new Icon(previewingSig.get() ? "eye" : "eye-off").w(15).h(15)).inlineFlex(),
    )
    .onClick(() => {
      previewing = !previewing;
      syncPreview();
    });
  previewToggle.own(
    effect(() => previewToggle.tooltip(previewingSig.get() ? "Hide preview" : "Show preview")),
  );
  const status = new StatusBar()
    .cls("cb-selectable")
    .tabularNums()
    .flexNone()
    .child(treeToggle)
    .child(new Label().bindText(statusText))
    .child(previewToggle);

  // ── Assembly ────────────────────────────────────────────────────────
  const edit = new Box().grow().minW(0).flexRow().items("stretch").cls("weave-edit");
  let editEl: unknown = null;
  edit.hostEl((el) => (editEl = el));
  edit.child(areaWrap).child(splitter).child(previewPane);
  wireEditorSplitter(editorSplitterEl, areaWrapEl, editEl);

  const main = new Box()
    .grow()
    .minH(0)
    .flexRow()
    .items("stretch")
    .child(tree)
    .child(pagesSplitter)
    .child(edit);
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

  // ── Logic (a straight port of the classic module) ───────────────────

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

  // Seed the preview store from the real IDB the first time it's read.
  // Idempotent — subsequent renders read + write the accumulated overlay.
  async function ensurePreviewStore(): Promise<void> {
    if (previewStoreSeeded) return;
    previewStoreSeeded = true;
    try {
      const real = (await kvSnapshot()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(real)) previewStore.set(k, v);
    } catch (e) {
      console.warn("[weave] preview store seed failed:", e);
    }
  }

  // mkdir each segment of a deep path so the leaf exists.
  async function mkdirp(path: string, leafIcon: string): Promise<void> {
    const parts = path.split("/").filter(Boolean);
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      acc += "/" + parts[i];
      const icon = i === parts.length - 1 ? leafIcon : "px-folder";
      try {
        await mkdir(acc, { icon: appFolderIcon(icon) });
      } catch (e) {
        // EEXIST is fine — anything else is real.
        if (!String((e as Error)?.message || "").includes("EEXIST")) {
          console.warn("[weave] mkdirp failed at", acc, e);
        }
      }
    }
  }

  // The one site is auto-created if missing — no UI, no "create" step.
  // Seeds BOTH the authoring tree (SITE_ROOT) and the deployed tree
  // (PUBLIC_ROOT) with the same starter index.md.
  async function ensureSite(): Promise<void> {
    await mkdirp(SITE_ROOT, "px-globe");
    await mkdirp(PUBLIC_ROOT, "px-globe");
    const indexPath = SITE_ROOT + "/index.md";
    const publicIndexPath = PUBLIC_ROOT + "/index.md";
    if (!(await vfsStat(indexPath).catch(() => null))) {
      let hostname = "MY-COMPUTER";
      try {
        hostname = (await getIdentity()).hostname || hostname;
      } catch {
        /* keep default */
      }
      const body = starterIndex(hostname);
      const rec = { type: "webpage", icon: "px-file-text", title: "Home", body };
      try {
        await vfsWrite(indexPath, rec);
      } catch (e) {
        console.warn("[weave] index seed failed:", e);
      }
    }
    // Seed the deployed copy if it's missing — one-off bootstrap so peers
    // see the starter without a manual Publish.
    if (!(await vfsStat(publicIndexPath).catch(() => null))) {
      const src = (await vfsStat(indexPath).catch(() => null)) as Record<string, unknown> | null;
      if (src) {
        const payload: Record<string, unknown> = { ...src };
        for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
          delete payload[k];
        }
        try {
          await vfsWrite(publicIndexPath, payload);
        } catch (e) {
          console.warn("[weave] public seed failed:", e);
        }
      }
    }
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

  // Build the cb-tree from the site's folder structure: folders are branches
  // (recursing), pages are leaves. `pages` is rebuilt as a flat list.
  async function buildNodes(dir: string): Promise<TreeNode[]> {
    let entries: VfsEntry[] = [];
    try {
      entries = (await vfsList(dir)) as VfsEntry[];
    } catch {
      /* unreadable dir → empty */
    }
    const folders = entries
      .filter((e) => e.type === "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries
      .filter((e) => e.type === "webpage" || e.type === "note")
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodes: TreeNode[] = [];
    for (const f of folders) {
      nodes.push({
        id: f.path,
        label: f.name,
        icon: "px-folder",
        children: await buildNodes(f.path),
      });
    }
    for (const p of files) {
      nodes.push({ id: p.path, label: p.name, icon: "px-file-text" });
      pages.push({ path: p.path, name: p.name });
    }
    return nodes;
  }

  async function renderPageList(): Promise<void> {
    pages = [];
    const nodes = await buildNodes(SITE_ROOT);
    tree.nodes(nodes).expanded(expanded);
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  async function selectPage(path: string): Promise<void> {
    currentPath = path;
    tree.value(path);
    treeSel = path;
    let rec: VfsEntry | null = null;
    try {
      rec = (await vfsStat(path)) as VfsEntry;
    } catch {
      /* missing page → empty editor */
    }
    editor.setValue(rec && typeof rec.body === "string" ? rec.body : "");
    editor.setLanguage(isHtmlPath(path) ? "html" : "markdown");
    editor.setReadOnly(false);
    // Page-specific simulator state doesn't apply to the new page — reset so
    // the preview starts as a plain GET of it.
    resetSimulator();
    if (previewing) void doPreview();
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
    try {
      await vfsPatch(currentPath, { body: editor.getValue() });
      markStatus("Saved");
    } catch (e) {
      console.warn("[weave] save failed:", e);
      markStatus("Save failed");
    }
  }

  async function newPage(dir = SITE_ROOT): Promise<void> {
    const res = await promptNewPage();
    if (!res) return;
    await doSave();
    const path = await uniquePagePath(dir, res.title, res.ext);
    const name = path
      .split("/")
      .pop()!
      .replace(/\.\w+$/, "");
    const starter =
      res.ext === ".html"
        ? "<h1>" + (name || "New Page") + "</h1>\n<p></p>\n"
        : "# " + (name || "New Page") + "\n\n";
    try {
      await vfsWrite(path, {
        type: "webpage",
        icon: "px-file-text",
        title: name,
        body: starter,
      });
    } catch (e) {
      console.warn("[weave] new page failed:", e);
      return;
    }
    if (dir !== SITE_ROOT) expanded.add(dir);
    await renderPageList();
    await selectPage(path);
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
    const clean = name.replace(/[/\\]/g, "-").trim() || "Folder";
    let path = dir + "/" + clean;
    let n = 2;
    while (await vfsStat(path).catch(() => null)) path = dir + "/" + clean + " " + n++;
    try {
      await mkdir(path, { icon: appFolderIcon("px-folder") });
    } catch (e) {
      console.warn("[weave] new folder failed:", e);
      return;
    }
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
    const parent = path.slice(0, slash);
    const oldName = path.slice(slash + 1);
    const next = await promptDialog("New name", {
      title: "Rename",
      defaultValue: oldName,
      okLabel: "Rename",
      trim: true,
    });
    if (next == null) return;
    const clean = next.replace(/[/\\]/g, "-").trim();
    if (!clean || clean === oldName) return;
    const dst = parent + "/" + clean;
    if (await vfsStat(dst).catch(() => null)) {
      await alertDialog(`"${clean}" already exists here.`);
      return;
    }
    try {
      await doSave();
      await vfsRename(path, dst);
    } catch (e) {
      console.warn("[weave] rename failed:", e);
      return;
    }
    // Keep the open page / expansion pointed at the new path.
    if (currentPath === path) currentPath = dst;
    else if (currentPath && currentPath.startsWith(path + "/")) {
      currentPath = dst + currentPath.slice(path.length);
    }
    if (expanded.delete(path)) expanded.add(dst);
    await renderPageList();
    if (currentPath) {
      tree.value(currentPath);
      treeSel = currentPath;
    }
  }

  async function duplicatePage(path: string): Promise<void> {
    if (!path) return;
    const slash = path.lastIndexOf("/");
    const parent = path.slice(0, slash);
    const base = path.slice(slash + 1);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let dst = parent + "/" + stem + " copy" + ext;
    let n = 2;
    while (await vfsStat(dst).catch(() => null)) dst = parent + "/" + stem + " copy " + n++ + ext;
    try {
      await doSave();
      await vfsCopy(path, dst);
    } catch (e) {
      console.warn("[weave] duplicate failed:", e);
      return;
    }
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
    try {
      await moveToTrash(path);
    } catch (e) {
      console.warn("[weave] delete failed:", e);
      return;
    }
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
        setTreeValue(treeEl, null);
        treeSel = null;
      }
    }
    updateStatus();
  }

  // Drag-drop move: source page/folder → target folder (null = site root).
  async function moveItem(sourceId: string, targetId: string | null): Promise<void> {
    const destDir = targetId || SITE_ROOT;
    const base = sourceId.slice(sourceId.lastIndexOf("/") + 1);
    if (sourceId.slice(0, sourceId.lastIndexOf("/")) === destDir) return; // already here
    const dst = destDir + "/" + base;
    if (await vfsStat(dst).catch(() => null)) {
      await alertDialog(`"${base}" already exists there.`);
      return;
    }
    try {
      await doSave();
      await vfsMove(sourceId, dst);
    } catch (e) {
      console.warn("[weave] move failed:", e);
      return;
    }
    if (currentPath === sourceId) currentPath = dst;
    else if (currentPath && currentPath.startsWith(sourceId + "/")) {
      currentPath = dst + currentPath.slice(sourceId.length);
    }
    if (expanded.delete(sourceId)) expanded.add(dst);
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

  // Reconcile the preview chrome with the toggle state.
  function syncPreview(): void {
    previewingSig.set(previewing);
    if (previewing) {
      applySplit(areaWrapEl, storedSplit());
      void doPreview();
    } else {
      clearSplit(areaWrapEl);
    }
  }

  function schedulePreview(): void {
    if (!previewing) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void doPreview(), PREVIEW_DEBOUNCE_MS);
  }

  // The preview runs the page through the SAME renderer the host uses —
  // always against the sandbox overlay. Errors and Console.log calls are
  // collected and shown in the Console tab.
  async function doPreview(): Promise<void> {
    if (!previewing) return;
    const rel = "/" + (currentPath ? currentPath.split("/").pop() : "");
    const sim = readSimulator(rel);
    await ensurePreviewStore();
    const entries: ConsoleEntry[] = [];
    let out = editor.getValue();
    try {
      out = await renderPage(editor.getValue(), {
        path: sim.path,
        query: sim.query,
        method: sim.method,
        post: sim.post,
        preview: true,
        storeOverlay: previewStore,
        onError: (e: { type?: number; line?: number; message: string }) =>
          entries.push({ kind: "error", ...e }),
        onLog: (msg: string) => entries.push({ kind: "log", message: msg }),
      });
    } catch (e) {
      console.warn("[weave] preview render failed:", e);
    }
    setFrameContent(frameEl, wrapPageDoc(out, { html: isHtmlPath(currentPath || "") }));
    consoleEntries.set(entries);
  }

  // Build the request context from the Request-simulator fields.
  function readSimulator(rel: string) {
    const method = (reqMethodSig.get() || "GET").toUpperCase();
    const path = reqPath.getValue().trim() || rel;
    return {
      method,
      path,
      query: method === "POST" ? {} : parsePairs(reqQuery.getValue()),
      post: method === "POST" ? parsePairs(reqPost.getValue()) : {},
    };
  }

  // Parse "key=value" pairs separated by newlines or "&" into an object.
  function parsePairs(str: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of String(str || "").split(/[\n&]+/)) {
      const t = part.trim();
      if (!t) continue;
      const eq = t.indexOf("=");
      if (eq < 0) out[t] = "";
      else out[t.slice(0, eq).trim()] = t.slice(eq + 1);
    }
    return out;
  }

  // Mirror render.js's read-back coercion: a clean integer string round-trips
  // as a number, everything else stays a string.
  function coerceValue(raw: string): string | number {
    const n = Number(raw);
    return raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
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
      await mkdir(PUBLIC_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
      const r = await mirrorTree(SITE_ROOT, PUBLIC_ROOT);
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

  // Full sync — copy every page from srcRoot to dstRoot, recurse into
  // folders, remove anything in dstRoot that isn't in srcRoot.
  async function mirrorTree(srcRoot: string, dstRoot: string) {
    const srcMap = await collectTree(srcRoot);
    const dstMap = await collectTree(dstRoot);

    let written = 0;
    const srcEntries = Array.from(srcMap.entries()).sort(
      ([a], [b]) => a.split("/").length - b.split("/").length,
    );
    for (const [rel, entry] of srcEntries) {
      const dstPath = dstRoot + rel;
      if (entry.type === "folder") {
        if (!dstMap.has(rel)) {
          await mkdir(dstPath, { icon: entry.icon || "px-folder" }).catch(() => {});
        }
        continue;
      }
      const srcRec = (await vfsStat(srcRoot + rel)) as Record<string, unknown> | null;
      if (!srcRec) continue;
      const payload: Record<string, unknown> = { ...srcRec };
      for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
        delete payload[k];
      }
      await vfsWrite(dstPath, payload);
      written++;
    }

    let removed = 0;
    const stale = Array.from(dstMap.keys())
      .filter((rel) => !srcMap.has(rel))
      .sort((a, b) => b.length - a.length);
    for (const rel of stale) {
      try {
        await vfsRemove(dstRoot + rel);
        removed++;
      } catch (e) {
        console.warn("[weave] publish: remove failed", rel, e);
      }
    }
    return { written, removed };
  }

  // Walk a tree, returning Map<relPath, entry>. Relative paths start with "/".
  async function collectTree(rootDir: string): Promise<Map<string, VfsEntry>> {
    const out = new Map<string, VfsEntry>();
    async function walk(dir: string): Promise<void> {
      let entries: VfsEntry[] = [];
      try {
        entries = (await vfsList(dir)) as VfsEntry[];
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = e.path.slice(rootDir.length);
        out.set(rel, e);
        if (e.type === "folder") await walk(e.path);
      }
    }
    await walk(rootDir);
    return out;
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
    const rel = path.startsWith(SITE_ROOT)
      ? path.slice(SITE_ROOT.length)
      : "/" + path.split("/").pop();
    openApp("surf", { url: "surf://" + pubkey + rel });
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

  async function uniquePagePath(dir: string, title: string, ext = ".md"): Promise<string> {
    const cleaned =
      String(title || "")
        .replace(/[/\\]/g, "-")
        .trim() || "Untitled";
    // Strip a known page extension the user may have typed; the format
    // dropdown owns the real extension. (Leaves names like "v1.2" intact.)
    const stem = cleaned.replace(/\.(md|html?|markdown)$/i, "");
    let name = stem + ext;
    let path = dir + "/" + name;
    let n = 2;
    while (await vfsStat(path).catch(() => null)) {
      name = stem + " " + n + ext;
      path = dir + "/" + name;
      n++;
    }
    return path;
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
