import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// The document dialog: how a document app starts a new document or opens one.
// Tabs over one dialog — New (the app's templates), each of the app's sources
// (Wrench's installed apps), Existing (the file picker's browse view, filtered
// to what the app opens) and Recent. A launch with no file shows it as a
// screen modal; the titlebar menu's New… and Open… show it as a sheet.
// documents.ts acts on the choice; the shape is document-dialog-model.ts.

import {
  Box,
  Icon,
  IconGrid,
  ListView,
  TabbedPane,
  Text,
  computed,
  effect,
  signal,
  foregroundColor as fg,
  type KeyStrokeSample,
  type Widget,
} from "../../../gui/toolkit.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { KeySample } from "../../../platform/input.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { customDialog } from "../../dialog/internal/open-dialog.ts";
import {
  loadPickerBrowseView,
  type PickerBrowseViewFactory,
} from "../../dialog/internal/file-picker-browse.ts";
import { isTextInput, pushHandler } from "../../keyboard.ts";
import { folder } from "../../files.ts";
import type { DocumentCfg, DocumentSourceItem, DocumentTemplate } from "../model.ts";
import {
  dialogTabs,
  dialogTitle,
  existingStartFolder,
  iconName,
  initialTab,
  newTemplates,
  recentRows,
  sourceTab,
  type DocumentDialogTab,
} from "./document-dialog-model.ts";

/** What the dialog chose. */
export type DocumentChoice =
  | { readonly kind: "template"; readonly template: DocumentTemplate }
  | { readonly kind: "file"; readonly path: string };

export interface DocumentDialogRequest {
  /** The window it is a sheet on; none: a centered screen modal. */
  readonly parent?: Window | null;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  readonly signal?: AbortSignal;
  /** Open on the New tab, or on Recent/Existing. */
  readonly tab: "new" | "open";
  /** The app's recents that still exist, newest first. */
  readonly recents: readonly string[];
  /** `tab`: the Existing tab is the file picker's browse view. `button`: the
   *  host's file panels stand alone (the Mac's), so the dialog has no
   *  Existing tab and an Open… button answers "browse" instead. */
  readonly existing: "tab" | "button";
}

const TILE_WIDTH = 88;

// localStorage["yore.documents.dialogDebug"]="1" traces each dialog.
const debug = (...args: unknown[]) => {
  if (readLocalStorage("yore.documents.dialogDebug") === "1")
    console.debug("[document-dialog]", ...args);
};

/** Show the dialog; resolves the choice, "help", "browse" (its Open…
 *  button, without an Existing tab), or null when cancelled. */
