import { itemAt } from "../../std/array.ts";
// The path bar: Back/Forward/Up beside a breadcrumb that turns into a
// type-a-path field with folder completion. Filer, the file picker and
// Archiver share it. The host owns history and the folder tree; this widget
// owns presentation, path validation, and the completion interaction.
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
export interface PathBarFolder {
  /** The folder's whole path, from "/". */
  readonly path: string;
  /** What the completion list shows. */
  readonly label: string;
}

/** The tree a path bar browses. */
export interface PathBarFolders {
  /** Whether `path` names a folder the bar may go to. */
  isFolder(path: string): Promise<boolean>;
  /** The folders directly inside `path`. */
  list(path: string): Promise<readonly PathBarFolder[]>;
}

type Completion = PathBarFolder;

/** The desktop's file system, the default tree. */
const fileSystemFolders: PathBarFolders = {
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

export interface PathBarOptions {
  path?: string;
  /** Use the standard unframed tool buttons and compact address field. */
  variant?: "framed" | "toolbar";
  /** The tree to browse: the desktop's file system unless given. */
  folders?: PathBarFolders;
  /** What the root crumb says ("/" unless given — an archive's name). */
  rootLabel?: string;
  onNavigate: (path: string) => void;
  goBack?: () => void;
  goForward?: () => void;
  goUp?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  canGoUp?: () => boolean;
}

export class PathBar extends Widget {
  #setPathImpl: (next: string) => void = () => {};

  constructor(options: PathBarOptions) {
    super("box");
    this.#setPathImpl = initializePathBar(this, options);
  }

  setPath(next: string): void {
    this.#setPathImpl(next);
  }
}

function initializePathBar(
  root: PathBar,
  {
    path = "/",
    variant = "framed",
    folders = fileSystemFolders,
    rootLabel = "/",
    onNavigate,
    goBack,
    goForward,
    goUp,
    canGoBack,
    canGoForward,
    canGoUp,
  }: PathBarOptions,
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

  root.flexRow().items("stretch").gap(6).growAuto().minW(0).uiFont();

  const navBox = new Box()
    .flexRow()
    .items(variant === "toolbar" ? "center" : "stretch")
    .gap(variant === "toolbar" ? 4 : 0)
    .flexNone();
  if (variant === "framed") navBox.boxBorder().border(accent(0.35)).background(accent(0.06));
  root.child(navBox);

  const crumbsBox = new Box()
    .relative()
    .growAuto()
    .minW(0)
    .minH(variant === "toolbar" ? 24 : 32)
    .flexRow()
    .items("center")
    .padL(6)
    .padR(24)
    .padY(variant === "toolbar" ? 2 : 4)
    .boxBorder()
    .border(accent(0.35))
    .background(accent(0.06));
  root.child(crumbsBox);

  let navButtons: Button[] = [];
  function makeNavButton(
    icon: string,
    label: string,
    activate: (() => void) | undefined,
    disabled: boolean,
    first: boolean,
  ): Button {
    if (variant === "toolbar") {
      const button = new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label);
      if (disabled) button.enabled(false);
      else if (activate) button.onClick(activate);
      return button;
    }
    const button = new Button()
      .look("ghost")
      .inlineFlex()
      .justify("center")
      .w(28)
      .padX(0)
      .padY(0)
      .foreground(fg(0.9))
      .noBorder()
      .hover(new Style().background(accent(0.12)))
      .active(new Style().background(accent(0.12)))
      .ariaLabel(label)
      .tooltip(label)
      .child(new Icon(icon).w(16).h(16));
    if (!first) button.borderLeft(accent(0.35));
    if (disabled) button.enabled(false).opacity(0.4).cursor("default");
    else if (activate)
      button.onClick(() => {
        activate();
      });
    return button;
  }

  function renderNavButtons(): void {
    for (const button of navButtons) button.dispose();
    navButtons = [
      makeNavButton("arrow-left", "Back", goBack, !canGoBack?.(), true),
      makeNavButton("arrow-right", "Forward", goForward, !canGoForward?.(), false),
      makeNavButton("arrow-up", "Up", goUp, !canGoUp?.(), false),
    ];
    navBox.children(navButtons);
  }

  function closeCompletions(): void {
    const current = listbox;
    if (!current) return;
    flagLog("yore.files.pathBarDebug", "files-path-bar", "close completions", current.id);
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
          const item = itemAt(completions, index);
          if (item) acceptCompletion(item);
        })
        .onHover(({ index }) => {
          if (highlightIndex === index) return;
          highlightIndex = index;
          listbox?.highlight(index);
        })
        .onDismiss(() => {
          dismissCompletions(handle);
        });
      listbox = handle;
      flagLog("yore.files.pathBarDebug", "files-path-bar", "open completions", {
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
    let found: readonly PathBarFolder[];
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

  function enterEdit(): undefined {
    if (editMode) return;
    editMode = true;
    renderCrumbs();
    offEdit = pushHandler("path-bar-edit", (event) => {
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

  function exitEdit(): undefined {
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
      const currentField = () => fieldWidget;
      currentField()?.selectAll();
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
      .onClick(() => {
        if (editMode) exitEdit();
        else enterEdit();
      })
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
      crumbsBox.background(input());
      scroll.focusWithin(new Style().focusRing());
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
        // The crumb strip around it wears the ring.
        .focusStyle(new Style().focusRing("none"))
        .spellcheck(false)
        .autocapitalize("none")
        .autocomplete("off")
        .ariaLabel("Path")
        .value(currentPath)
        .onBlur(() => {
          exitEdit();
        })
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

    crumbsBox.background(accent(0.06));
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
    else
      rootButton.onClick(() => {
        onNavigate("/");
      });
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
        button.onClick(() => {
          onNavigate(target);
        });
      }
      scroll.child(button);
      crumbWidgets.push(button);
    });

    const toggle = makeEditToggle();
    crumbsBox.child(toggle);
    crumbWidgets.push(toggle);
    scrollToEnd();
  }

  renderNavButtons();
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
    renderNavButtons();
    renderCrumbs();
  };
}
