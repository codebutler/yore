// Hybrid path bar — Back/Forward/Up nav buttons + a breadcrumb frame that
// toggles to a free-text path input. Shared by the file picker and Filer.
//
//   const bar = createPathBar({
//     path: '/Home',
//     onNavigate: (p) => goTo(p),     // crumb click or committed typed path
//     goBack, goForward, goUp,        // () => void  — host owns history
//     canGoBack, canGoForward, canGoUp, // () => bool — drive the disabled state
//   });
//   topbar.appendChild(bar.el);
//   // …on navigation:
//   bar.setPath(newPath);
//   // …on teardown (pops any pending path-edit keyboard handler):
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

import { stat as vfsStat } from "./vfs/index.js";
import { pushHandler } from "./keyboard.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";
import { applyIconMaskStyle } from "./lib/pc-ui-recipes/icon.js";

// Path-bar chrome — Back/Forward/Up nav buttons + the breadcrumb/text-input
// frame. Shared by the file picker (inside a dialog shadow root) and Filer
// (inside its app window's shadow root), so the rules live in this module and
// are exposed two ways: injected globally for any light-DOM caller, and as a
// constructable sheet (pathBarSheet) consumers adopt into their own shadow
// roots. Selectors are unchanged from the former css/cb-path-bar.css.
const PATH_BAR_CSS = `
.cb-path-bar {
  display: flex;
  align-items: stretch;
  gap: 6px;
  /* Grow to fill the row it shares with the host's view toggle. */
  flex: 1 1 auto;
  min-width: 0;
  font-family: 'VT323', monospace;
}

/* Back / Forward / Up — left of the crumbs. */
.cb-path-bar-nav {
  display: flex;
  flex: 0 0 auto;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
}
.cb-path-bar-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  padding: 0;
  font: inherit;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: var(--cursor-pointer);
}
.cb-path-bar-nav-btn + .cb-path-bar-nav-btn {
  border-left: 1px solid rgb(var(--c-accent) / 0.35);
}
.cb-path-bar-nav-btn:hover:not([disabled]) { background: rgb(var(--c-accent) / 0.12); }
.cb-path-bar-nav-btn[disabled] {
  opacity: 0.4;
  cursor: var(--cursor-default);
}
.cb-path-bar-nav-btn .px-icon { font-size: 16px; }

/* Crumb frame — holds clickable crumbs or the bare text input. */
.cb-path-bar-crumbs {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  /* Fixed floor (above the crumb row's natural height) so the frame is
     the same height whether it holds crumb buttons or the shorter bare
     text input — no layout shift on toggle. */
  min-height: 32px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  /* Right padding reserves room for the absolutely-positioned edit
     toggle so crumbs / the text input never run under it. */
  padding: 4px 24px 4px 6px;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
}

/* Text-entry toggle — tucked at the right of the crumb frame. Hidden
   until you hover the frame, or while text-entry mode is active. */
.cb-path-bar-crumb-edit {
  position: absolute;
  top: 50%;
  right: 3px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  background: transparent;
  border: 0;
  color: rgb(var(--c-accent) / 0.6);
  cursor: var(--cursor-pointer);
  opacity: 0;
}
.cb-path-bar-crumbs:hover .cb-path-bar-crumb-edit,
.cb-path-bar-crumb-edit.is-active {
  opacity: 1;
}
.cb-path-bar-crumb-edit:hover { background: rgb(var(--c-accent) / 0.15); }
.cb-path-bar-crumb-edit.is-active { color: rgb(var(--c-accent) / 1); }
.cb-path-bar-crumb-edit .px-icon { font-size: 15px; }

/* Path text input — chromeless; the crumb frame is the visible box, so
   the input carries no border/padding/background of its own. The
   descendant selector beats the global input[type=text] rule in base.css
   (border + padding) that would otherwise grow the frame and shift the
   layout when toggling modes. */
.cb-path-bar-crumbs .cb-path-bar-path-input {
  flex: 1 1 auto;
  min-width: 0;
  font: inherit;
  letter-spacing: inherit;
  background: transparent;
  border: 0;
  margin: 0;
  padding: 0;
  outline: none;
  color: rgb(var(--c-fg) / 0.95);
}
/* While typing a path the frame reads as a text field. */
.cb-path-bar-crumbs:has(.cb-path-bar-path-input) {
  background: var(--bg-input);
}

.cb-path-bar-crumb {
  font: inherit;
  background: transparent;
  border: 0;
  padding: 1px 4px;
  color: rgb(var(--c-accent) / 0.95);
  cursor: var(--cursor-pointer);
}
.cb-path-bar-crumb:hover { text-decoration: underline; }
.cb-path-bar-crumb[disabled] {
  cursor: var(--cursor-default);
  color: rgb(var(--c-fg) / 0.95);
  text-decoration: none;
}
.cb-path-bar-crumb-sep {
  color: rgb(var(--c-fg) / 0.45);
  padding: 0 1px;
}
`;

