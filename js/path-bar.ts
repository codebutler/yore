// Hybrid path bar — Back/Forward/Up nav buttons + a breadcrumb frame that
// toggles to a free-text path input, with folder-completion autocomplete.
// Shared by the file picker and Filer.
//
//   const bar = await createPathBar({
//     path: '/Home',
//     onNavigate: (p) => goTo(p),     // crumb click, a completion accept, or
//                                      // a committed typed path
//     goBack, goForward, goUp,        // () => void  — host owns history
//     canGoBack, canGoForward, canGoUp, // () => bool — drive the disabled state
//   });
//   topbar.appendChild(bar.el);
//   // …on navigation:
//   bar.setPath(newPath);
//   // …on teardown (pops any pending path-edit keyboard handler, closes any
//   // open completion popup):
//   bar.destroy();
//
// The bar owns NO history and NO view-mode toggle — both are the host's
// job. It only renders the current path (as crumbs or an editable field)
// and reports navigation intent through `onNavigate` / the go* callbacks.
//
// Breadcrumb ⇄ text-entry: the frame shows clickable crumbs by default;
// the pencil toggle at its right swaps in a text input. Enter/Escape are
// claimed via a keyboard-broker handler pushed ON TOP of any host handler
// (the file picker's dialog handler, Filer's window key handler) so they
// commit / cancel the field rather than confirming / cancelling the host.
// A typed path is validated with vfs.stat — only an existing folder
// commits; anything else keeps the field open with its text reselected.
//
// Folder-completion autocomplete (shell-migration epic #420, picker-family
// PR-A3): while editing, an `openListbox` popup (sdk/gui/listbox.ts — this is
// its THIRD real consumer, after run-dialog's app/path suggestions and
// buzz's @mention list) lists the typed path's parent directory's FOLDER
// children, filtered by the trailing segment as a prefix. The highlight is
// caller-owned (this module's own ArrowUp/ArrowDown handling inside the
// pushHandler above — the listbox itself never registers a keyboard broker
// handler), rows activate on pointerdown so a click never blurs the input
// first, and Enter on a highlighted row ACCEPTS IT EXACTLY LIKE A CLICK —
// fills the field with the completion's full path and commits (navigates +
// exits edit mode) — rather than merely filling the field and leaving edit
// mode open. This mirrors "click a suggestion" 1:1 and matches a path bar's
// job (typing a KNOWN destination), unlike run-dialog's own listbox, which
// auto-highlights its first result (an app-launcher omnibox, where "just
// press Enter" on the top hit is the common case). A path bar autocompleting
// a wrong first guess and launching you into the wrong folder on a bare
// Enter would be a worse failure mode, so nothing is highlighted until the
// user presses an arrow key — a bare Enter with nothing highlighted always
// falls through to the existing vfs.stat-validated commit of the raw typed
// text. Escape is staged like run-dialog's: the first press (while the
// completion popup is open) only dismisses it; a second press exits edit
// mode. "Debounce" is the same staleness-token pattern run-dialog's own
// matchPath() uses (bump a counter per keystroke, discard a resolved vfsList
// whose token is stale) rather than a setTimeout — vfsList's latency doesn't
// warrant a real timer, and this is the established in-repo convention.
//
// Toolkit widgets, boot-graph note: path-bar.js is reached from
// js/file-picker.js, which sits in main.js's pre-swControlled static import
// graph (main.js → run-dialog.js → file-picker.js, armed at boot for the F2/
// Run-dialog "Browse…" path and the Start-menu picker uses) — so this module
// must not statically import a `.ts` file (the first uncontrolled page load
// can't transpile raw TypeScript; see run-dialog.js's identical header
// note). sdk/gui/toolkit.ts + sdk/gui/listbox.ts are loaded lazily inside
// createPathBar() instead, cached after first resolution so every call after
// the very first is instant. createPathBar() is therefore async — both
// callers (file-picker.js's pickPath, filer-window.ts's refresh) already run
// inside an async function and await it.

