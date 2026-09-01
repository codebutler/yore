// Retained Back/Forward/Up + breadcrumb/type-a-path widget shared by Filer
// and the file picker. The host owns history; this widget owns presentation,
// path validation, and folder-completion interaction.

import { stat as vfsStat, list as vfsList } from "./vfs/index.ts";
import type { VfsEntry } from "./vfs/entries.ts";
import { pushHandler } from "./keyboard.ts";
import {
  RBox,
  RGhostButton,
  RIcon,
  RInput,
  RListbox,
  RSpan,
  percent,
  rAccent,
  rForeground,
  rInput,
  rTransparent,
  type RWidget,
} from "../sdk/gui/toolkit.ts";

interface BrokerKey {
  readonly key: string;
}

const pushKeyHandler = pushHandler as unknown as (
  name: string,
  handler: (event: BrokerKey) => boolean,
) => () => void;

const MAX_COMPLETIONS = 8;

interface Completion {
  readonly path: string;
  readonly label: string;
}

function splitPath(path: string): string[] {
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

export interface PathBarOptions {
  path?: string;
  onNavigate: (path: string) => void;
  goBack?: () => void;
  goForward?: () => void;
  goUp?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  canGoUp?: () => boolean;
}

export class PathBar extends RBox {
  #setPathImpl: (next: string) => void = () => {};

  constructor(options: PathBarOptions) {
    super();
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
  let fieldWidget: RInput | null = null;
  let scrollWidget: RBox | null = null;
  let listbox: RListbox<Completion> | null = null;
  let completions: Completion[] = [];
  let highlightIndex = -1;
  let completionToken = 0;

  root.flexRow().items("stretch").gap(6).growAuto().minW(0).mono();

  const navBox = new RBox()
    .flexRow()
    .items("stretch")
    .flexNone()
    .boxBorder()
    .border(rAccent(0.35))
    .bg(rAccent(0.06));
  root.child(navBox);

  const crumbsBox = new RBox()
    .relative()
    .growAuto()
    .minW(0)
    .minH(32)
    .flexRow()
    .items("center")
    .padL(6)
    .padR(24)
    .padY(4)
    .boxBorder()
    .border(rAccent(0.35))
    .bg(rAccent(0.06));
  root.child(crumbsBox);

  let navButtons: RGhostButton[] = [];
  function makeNavButton(
    icon: string,
    label: string,
    activate: (() => void) | undefined,
    disabled: boolean,
    first: boolean,
  ): RGhostButton {
    const button = new RGhostButton()
      .inlineFlex()
      .justify("center")
      .w(28)
      .padX(0)
      .padY(0)
      .color(rForeground(0.9))
      .noBorder()
      .hover((style) => style.bg(rAccent(0.12)))
      .active((style) => style.bg(rAccent(0.12)))
      .ariaLabel(label)
      .tooltip(label)
      .child(new RIcon(icon).w(16).h(16));
    if (!first) button.borderLeft(rAccent(0.35));
    if (disabled) button.disabled().opacity(0.4).cursor("default");
    else if (activate) button.onClick(() => activate());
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
    listbox = null;
    completions = [];
    highlightIndex = -1;
    current.close();
  }

  function dismissCompletions(handle: RListbox<Completion>): void {
    if (listbox !== handle) return;
    listbox = null;
    completions = [];
    highlightIndex = -1;
  }

  function completionRow(item: Completion): RWidget {
    return new RBox()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .items("center")
      .child(new RIcon("folder").w(14).h(14).flexNone())
      .child(new RSpan(item.label).flexNone().nowrap());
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
      let handle: RListbox<Completion>;
      handle = new RListbox<Completion>({
        anchor: fieldWidget,
        matchWidth: true,
        renderRow: completionRow,
        onActivate: (item) => acceptCompletion(item),
        onHover: (_item, index) => {
          if (highlightIndex === index) return;
          highlightIndex = index;
          listbox?.highlight(index);
        },
        onDismiss: () => dismissCompletions(handle),
      });
      listbox = handle;
      root.child(handle);
    }
    listbox.setItems(completions).highlight(highlightIndex);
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
    let entries: VfsEntry[];
    try {
      entries = await vfsList(directory);
    } catch {
      entries = [];
    }
    if (token !== completionToken) return;
    const next: Completion[] = [];
    for (const entry of entries) {
      if (entry.type !== "folder") continue;
      const label = (entry.label as string | undefined) || entry.name || "";
      if (prefix && !label.toLowerCase().startsWith(prefix)) continue;
      next.push({ path: entry.path as string, label });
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
    offEdit = pushKeyHandler("path-bar-edit", (event) => {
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
    if (target !== "/") {
      const entry = await vfsStat(target).catch(() => null);
      if (!entry || entry.type !== "folder") {
        fieldWidget.selectAll();
        return;
      }
    }
    closeCompletions();
    offEdit?.();
    offEdit = null;
    editMode = false;
    fieldWidget = null;
    if (target === currentPath) renderCrumbs();
    else onNavigate(target);
  }

  function makeEditToggle(): RGhostButton {
    const label = editMode ? "Browse path" : "Type a path";
    const button = new RGhostButton()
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
      .color(editMode ? rAccent() : rAccent(0.6))
      .opacity(editMode ? 1 : 0)
      .hover((style) => style.bg(rAccent(0.15)))
      .active((style) => style.bg(rAccent(0.15)))
      .ariaLabel(label)
      .tooltip(label)
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => (editMode ? exitEdit() : enterEdit()))
      .child(new RIcon("text-box").w(15).h(15));
    if (!editMode) button.parentHover((style) => style.opacity(1));
    return button;
  }

  let crumbWidgets: RWidget[] = [];
  function disposeCrumbWidgets(): void {
    for (const widget of crumbWidgets) widget.dispose();
    crumbWidgets = [];
  }

  function scrollToEnd(): void {
    const scroll = scrollWidget;
    if (!scroll) return;
    queueMicrotask(() => {
      if (scroll.lifecycle === "mounted") scroll.scrollToEnd();
    });
  }

  function renderCrumbs(): void {
    disposeCrumbWidgets();

    const scroll = new RBox()
      .growAuto()
      .minW(0)
      .flexRow()
      .items("center")
      .gap(2)
      .layout({ overflowX: "auto", overflowY: "hidden" })
      .thinScrollbar();
    crumbsBox.child(scroll);
    crumbWidgets.push(scroll);
    scrollWidget = scroll;

    if (editMode) {
      crumbsBox.bg(rInput());
      const field = new RInput({ bare: true })
        .growAuto()
        .wFull()
        .minW(0)
        .size("inherit")
        .letterSpacing("inherit")
        .noBorder()
        .m(0)
        .padX(0)
        .padY(0)
        .bg(rTransparent())
        .color(rForeground(0.95))
        .focusStyle((style) => style.outline(rTransparent(), 0))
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

    crumbsBox.bg(rAccent(0.06));
    const segments = splitPath(currentPath);
    const rootButton = new RGhostButton()
      .text("/")
      .flexNone()
      .size("inherit")
      .noBorder()
      .padX(4)
      .padY(1)
      .lineHeight("normal")
      .color(rAccent(0.95))
      .hover((style) => style.underline());
    if (segments.length === 0) rootButton.disabled().color(rForeground(0.95)).cursor("default");
    else rootButton.onClick(() => onNavigate("/"));
    scroll.child(rootButton);
    crumbWidgets.push(rootButton);

    let accumulated = "";
    segments.forEach((segment, index) => {
      if (index > 0) {
        const separator = new RSpan("/").flexNone().color(rForeground(0.45)).padX(1);
        scroll.child(separator);
        crumbWidgets.push(separator);
      }
      accumulated = accumulated === "" ? `/${segment}` : `${accumulated}/${segment}`;
      const button = new RGhostButton()
        .text(segment)
        .flexNone()
        .size("inherit")
        .noBorder()
        .padX(4)
        .padY(1)
        .lineHeight("normal")
        .color(rAccent(0.95))
        .hover((style) => style.underline());
      if (index === segments.length - 1) {
        button.disabled().color(rForeground(0.95)).cursor("default");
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