injectGlobalCss(PATH_BAR_CSS);

let _shadowSheet = null;
/**
 * Constructable stylesheet for shadow-root adoption. Filer + the file picker
 * pass this into mountWindow's `styles` so the path bar paints inside their
 * isolated shadow roots.
 * @returns {CSSStyleSheet | null}
 */
export function pathBarSheet() {
  if (_shadowSheet) return _shadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(PATH_BAR_CSS);
  } catch {
    sheet.replace(PATH_BAR_CSS).catch(() => {});
  }
  _shadowSheet = sheet;
  return _shadowSheet;
}

function splitPath(path) {
  // '/' → []; '/Home' → ['Home']; '/Home/Documents' → ['Home','Documents'].
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * @param {{
 *   path?: string,
 *   onNavigate: (path: string) => void,
 *   goBack?: () => void, goForward?: () => void, goUp?: () => void,
 *   canGoBack?: () => boolean, canGoForward?: () => boolean, canGoUp?: () => boolean,
 * }} opts
 */
export function createPathBar({
  path = "/",
  onNavigate,
  goBack,
  goForward,
  goUp,
  canGoBack,
  canGoForward,
  canGoUp,
}) {
  let currentPath = path || "/";

  // Path-bar text-entry mode: the crumb frame swaps to a text input.
  let editMode = false;
  /** @type {(() => void) | null} */
  let offEdit = null;
  /** @type {HTMLInputElement | null} */
  let input = null;

  const el = document.createElement("div");
  el.className = "cb-path-bar";

  const navBtns = document.createElement("div");
  navBtns.className = "cb-path-bar-nav";
  el.appendChild(navBtns);

  const crumbs = document.createElement("div");
  crumbs.className = "cb-path-bar-crumbs";
  el.appendChild(crumbs);

  function makeNavBtn(iconClass, label, onClick, disabled) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cb-path-bar-nav-btn";
    b.dataset.tooltip = label;
    b.setAttribute("aria-label", label);
    if (disabled) b.setAttribute("disabled", "");
    const i = document.createElement("span");
    applyIconMaskStyle(i, iconClass);
    b.appendChild(i);
    if (!disabled && onClick) b.addEventListener("click", onClick);
    return b;
  }

  function renderNavButtons() {
    clear(navBtns);
    navBtns.appendChild(makeNavBtn("px-arrow-left", "Back", goBack, !canGoBack?.()));
    navBtns.appendChild(makeNavBtn("px-arrow-right", "Forward", goForward, !canGoForward?.()));
    navBtns.appendChild(makeNavBtn("px-arrow-up", "Up", goUp, !canGoUp?.()));
  }

  function enterEdit() {
    if (editMode) return;
    editMode = true;
    renderCrumbs();
    // Pushed after the host's handler → on top → first crack at keys.
    offEdit = pushHandler("path-bar-edit", (e) => {
      if (e.key === "Enter") {
        commitInput();
        return true;
      }
      if (e.key === "Escape") {
        exitEdit();
        return true;
      }
      return false;
    });
  }

  function exitEdit() {
    if (!editMode) return;
    if (offEdit) {
      offEdit();
      offEdit = null;
    }
    editMode = false;
    input = null;
    renderCrumbs();
  }

  async function commitInput() {
    if (!input) return;
    const raw = input.value.trim();
    const target = raw === "/" ? "/" : raw.replace(/\/+$/, "") || "/";
    if (target !== "/") {
      const s = await vfsStat(target).catch(() => null);
      if (!s || s.type !== "folder") {
        input.select();
        return;
      } // invalid — keep editing
    }
    if (offEdit) {
      offEdit();
      offEdit = null;
    }
    editMode = false;
    input = null;
    if (target === currentPath) renderCrumbs();
    else onNavigate(target);
  }

  function makeEditToggle() {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cb-path-bar-crumb-edit";
    if (editMode) b.classList.add("is-active");
    const label = editMode ? "Browse path" : "Type a path";
    b.dataset.tooltip = label;
    b.setAttribute("aria-label", label);
    const i = document.createElement("span");
    applyIconMaskStyle(i, "text-box");
    b.appendChild(i);
    // Keep the input focused when clicking the toggle (so its blur — which
    // would exit edit mode — doesn't race our click).
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => (editMode ? exitEdit() : enterEdit()));
    return b;
  }

  function renderCrumbs() {
    clear(crumbs);

    if (editMode) {
      const field = document.createElement("input");
      field.type = "text";
      field.className = "cb-path-bar-path-input";
      field.value = currentPath;
      field.spellcheck = false;
      field.autocapitalize = "off";
      field.autocomplete = "off";
      field.addEventListener("blur", () => exitEdit());
      input = field;
      crumbs.appendChild(field);
      crumbs.appendChild(makeEditToggle());
      requestAnimationFrame(() => {
        field.focus();
        const end = field.value.length;
        field.setSelectionRange(end, end); // cursor at end, no select-all
      });
      return;
    }

    const segments = splitPath(currentPath);

    // Root segment ("/") is always present.
    const root = document.createElement("button");
    root.type = "button";
    root.className = "cb-path-bar-crumb";
    root.textContent = "/";
    root.dataset.path = "/";
    if (segments.length === 0) {
      root.disabled = true;
      root.dataset.current = "true";
    } else {
      root.addEventListener("click", () => onNavigate("/"));
    }
    crumbs.appendChild(root);

    let acc = "";
    segments.forEach((seg, i) => {
      // No separator before the first segment — the root "/" button
      // already supplies that slash.
      if (i > 0) {
        const sep = document.createElement("span");
        sep.className = "cb-path-bar-crumb-sep";
        sep.textContent = "/";
        crumbs.appendChild(sep);
      }

      acc = acc === "" ? "/" + seg : acc + "/" + seg;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-path-bar-crumb";
      btn.textContent = seg;
      btn.dataset.path = acc;
      if (i === segments.length - 1) {
        btn.disabled = true;
        btn.dataset.current = "true";
      } else {
        const target = acc;
        btn.addEventListener("click", () => onNavigate(target));
      }
      crumbs.appendChild(btn);
    });

    crumbs.appendChild(makeEditToggle());
  }

  // Initial paint.
  renderNavButtons();
  renderCrumbs();

  return {
    el,
    /** Reflect a host-driven navigation: re-render crumbs + nav disabled state. */
    setPath(next) {
      currentPath = next || "/";
      renderNavButtons();
      renderCrumbs();
    },
    /** Pop any pending path-edit keyboard handler. */
    destroy() {
      if (offEdit) {
        offEdit();
        offEdit = null;
      }
      editMode = false;
      input = null;
    },
  };
}
