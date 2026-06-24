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
  // The current crumb scroller (recreated on every render). Kept so the
  // resize observer can re-pin it to the end when the frame narrows.
  /** @type {HTMLDivElement | null} */
  let scrollEl = null;

  function scrollToEnd() {
    if (scrollEl) scrollEl.scrollLeft = scrollEl.scrollWidth;
  }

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
    i.className = "px-icon " + iconClass;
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
    i.className = "px-icon px-text-box";
    b.appendChild(i);
    // Keep the input focused when clicking the toggle (so its blur — which
    // would exit edit mode — doesn't race our click).
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => (editMode ? exitEdit() : enterEdit()));
    return b;
  }

  function renderCrumbs() {
    clear(crumbs);

    // Inner scroller holds the crumbs / text input; the crumb frame itself
    // stays put so the absolutely-positioned edit toggle never scrolls away.
    const scroll = document.createElement("div");
    scroll.className = "cb-path-bar-crumb-scroll";
    crumbs.appendChild(scroll);
    scrollEl = scroll;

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
      scroll.appendChild(field);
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
    scroll.appendChild(root);

    let acc = "";
    segments.forEach((seg, i) => {
      // No separator before the first segment — the root "/" button
      // already supplies that slash.
      if (i > 0) {
        const sep = document.createElement("span");
        sep.className = "cb-path-bar-crumb-sep";
        sep.textContent = "/";
        scroll.appendChild(sep);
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
      scroll.appendChild(btn);
    });

    crumbs.appendChild(makeEditToggle());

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
  const resizeObs = new ResizeObserver(() => {
    if (!editMode) scrollToEnd();
  });
  resizeObs.observe(crumbs);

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
      resizeObs.disconnect();
      if (offEdit) {
        offEdit();
        offEdit = null;
      }
      editMode = false;
      input = null;
    },
  };
}