import { stat as vfsStat, list as vfsList } from "./vfs/index.ts";
import type { VfsEntry } from "./vfs/entries.ts";
import { pushHandler } from "./keyboard.ts";
import { appendHostChild } from "../sdk/platform/dom.ts";

export interface PathBarHandle {
  el: unknown; // opaque; use mountInto() in DOM-free contexts
  mountInto: (host: unknown) => void;
  setPath: (next: string) => void;
  destroy: () => void;
}

// keyboard.ts's pushHandler signature is over-inferred from its many call
// sites — retype it structurally at the import seam.
const pushKeyHandler = pushHandler as unknown as (
  name: string,
  handler: (e: KeyboardEvent) => boolean,
) => () => void;

const MAX_COMPLETIONS = 8;

// Cached across calls — see the boot-graph note above.
type ToolkitMod = typeof import("../sdk/gui/toolkit.ts");
type ListboxMod = typeof import("../sdk/gui/listbox.ts");
type Engine = {
  Box: ToolkitMod["Box"];
  Span: ToolkitMod["Span"];
  Icon: ToolkitMod["Icon"];
  GhostButton: ToolkitMod["GhostButton"];
  Input: ToolkitMod["Input"];
  accent: ToolkitMod["accent"];
  fg: ToolkitMod["fg"];
  openListbox: ListboxMod["openListbox"];
};
let enginePromise: Promise<Engine> | null = null;
function loadEngine() {
  return (enginePromise ??= Promise.all([
    import("../sdk/gui/toolkit.ts"),
    import("../sdk/gui/listbox.ts"),
  ]).then(([toolkitMod, listboxMod]) => ({
    Box: toolkitMod.Box,
    Span: toolkitMod.Span,
    Icon: toolkitMod.Icon,
    GhostButton: toolkitMod.GhostButton,
    Input: toolkitMod.Input,
    accent: toolkitMod.accent,
    fg: toolkitMod.fg,
    openListbox: listboxMod.openListbox,
  })));
}

// The one genuinely CSS-only bit inline styles can't express: hiding the
// crumb scroller's own scrollbar (`::-webkit-scrollbar` is a pseudo-element;
// `scrollbar-width` alone only covers Firefox). Adopted via Widget.rootCss —
// path-bar.js sits outside js/apps/**, so the toolkit-purity gate (which
// forbids app-side rootCss — see .claude/rules/gui-apps.md) doesn't apply to
// it, and this is exactly the escape hatch's intended shape: a rule keyed on
// a stable class this module itself controls, nothing a fluent call reaches.
const HIDE_SCROLLBAR_CSS = `
.yore-path-bar-scroll::-webkit-scrollbar { display: none; }
`;

