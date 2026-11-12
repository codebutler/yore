// The path field: a breadcrumb that turns into a type-a-path field with
// folder completion. Filer, the file picker and Archiver share it. The host
// owns history and the folder tree, and its Back/Forward/Up are commands on
// its own toolbar; this widget owns presentation, path validation, and the
// completion interaction.
//
// A path is slash-separated from "/". By default the folders are the
// desktop's file system; a host browsing another tree (an archive's
// contents) passes `folders`. This is a public module but not a Wren
// service: the widget answers keys while a dialog's own Enter would
// otherwise win (the keyboard broker), which Wren cannot express yet.

import { stat as vfsStat, list as vfsList } from "../files.ts";
import { environmentOf } from "../../gui/environment.ts";
import { pushHandler } from "../keyboard.ts";
import {
  Box,
  Icon,
  Input,
  Listbox,
  percent,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as input,
  transparentColor as transparent,
  Widget,
  Style,
  Text,
  Button,
  openListbox,
} from "../../gui/toolkit.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { flagLog } from "../../platform/perf-debug.ts";

const MAX_COMPLETIONS = 8;

/** A folder the path field may complete to. */
export interface PathFieldFolder {
  /** The folder's whole path, from "/". */
  readonly path: string;
  /** What the completion list shows. */
  readonly label: string;
}

/** The tree a path bar browses. */
export interface PathFieldFolders {
  /** Whether `path` names a folder the bar may go to. */
  isFolder(path: string): Promise<boolean>;
  /** The folders directly inside `path`. */
  list(path: string): Promise<readonly PathFieldFolder[]>;
}

type Completion = PathFieldFolder;

/** The desktop's file system, the default tree. */
const fileSystemFolders: PathFieldFolders = {
  async isFolder(path) {
    const entry = await vfsStat(path).catch(() => null);
    return !!entry && entry.type === "folder";
  },
  async list(path) {
    const entries = await vfsList(path).catch(() => []);
    return entries
      .filter((entry) => entry.type === "folder")
      .map((entry) => ({
        path: entry.path as string,
        label: (entry.label as string | undefined) || entry.name || "",
      }));
  },
};