export async function showDocumentDialog(
  cfg: DocumentCfg,
  request: DocumentDialogRequest,
): Promise<DocumentChoice | "help" | "browse" | null> {
  const embedded = request.existing === "tab";
  const createBrowseView = embedded ? await loadPickerBrowseView() : null;
  if (request.signal?.aborted) return null;
  const tabs = dialogTabs(cfg, embedded);
  const templates = newTemplates(cfg);
  const recents = recentRows(request.recents);
  const tab = signal<DocumentDialogTab>(initialTab(cfg, request.tab, recents.length, embedded));
  debug("open", cfg.appLabel, tab.get(), "recents", recents.length);

  // Each tab keeps its own selection, so switching tabs and back keeps it.
  const choices = new Map<DocumentDialogTab, ReturnType<typeof signal<DocumentChoice | null>>>();
  const choiceSignal = (value: DocumentDialogTab) => {
    let s = choices.get(value);
    if (!s) {
      s = signal<DocumentChoice | null>(null);
      choices.set(value, s);
    }
    return s;
  };
  const current = computed(() => choiceSignal(tab.get()).get());

  let dialog: ReturnType<typeof customDialog> | null = null;
  const accept = () => dialog?.accept();

  function arrowKeys(grid: IconGrid, sample: KeyStrokeSample) {
    if (sample.kind !== "down" || sample.composing) return;
    const handled = grid.handleKey({
      key: sample.key,
      shiftKey: sample.shift,
      ctrlKey: sample.ctrl,
      altKey: sample.alt,
      metaKey: sample.meta,
    });
    return handled ? ({ type: "consume" } as const) : undefined;
  }
  function describedPane(grid: Widget, description: () => string): Box {
    return new Box()
      .flexCol()
      .grow()
      .minH(0)
      .children([
        new Box().flexCol().grow().minH(0).child(grid),
        // A hairline parts the scrolling grid from the description under it.
        // Two lines' room, so a longer line wraps instead of being cut.
        new Text()
          .borderTop(fg(0.15))
          .h(47)
          .padT(6)
          .padX(8)
          .lineHeight(1.25)
          .foreground(fg(0.8))
          .bindText(computed(description)),
      ]);
  }

  const panes = new Map<DocumentDialogTab, Widget>();
  const focusTargets = new Map<DocumentDialogTab, Widget>();

  // ── New: the app's templates ─────────────────────────────────────────
  if (templates.length) {
    const chosen = choiceSignal("new");
    chosen.set({
      kind: "template",
      template: checkedInvariant(templates[0], "required templates[0]"),
    });
    const grid = new IconGrid()
      .tileWidth(TILE_WIDTH)
      .ariaLabel("New document templates")
      .onOpen(() => accept())
      .onSelectionChange((ids) => {
        const template = templates.find((t) => t.id === ids[0]);
        chosen.set(template ? { kind: "template", template } : null);
      });
    grid.onKeyStroke((sample) => arrowKeys(grid, sample));
    for (const template of templates)
      grid.iconTile({
        id: template.id,
        icon: template.icon,
        label: template.title,
        selected: template === templates[0],
      });
    panes.set(
      "new",
      describedPane(grid, () => {
        const c = chosen.get();
        return c?.kind === "template" ? (c.template.description ?? "") : "";
      }),
    );
    focusTargets.set("new", grid);
  }

  // ── Sources: listed now, grouped by heading ──────────────────────────
  for (const source of cfg.sources ?? []) {
    const value = sourceTab(source.id);
    const chosen = choiceSignal(value);
    let items: readonly DocumentSourceItem[] = [];
    try {
      items = await source.list();
    } catch (error) {
      console.warn("[document-dialog] source failed:", source.id, error);
    }
    const grid = new IconGrid()
      .tileWidth(TILE_WIDTH)
      .ariaLabel(source.label)
      .onOpen(() => accept())
      .onSelectionChange((ids) => {
        chosen.set(ids[0] ? { kind: "file", path: ids[0] } : null);
      });
    grid.onKeyStroke((sample) => arrowKeys(grid, sample));
    for (const group of new Set(items.map((item) => item.group))) {
      if (group) grid.group(group);
      for (const item of items.filter((entry) => entry.group === group))
        grid.iconTile({
          id: item.path,
          icon: item.icon ?? iconName(cfg.fileIcon),
          label: item.title,
          selected: item === items[0],
        });
    }
    if (items[0]) chosen.set({ kind: "file", path: items[0].path });
    panes.set(
      value,
      describedPane(grid, () => {
        const c = chosen.get();
        if (c?.kind !== "file") return "";
        return items.find((item) => item.path === c.path)?.description ?? "";
      }),
    );
    focusTargets.set(value, grid);
  }
  if (request.signal?.aborted) return null;

  // ── Existing: the file picker's browse view, filtered ────────────────
  function existingPane(create: PickerBrowseViewFactory) {
    const existingChoice = choiceSignal("existing");
    const browse = create({
      startPath: existingStartFolder(recents, cfg.startFolder ?? folder("documents")),
      multi: false,
      selectableTypes: null,
      acceptFolders: false,
      fileAccept: cfg.fileAccept,
      onNavigate: () => {
        existingChoice.set(null);
      },
      onOpenFile: (entry) => {
        existingChoice.set({ kind: "file", path: entry.path });
        accept();
      },
      onSelectionChange: (paths) => {
        let last: string | null = null;
        for (const path of paths) last = path;
        existingChoice.set(
          last && browse.entryType(last) !== "folder" ? { kind: "file", path: last } : null,
        );
      },
    });
    panes.set("existing", new Box().flexCol().grow().minH(0).child(browse.root));
    // The picker's navigation and prefix keys, only while Existing is in front. Pushed before
    // the dialog opens, so its Enter/Escape handler sits above and wins those.
    const offKeyNav = pushHandler("document-dialog-nav", (e: KeySample) => {
      if (tab.get() !== "existing" || isTextInput(e)) return false;
      if (
        ![
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          "Home",
          "End",
          "PageUp",
          "PageDown",
        ].includes(e.key) &&
        !(e.key.length === 1 && !e.ctrl && !e.alt && !e.meta && /\S/.test(e.key))
      )
        return false;
      return browse.handleArrowKey({
        key: e.key,
        shiftKey: e.shift,
        altKey: e.alt,
        ctrlKey: e.ctrl,
        metaKey: e.meta,
      });
    });
    return { browse, offKeyNav };
  }
  const existingTab = createBrowseView ? existingPane(createBrowseView) : null;

  // ── Recent ────────────────────────────────────────────────────────────
  const recentChoice = choiceSignal("recent");
  if (recents[0]) recentChoice.set({ kind: "file", path: recents[0].path });
  const recentList = new ListView<string>()
    .noBorder()
    .bindRows(
      signal(
        recents.map((row) => ({
          id: row.path,
          label: `${row.name}   —   ${row.folder}`,
          leading: new Icon(iconName(cfg.fileIcon)).w(16).h(16),
        })),
      ),
    )
    .bindValue(
      computed(() => {
        const c = recentChoice.get();
        return c?.kind === "file" ? c.path : null;
      }),
    )
    .onChange((path) => {
      if (typeof path !== "string") return;
      recentChoice.set({ kind: "file", path });
    })
    .onItemDoubleClick(() => accept())
    .empty("No recent documents yet. Documents you open appear here.")
    .grow()
    .minH(0)
    .scrollY();
  panes.set("recent", new Box().flexCol().grow().minH(0).child(recentList));
  focusTargets.set("recent", recentList);

  // ── Tabs ──────────────────────────────────────────────────────────────
  // Connected tabs: the panes' frame is the only border around each tab's
  // content, so the grids and lists inside it carry none of their own, and
  // sit flush against it.
  const pane = new TabbedPane(tabs, { variant: "connected" }).bindValue(tab).onChange((value) => {
    tab.set(value);
  });
  for (const { value } of tabs) {
    const widget = panes.get(value);
    if (widget) pane.pane(value, widget);
  }
  const body = new Box().flexCol().grow().minH(0).child(pane);

  dialog = customDialog({
    title: dialogTitle(cfg),
    body,
    okLabel: "Open",
    cancelLabel: "Cancel",
    extraButtons: [
      ...(cfg.help ? [{ label: "Help", value: "help", leading: true }] : []),
      // The host's own Open panel stands in for the Existing tab.
      ...(embedded ? [] : [{ label: "Open…", value: "browse" }]),
    ],
    primaryEnabled: current.get() !== null,
    initialFocus: focusTargets.get(tab.get()) ?? null,
    growBody: true,
    resize: { width: 600, height: 480, minWidth: 460, minHeight: 380 },
    parent: request.parent ?? null,
    signal: request.signal ?? null,
  });
  const opened = dialog;
  const stopPrimary = effect(() => {
    opened.setPrimaryEnabled(current.get() !== null);
  });
  let first = true;
  const stopFocus = effect(() => {
    const value = tab.get();
    if (first) {
      first = false;
      return;
    }
    focusTargets.get(value)?.focus();
  });
  const release = () => {
    stopPrimary();
    stopFocus();
    existingTab?.offKeyNav();
    existingTab?.browse.destroy();
  };
  // A withdrawn dialog never answers, so what follows the await never runs.
  request.signal?.addEventListener("abort", release, { once: true });
  const answer = await opened.result();
  request.signal?.removeEventListener("abort", release);
  const choice = current.get();
  release();
  debug("answer", answer, choice);
  if (answer === "help") return "help";
  if (answer === "browse") return "browse";
  return answer === true ? choice : null;
}