function splitPath(path: string) {
  // '/' → []; '/Home' → ['Home']; '/Home/Documents' → ['Home','Documents'].
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

/**
 * @param {{
 *   path?: string,
 *   onNavigate: (path: string) => void,
 *   goBack?: () => void, goForward?: () => void, goUp?: () => void,
 *   canGoBack?: () => boolean, canGoForward?: () => boolean, canGoUp?: () => boolean,
 * }} opts
 */
export async function createPathBar({
  path = "/",
  onNavigate,
  goBack,
  goForward,
  goUp,
  canGoBack,
  canGoForward,
  canGoUp,
}: {
  path?: string;
  onNavigate: (path: string) => void;
  goBack?: () => void;
  goForward?: () => void;
  goUp?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  canGoUp?: () => boolean;
}): Promise<PathBarHandle> {
  const engine = await loadEngine();
  const { Box, Span, Icon, GhostButton, Input, accent, fg, openListbox } = engine;

  let currentPath = path || "/";

  // Path-bar text-entry mode: the crumb frame swaps to a text input.
  let editMode = false;
  /** @type {(() => void) | null} */
  let offEdit: (() => void) | null = null;
  /** @type {InstanceType<typeof Input> | null} */
  let fieldWidget: InstanceType<typeof Input> | null = null;
  // The current crumb scroller widget (recreated on every render). Kept so
  // the resize observer can re-pin it to the end when the frame narrows.
  let scrollWidget: InstanceType<typeof Box> | null = null;

  // Autocomplete state — edit mode only. `completionToken` is the staleness
  // guard for `updateCompletions`' vfsList await (see the header comment).
  /** @type {import("../sdk/gui/listbox.ts").ListboxHandle<{path: string, label: string}> | null} */
  let listbox:
    | import("../sdk/gui/listbox.ts").ListboxHandle<{ path: string; label: string }>
    | null = null;
  /** @type {Array<{path: string, label: string}>} */
  let completions: Array<{ path: string; label: string }> = [];
  let highlightIndex = -1;
  let completionToken = 0;

  function scrollToEnd() {
    if (scrollWidget) scrollWidget.setScrollLeft(scrollWidget.scrollWidth());
  }

  // ── Widget tree — built once; contents are rebuilt in place on every
  // renderNavButtons()/renderCrumbs() (setPath, edit-toggle, completions). ──

  const root = new Box()
    .flexRow()
    .items("stretch")
    .gap(6)
    .growAuto()
    .minW(0)
    .font("'VT323', monospace");

  const navBox = new Box()
    .flexRow()
    .items("stretch")
    .flexNone()
    .boxBorder()
    .border(accent(0.35))
    .bg(accent(0.06));
  root.child(navBox);

  const crumbsBox = new Box()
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
    .border(accent(0.35))
    .bg(accent(0.06))
    .group(); // the edit-toggle reveals on hover of this whole frame
  root.child(crumbsBox);

  // ── Nav buttons — rebuilt (disposed + recreated) on every setPath, since
  // the enabled/disabled state depends on the host's canGo*() callbacks. ──

  /** @type {InstanceType<typeof GhostButton>[]} */
  let navBtnWidgets: InstanceType<typeof GhostButton>[] = [];
  function disposeNavButtons() {
    for (const w of navBtnWidgets) w.dispose();
    navBtnWidgets = [];
  }

  function makeNavBtn(
    iconName: string,
    label: string,
    onClick: (() => void) | undefined,
    disabled: boolean,
    isFirst: boolean,
  ) {
    // color("inherit") reproduces the classic `.yore-path-bar-nav-btn { color:
    // inherit; }` — GhostButton/Button's own default is fg(0.9), a slightly
    // different alpha from the host's ambient text color (fg(0.95) in the
    // file picker's body). Icons paint via currentColor, so this is visible.
    // noBorder() matters beyond color: GhostButton's own border("transparent")
    // is still `1px solid transparent` (a real, if invisible, 1px box on
    // every side) — 2px wider than the classic `.yore-path-bar-nav-btn`'s
    // literal `border: 0`. Reset to 0 first, THEN add just the divider.
    const btn = new GhostButton()
      .inlineFlex()
      .justify("center")
      .w(28)
      .padX(0)
      .padY(0)
      .color("inherit")
      .noBorder()
      .hover((s) => s.bg(accent(0.12)))
      .active((s) => s.bg(accent(0.12)));
    if (!isFirst) btn.borderLeft(accent(0.35));
    btn.attr("aria-label", label);
    btn.tooltip(label);
    if (disabled) {
      btn.disabled(true).opacity(0.4).cursor("default");
    } else if (onClick) {
      btn.onClick(onClick);
    }
    btn.child(new Icon(iconName).size(16));
    return btn;
  }

  function renderNavButtons() {
    disposeNavButtons();
    navBtnWidgets = [
      makeNavBtn("arrow-left", "Back", goBack, !canGoBack?.(), true),
      makeNavBtn("arrow-right", "Forward", goForward, !canGoForward?.(), false),
      makeNavBtn("arrow-up", "Up", goUp, !canGoUp?.(), false),
    ];
    for (const w of navBtnWidgets) navBox.child(w);
  }

  // ── Completions popup ──────────────────────────────────────────────────

  function closeCompletions() {
    if (!listbox) return;
    const lb = listbox;
    listbox = null;
    completions = [];
    highlightIndex = -1;
    lb.close();
  }

  function buildCompletionRow(item: { label: string }) {
    return new Box()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .items("center")
      .child(new Icon("folder").w(14).h(14).flexNone())
      .child(new Span(item.label).flexNone().whiteSpace("nowrap"));
  }

  function acceptCompletion(item: { path: string; label?: string }) {
    closeCompletions();
    if (fieldWidget) fieldWidget.value(item.path);
    void commitInput();
  }

  function renderCompletions() {
    if (completions.length === 0) {
      closeCompletions();
      return;
    }
    if (!listbox) {
      listbox = openListbox<{ path: string; label: string }>({
        anchor: () => fieldWidget!.rect(),
        placement: "bottom-start",
        matchWidth: true,
        className: "yore-path-bar-completions",
        renderRow: buildCompletionRow,
        onActivate: (item) => acceptCompletion(item),
        onHover: (item, i) => {
          if (highlightIndex !== i) {
            highlightIndex = i;
            listbox?.setHighlight(i);
          }
        },
      });
    }
    listbox!.setItems(completions);
    listbox!.setHighlight(highlightIndex);
  }

  async function updateCompletions() {
    const my = ++completionToken;
    const raw = fieldWidget ? fieldWidget.getValue() : "";
    if (!raw.startsWith("/")) {
      closeCompletions();
      return;
    }
    const slash = raw.lastIndexOf("/");
    const dir = slash === 0 ? "/" : raw.slice(0, slash);
    const prefix = raw.slice(slash + 1).toLowerCase();
    let entries: VfsEntry[];
    try {
      entries = await vfsList(dir);
    } catch {
      entries = [];
    }
    if (my !== completionToken) return; // a later keystroke already superseded this
    const out = [];
    for (const e of entries) {
      if (e.type !== "folder") continue;
      const label = (e.label as string | undefined) || e.name || "";
      if (prefix && !label.toLowerCase().startsWith(prefix)) continue;
      out.push({ path: e.path as string, label });
      if (out.length >= MAX_COMPLETIONS) break;
    }
    out.sort((a, b) => a.label.localeCompare(b.label));
    completions = out;
    highlightIndex = -1; // never auto-highlighted — see the header comment
    renderCompletions();
  }

  // ── Edit mode ───────────────────────────────────────────────────────────

  function enterEdit() {
    if (editMode) return;
    editMode = true;
    renderCrumbs();
    // Pushed after the host's handler → on top → first crack at keys.
    offEdit = pushKeyHandler("path-bar-edit", (e) => {
      if (e.key === "ArrowDown") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex + 1) % completions.length;
        listbox.setHighlight(highlightIndex);
        return true;
      }
      if (e.key === "ArrowUp") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex - 1 + completions.length) % completions.length;
        listbox.setHighlight(highlightIndex);
        return true;
      }
      if (e.key === "Enter") {
        const picked = listbox && highlightIndex >= 0 ? completions[highlightIndex] : null;
        if (picked) acceptCompletion(picked);
        else commitInput();
        return true;
      }
      if (e.key === "Escape") {
        // Staged like run-dialog's: dismiss the popup first, exit edit mode
        // on a second press (with nothing left to dismiss).
        if (listbox) {
          closeCompletions();
          return true;
        }
        exitEdit();
        return true;
      }
      return false;
    });
  }

  function exitEdit() {
    if (!editMode) return;
    closeCompletions();
    if (offEdit) {
      offEdit();
      offEdit = null;
    }
    editMode = false;
    fieldWidget = null;
    renderCrumbs();
  }

  async function commitInput() {
    if (!fieldWidget) return;
    const raw = fieldWidget.getValue().trim();
    const target = raw === "/" ? "/" : raw.replace(/\/+$/, "") || "/";
    if (target !== "/") {
      const s = await vfsStat(target).catch(() => null);
      if (!s || s.type !== "folder") {
        fieldWidget.selectAll();
        return;
      } // invalid — keep editing
    }
    closeCompletions();
    if (offEdit) {
      offEdit();
      offEdit = null;
    }
    editMode = false;
    fieldWidget = null;
    if (target === currentPath) renderCrumbs();
    else onNavigate(target);
  }

  function makeEditToggle() {
    const label = editMode ? "Browse path" : "Type a path";
    const b = new GhostButton()
      .inlineFlex()
      .justify("center")
      .absolute()
      .top("50%")
      .right(3)
      .w(18)
      .h(18)
      .padX(0)
      .padY(0)
      .noBorder()
      .color(editMode ? accent(1) : accent(0.6))
      .opacity(editMode ? 1 : 0)
      .hover((s) => s.bg(accent(0.15)))
      .active((s) => s.bg(accent(0.15)));
    if (!editMode) b.groupHover((s) => s.opacity(1));
    b.style("transform", "translateY(-50%)");
    b.attr("aria-label", label);
    b.tooltip(label);
    // Keep the input focused when clicking the toggle (so its blur — which
    // would exit edit mode — doesn't race our click).
    b.on("mousedown", (e) => e.preventDefault());
    b.onClick(() => (editMode ? exitEdit() : enterEdit()));
    b.child(new Icon("text-box").size(15));
    return b;
  }

  // ── Crumb / edit-field render ───────────────────────────────────────────

  /** @type {Array<{ dispose(): void }>} */
  let crumbWidgets: Array<{ dispose(): void }> = [];
  function disposeCrumbWidgets() {
    for (const w of crumbWidgets) w.dispose();
    crumbWidgets = [];
  }

  function renderCrumbs() {
    disposeCrumbWidgets();

    // Inner scroller holds the crumbs / text input; the crumb frame itself
    // stays put so the absolutely-positioned edit toggle never scrolls away.
    const scroll = new Box()
      .cls("yore-path-bar-scroll")
      .growAuto()
      .minW(0)
      .flexRow()
      .items("center")
      .gap(2)
      .rootCss(HIDE_SCROLLBAR_CSS);
    scroll.style("overflow-x", "auto");
    scroll.style("overflow-y", "hidden");
    scroll.style("scrollbar-width", "none");
    crumbsBox.child(scroll);
    crumbWidgets.push(scroll);
    scrollWidget = scroll;

    if (editMode) {
      // While typing a path the frame reads as a text field.
      crumbsBox.bg("var(--bg-input)");
      const field = new Input({ bare: true })
        .growAuto()
        .minW(0)
        .font("inherit")
        .size("inherit")
        .noBorder()
        .m(0)
        .padX(0)
        .padY(0)
        .bg("transparent")
        .color(fg(0.95))
        .focusStyle((i) => i.outline("none"));
      field.style("letter-spacing", "inherit");
      field.attr("spellcheck", "false");
      field.attr("autocapitalize", "off");
      field.attr("autocomplete", "off");
      field.value(currentPath);
      field.on("blur", () => exitEdit());
      field.onInput(() => void updateCompletions());
      fieldWidget = field;
      scroll.child(field);
      crumbWidgets.push(field);

      const toggle = makeEditToggle();
      crumbsBox.child(toggle);
      crumbWidgets.push(toggle);

      requestAnimationFrame(() => {
        field.focus();
        const end = field.getValue().length;
        field.setSelectionRange(end, end); // cursor at end, no select-all
      });
      return;
    }
    crumbsBox.bg(accent(0.06));

    const segments = splitPath(currentPath);

    // Root segment ("/") is always present. flexNone() is load-bearing (not
    // cosmetic): without it these buttons default to flex-shrink:1 with
    // GhostButton's own minW(0), so the scroll container's flex layout would
    // shrink them below their text's natural width once content overflows —
    // white-space:nowrap then paints the overflowing text ON TOP of the next
    // crumb instead of scrolling. flex:0 0 auto forces the SCROLLER to
    // overflow (and scroll), never the crumbs to compress — matches the
    // classic `.yore-path-bar-crumb { flex: 0 0 auto; }`.
    // .size("inherit").lineHeight("normal") reproduces the classic
    // `font: inherit` shorthand (gui-apps.md's documented recipe — resets
    // font-size AND line-height off base.css's plain `button { font-size:
    // 14px; line-height: 18px }` back to whatever the host's ambient size
    // is — 15px in the file picker's `.yore-file-picker` body, unset/14px in
    // Filer's toolkit chrome — WITHOUT this override the crumb always
    // rendered at base.css's flat 14px regardless of host).
    const rootBtn = new GhostButton("/")
      .flexNone()
      .size("inherit")
      .lineHeight("normal")
      .noBorder()
      .padX(4)
      .padY(1)
      .color(accent(0.95))
      .hover((s) => s.underline());
    if (segments.length === 0) {
      rootBtn.disabled(true).color(fg(0.95)).cursor("default");
    } else {
      rootBtn.cursor("pointer").onClick(() => onNavigate("/"));
    }
    scroll.child(rootBtn);
    crumbWidgets.push(rootBtn);

    let acc = "";
    segments.forEach((seg: string, i: number) => {
      // No separator before the first segment — the root "/" button
      // already supplies that slash.
      if (i > 0) {
        const sep = new Span("/").flexNone().color(fg(0.45)).padX(1);
        scroll.child(sep);
        crumbWidgets.push(sep);
      }

      acc = acc === "" ? "/" + seg : acc + "/" + seg;
      const btn = new GhostButton(seg)
        .flexNone()
        .size("inherit")
        .lineHeight("normal")
        .noBorder()
        .padX(4)
        .padY(1)
        .color(accent(0.95))
        .hover((s) => s.underline());
      if (i === segments.length - 1) {
        btn.disabled(true).color(fg(0.95)).cursor("default");
      } else {
        const target = acc;
        btn.cursor("pointer").onClick(() => onNavigate(target));
      }
      scroll.child(btn);
      crumbWidgets.push(btn);
    });

    const toggle = makeEditToggle();
    crumbsBox.child(toggle);
    crumbWidgets.push(toggle);

    // Default to the end (deepest crumb), so long paths show where you are.
    // rAF so it lands after layout even when the bar isn't attached yet.
    scrollToEnd();
    requestAnimationFrame(scrollToEnd);
  }

  // Initial paint.
  renderNavButtons();
  renderCrumbs();

  // Keep the crumbs pinned to the end as the frame narrows (window resize):
  // the current segment must stay visible rather than scrolling off the
  // right edge. Only re-pins in crumb mode — leave a focused text field's
  // caret position alone.
  const offResize = crumbsBox.observeSize(() => {
    if (!editMode) scrollToEnd();
  });

  return {
    el: root.el as unknown,
    /** Mount this path-bar into a host element (the file picker's topbar
     *  or Filer's window content pane). */
    mountInto(host: unknown) {
      appendHostChild(host, root.el);
    },
    /** Reflect a host-driven navigation: re-render crumbs + nav disabled state. */
    setPath(next: string) {
      currentPath = next || "/";
      renderNavButtons();
      renderCrumbs();
    },
    /** Pop any pending path-edit keyboard handler, close any open completion
     *  popup, and dispose the widget tree. */
    destroy() {
      offResize();
      closeCompletions();
      if (offEdit) {
        offEdit();
        offEdit = null;
      }
      editMode = false;
      fieldWidget = null;
      disposeNavButtons();
      disposeCrumbWidgets();
      root.dispose();
    },
  };
}