function splitPath(path: string): string[] {
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

export interface PathFieldOptions {
  path?: string;
  /** The tree to browse: the desktop's file system unless given. */
  folders?: PathFieldFolders;
  /** What the root crumb says ("/" unless given — an archive's name). */
  rootLabel?: string;
  onNavigate: (path: string) => void;
}

export class PathField extends Widget {
  #setPathImpl: (next: string) => void = () => {};

  constructor(options: PathFieldOptions) {
    super("box");
    this.#setPathImpl = initializePathField(this, options);
  }

  setPath(next: string): void {
    this.#setPathImpl(next);
  }
}

function initializePathField(
  root: PathField,
  { path = "/", folders = fileSystemFolders, rootLabel = "/", onNavigate }: PathFieldOptions,
): (next: string) => void {
  let currentPath = path || "/";
  let editMode = false;
  let offEdit: (() => void) | null = null;
  let fieldWidget: Input | null = null;
  let scrollWidget: Box | null = null;
  let listbox: Listbox | null = null;
  let completions: Completion[] = [];
  let highlightIndex = -1;
  let completionToken = 0;

  const crumbsBox = root
    .relative()
    .growAuto()
    .minW(0)
    .minH(24)
    .flexRow()
    .items("center")
    .padL(6)
    .padR(24)
    .padY(2)
    .uiFont()
    .boxBorder()
    .border(accent(0.35))
    .background(accent(0.06));

  function closeCompletions(): void {
    const current = listbox;
    if (!current) return;
    flagLog("yore.files.pathFieldDebug", "files-path-field", "close completions", current.id);
    listbox = null;
    completions = [];
    highlightIndex = -1;
    current.close();
  }

  function dismissCompletions(handle: Listbox): void {
    if (listbox !== handle) return;
    listbox = null;
    completions = [];
    highlightIndex = -1;
  }

  function completionRow(item: Completion): Widget {
    return new Box()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .items("center")
      .child(new Icon("folder").w(14).h(14).flexNone())
      .child(new Text(item.label).style("inline").flexNone().nowrap());
  }

  function acceptCompletion(item: Completion): void {
    closeCompletions();
    fieldWidget?.value(item.path);
    void commitInput();
  }

  function renderCompletions(): void {
    if (completions.length === 0 || !fieldWidget) {
      closeCompletions();
      return;
    }
    if (!listbox) {
      const handle: Listbox = openListbox(
        { anchor: fieldWidget, matchWidth: true },
        environmentOf(fieldWidget),
      )
        .onActivate(({ index }) => {
          const item = completions[index];
          if (item) acceptCompletion(item);
        })
        .onHover(({ index }) => {
          if (highlightIndex === index) return;
          highlightIndex = index;
          listbox?.highlight(index);
        })
        .onDismiss(() => dismissCompletions(handle));
      listbox = handle;
      flagLog("yore.files.pathFieldDebug", "files-path-field", "open completions", {
        id: handle.id,
        count: completions.length,
        parent: handle.parent?.id ?? null,
      });
    }
    listbox.rows(completions.map(completionRow)).highlight(highlightIndex);
  }

  async function updateCompletions(): Promise<void> {
    const token = ++completionToken;
    const raw = fieldWidget?.getValue() ?? "";
    if (!raw.startsWith("/")) {
      closeCompletions();
      return;
    }
    const slash = raw.lastIndexOf("/");
    const directory = slash === 0 ? "/" : raw.slice(0, slash);
    const prefix = raw.slice(slash + 1).toLowerCase();
    let found: readonly PathFieldFolder[];
    try {
      found = await folders.list(directory);
    } catch {
      found = [];
    }
    if (token !== completionToken) return;
    const next: Completion[] = [];
    for (const folder of found) {
      if (prefix && !folder.label.toLowerCase().startsWith(prefix)) continue;
      next.push(folder);
      if (next.length >= MAX_COMPLETIONS) break;
    }
    next.sort((a, b) => a.label.localeCompare(b.label));
    completions = next;
    highlightIndex = -1;
    renderCompletions();
  }

  function enterEdit(): void {
    if (editMode) return;
    editMode = true;
    renderCrumbs();
    offEdit = pushHandler("path-field-edit", (event) => {
      if (event.key === "ArrowDown") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex + 1) % completions.length;
        listbox.highlight(highlightIndex);
        return true;
      }
      if (event.key === "ArrowUp") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex - 1 + completions.length) % completions.length;
        listbox.highlight(highlightIndex);
        return true;
      }
      if (event.key === "Enter") {
        const picked = listbox && highlightIndex >= 0 ? completions[highlightIndex] : null;
        if (picked) acceptCompletion(picked);
        else void commitInput();
        return true;
      }
      if (event.key !== "Escape") return false;
      if (listbox) closeCompletions();
      else exitEdit();
      return true;
    });
  }

  function exitEdit(): void {
    if (!editMode) return;
    closeCompletions();
    offEdit?.();
    offEdit = null;
    editMode = false;
    fieldWidget = null;
    renderCrumbs();
  }

  async function commitInput(): Promise<void> {
    if (!fieldWidget) return;
    const raw = fieldWidget.getValue().trim();
    const target = raw === "/" ? "/" : raw.replace(/\/+$/, "") || "/";
    if (target !== "/" && !(await folders.isFolder(target).catch(() => false))) {
      fieldWidget?.selectAll();
      return;
    }
    closeCompletions();
    offEdit?.();
    offEdit = null;
    editMode = false;
    fieldWidget = null;
    if (target === currentPath) renderCrumbs();
    else onNavigate(target);
  }

  function makeEditToggle(): Button {
    const label = editMode ? "Browse path" : "Type a path";
    const button = new Button()
      .look("ghost")
      .inlineFlex()
      .justify("center")
      .absolute()
      .top(percent(50))
      .right(3)
      .translate(0, -9)
      .w(18)
      .h(18)
      .padX(0)
      .padY(0)
      .noBorder()
      .foreground(editMode ? accent() : accent(0.6))
      .opacity(editMode ? 1 : 0)
      .hover(new Style().background(accent(0.15)))
      .active(new Style().background(accent(0.15)))
      .ariaLabel(label)
      .tooltip(label)
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => (editMode ? exitEdit() : enterEdit()))
      .child(new Icon("text-box").w(15).h(15));
    if (!editMode) button.parentHover(new Style().opacity(1));
    return button;
  }

  let crumbWidgets: Widget[] = [];
  function disposeCrumbWidgets(): void {
    for (const widget of crumbWidgets) widget.dispose();
    crumbWidgets = [];
  }

  function scrollToEnd(): void {
    const scroll = scrollWidget;
    if (!scroll) return;
    queueMicrotask(() => {
      if (scroll.lifecycle !== "mounted") return;
      const last = scroll.childNodes.at(-1);
      if (last && last.measure().right > scroll.measure().right + 1) scroll.scrollToEnd();
    });
  }

  function renderCrumbs(): void {
    disposeCrumbWidgets();

    const scroll = widgetKernel(new Box().growAuto().minW(0).flexRow().items("center").gap(2))
      .layout({ overflowX: "auto", overflowY: "hidden" })
      .hideScrollbar();
    crumbsBox.child(scroll);
    crumbWidgets.push(scroll);
    scrollWidget = scroll;

    if (editMode) {
      // The whole field, text and its toggle, wears the ring while typing.
      crumbsBox.background(input()).focusWithin(new Style().focusRing());
      const field = new Input({ bare: true })
        .growAuto()
        .wFull()
        .minW(0)
        .size("inherit")
        .letterSpacing("inherit")
        .noBorder()
        .m(0)
        .padX(0)
        .padY(0)
        .background(transparent())
        .foreground(fg(0.95))
        // The field box around it wears the ring.
        .focusStyle(new Style().focusRing("none"))
        .spellcheck(false)
        .autocapitalize("none")
        .autocomplete("off")
        .ariaLabel("Path")
        .value(currentPath)
        .onBlur(() => exitEdit())
        .onInput(() => void updateCompletions());
      fieldWidget = field;
      scroll.child(field);
      crumbWidgets.push(field);

      const toggle = makeEditToggle();
      crumbsBox.child(toggle);
      crumbWidgets.push(toggle);

      queueMicrotask(() => {
        if (field.lifecycle !== "mounted") return;
        field.focus();
        const end = field.getValue().length;
        field.setTextSelection({ start: end, end });
      });
      return;
    }

    // A focused crumb wears its own ring.
    crumbsBox.background(accent(0.06)).focusWithin(new Style().focusRing("none"));
    const segments = splitPath(currentPath);
    const rootButton = new Button()
      .look("ghost")
      .text(rootLabel)
      .flexNone()
      .size("inherit")
      .noBorder()
      .padX(4)
      .padY(1)
      .lineHeight("normal")
      .foreground(accent(0.95))
      .hover(new Style().underline());
    if (segments.length === 0) rootButton.enabled(false).foreground(fg(0.95)).cursor("default");
    else rootButton.onClick(() => onNavigate("/"));
    scroll.child(rootButton);
    crumbWidgets.push(rootButton);

    let accumulated = "";
    segments.forEach((segment, index) => {
      // "/" is itself the separator after the root; a named root is not.
      if (index > 0 || rootLabel !== "/") {
        const separator = new Text("/").style("inline").flexNone().foreground(fg(0.45)).padX(1);
        scroll.child(separator);
        crumbWidgets.push(separator);
      }
      accumulated = accumulated === "" ? `/${segment}` : `${accumulated}/${segment}`;
      const button = new Button()
        .look("ghost")
        .text(segment)
        .flexNone()
        .size("inherit")
        .noBorder()
        .padX(4)
        .padY(1)
        .lineHeight("normal")
        .foreground(accent(0.95))
        .hover(new Style().underline());
      if (index === segments.length - 1) {
        button.enabled(false).foreground(fg(0.95)).cursor("default");
      } else {
        const target = accumulated;
        button.onClick(() => onNavigate(target));
      }
      scroll.child(button);
      crumbWidgets.push(button);
    });

    const toggle = makeEditToggle();
    crumbsBox.child(toggle);
    crumbWidgets.push(toggle);
    scrollToEnd();
  }

  renderCrumbs();
  crumbsBox.onResize(() => {
    if (!editMode) scrollToEnd();
  });

  root.own(() => {
    closeCompletions();
    offEdit?.();
    offEdit = null;
    editMode = false;
    fieldWidget = null;
    scrollWidget = null;
  });

  return (next: string) => {
    currentPath = next || "/";
    renderCrumbs();
  };
}
