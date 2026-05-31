// Run dialog — keyboard-driven launcher. Type an app name, VFS path, or
// URL; Enter dispatches to launchApp / openEntry / Browser. Live
// autocomplete uses a cb-context-menu-styled popup that floats above
// the dialog (no backdrop, dialog anchored bottom-left).
//
// Triggers: F2 (global, no modifier), and the Start menu's "Run…" entry.

import { pushHandler, isTextInput } from "./keyboard.js";
import { mountWindow } from "./app-mount.js";
import { APPS, openApp, loadAppModule } from "./app-registry.js";
import { stat as vfsStat, list as vfsList } from "./vfs/index.js";
import { openEntry } from "./file-opener.js";
import { paintGlyph, glyphForEntry } from "./icon-glyph.js";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "./url-schemes.js";
import { pickPath } from "./file-picker.js";
import { importCss } from "./css-import.js";

const MAX_SUGGESTIONS = 8;

import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";
import { dialogSheet } from "./dialog.js";

// Run-dialog chrome — non-modal floating cb-window. The .cb-run-dialog
// host (light DOM, cb-collapse hide rule), .cb-run-body / -input / -hint /
// -error (shadow-root body) and the autocomplete popup .cb-run-popup +
// .cb-run-suggestion-* (mounted in document.body) all live in one sheet.
// Inject globally for the chrome + popup; adopt the constructable copy into
// the window's shadow for the body. Selectors unchanged from the former
// css/cb-run-dialog.css.
const RUN_DIALOG_CSS = `
/* No roll-up button — cb-window always stamps <cb-collapse>; suppress it so
   Run shows only the close button (minimize/maximize suppressed at mount). */
cb-window.cb-run-dialog cb-collapse { display: none; }

.cb-run-body {
  padding: 10px 12px 12px;
  font-size: 15px;
}

.cb-run-hint {
  opacity: 0.7;
  font-size: 13px;
  margin-bottom: 6px;
}

.cb-run-input {
  width: 100%;
  box-sizing: border-box;
  font-family: 'VT323', monospace;
  font-size: 18px;
  letter-spacing: 0.03em;
  background: var(--bg-input, var(--bg-window));
  color: rgb(var(--c-fg) / 0.95);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  padding: 4px 8px;
  outline: none;
}
.cb-run-input:focus {
  border-color: rgb(var(--c-accent) / 0.95);
  box-shadow: 0 0 0 1px rgb(var(--c-accent) / 0.35);
}

.cb-run-error {
  margin-top: 6px;
  font-size: 13px;
  color: rgb(var(--c-error, 200 60 60) / 1);
  display: none;
}
.cb-run-error.visible { display: block; }

/* Browse… is the secondary action — push it to the far left so Cancel
   and the primary Run button stay grouped on the right. */
.cb-run-browse { margin-right: auto; }

/* Suggestions popup — inherits .cb-context-menu look (border, bg,
   shadow, open/close transitions). Anchored above the input by the
   positioning logic in run-dialog.js; transform-origin set here so the
   scale-in animation reads as "growing toward the input". z-index sits
   above the dialog so suggestions render on top instead of being clipped
   by the dialog's chrome. */
.cb-run-popup {
  z-index: 100001;
  transform-origin: bottom left;
  max-height: 60vh;
  overflow-y: auto;
}

.cb-run-suggestion {
  display: flex;
  align-items: center;
  gap: 10px;
  /* Override the default cb-context-menu-item padding so rows are a bit
     denser — the popup is meant to feel like a typeahead list, not a
     full context menu. */
  padding: 4px 10px;
  line-height: 16px;
}

.cb-run-suggestion-icon {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.cb-run-suggestion-icon .px-icon { width: 16px; height: 16px; }
.cb-run-suggestion-icon .cb-glyph-overlay.px-icon {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 9px;
  height: 9px;
  color: rgb(var(--c-accent) / 1);
  filter:
    drop-shadow( 1px  0 0 var(--bg-window))
    drop-shadow(-1px  0 0 var(--bg-window))
    drop-shadow( 0  1px 0 var(--bg-window))
    drop-shadow( 0 -1px 0 var(--bg-window));
}

.cb-run-suggestion-label {
  flex: 0 0 auto;
  white-space: nowrap;
}
.cb-run-suggestion-hint {
  flex: 1 1 auto;
  text-align: right;
  opacity: 0.55;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

injectGlobalCss(RUN_DIALOG_CSS);

let _runShadowSheet = null;
function runShadowSheet() {
  if (_runShadowSheet) return _runShadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(RUN_DIALOG_CSS);
  } catch {
    sheet.replace(RUN_DIALOG_CSS).catch(() => {});
  }
  _runShadowSheet = sheet;
  return _runShadowSheet;
}

// Run's body renders in its window's shadow root, so the styling for its body
// content — cb-dialog.css (.cb-dialog-body / buttons) and the run chrome above
// — is adopted there via `styles`. (The autocomplete popup is appended to
// document.body, so it's styled by the global injection.)
const runShadow = runShadowSheet();
const runSheets = [
  ...(dialogSheet() ? [dialogSheet()] : []),
  ...(runShadow ? [runShadow] : []),
];

let activeWin = null;
let activePopup = null;
let activeInput = null;
let activeKeyUnregister = null;
let activeOutsideListener = null;

function close() {
  if (activeKeyUnregister) {
    activeKeyUnregister();
    activeKeyUnregister = null;
  }
  if (activeOutsideListener) {
    document.removeEventListener("pointerdown", activeOutsideListener, true);
    activeOutsideListener = null;
  }
  closePopup();
  if (activeWin) {
    const w = activeWin;
    activeWin = null;
    activeInput = null;
    w.classList.remove("visible"); // cb-window fade-out
    setTimeout(() => w.remove(), 140);
  }
}

function closePopup() {
  if (!activePopup) return;
  const el = activePopup;
  activePopup = null;
  el.classList.remove("open");
  el.classList.add("closing");
  setTimeout(() => el.remove(), 120);
}

// Build the candidate list of windowed apps once per open — registry is
// static at runtime. kind:'app' matches what launchApp toggles cleanly
// (excludes wallpapers/savers/games-as-takeovers).
function appCandidates() {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== "app") continue;
    out.push({ id, label: entry.label || id, icon: entry.icon || null });
  }
  return out;
}

function matchApps(q) {
  const needle = q.toLowerCase();
  if (!needle) return [];
  const all = appCandidates();
  const prefix = [];
  const substr = [];
  for (const a of all) {
    const id = a.id.toLowerCase();
    const label = a.label.toLowerCase();
    if (id.startsWith(needle) || label.startsWith(needle)) prefix.push(a);
    else if (id.includes(needle) || label.includes(needle)) substr.push(a);
  }
  prefix.sort((a, b) => a.label.localeCompare(b.label));
  substr.sort((a, b) => a.label.localeCompare(b.label));
  return [...prefix, ...substr].slice(0, MAX_SUGGESTIONS);
}

async function matchPath(q) {
  // Treat the user's input as "directory part + basename prefix" so
  // typing "/Apps/T" lists everything under /Apps that starts with T,
  // and "/Apps/" lists the folder contents.
  const slash = q.lastIndexOf("/");
  if (slash < 0) return [];
  const dir = slash === 0 ? "/" : q.slice(0, slash);
  const prefix = q.slice(slash + 1).toLowerCase();
  let entries;
  try {
    entries = await vfsList(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    const name = (e.name || "").toLowerCase();
    const label = (e.label || "").toLowerCase();
    if (prefix && !name.startsWith(prefix) && !label.startsWith(prefix)) continue;
    out.push({
      kind: "path",
      entry: e,
      label: e.label || e.name,
      icon: glyphForEntry(e),
    });
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

// Best-effort dispatch. Returns true on a successful launch; false when
// nothing matched (caller surfaces an inline error).
async function dispatch(raw) {
  const value = raw.trim();
  if (!value) return false;

  // 1. http(s) URL → Surf app, always navigate (don't toggle).
  if (/^https?:\/\//i.test(value)) {
    const mod = await loadAppModule("surf");
    await mod.show({ url: value });
    return true;
  }

  // 2. Registered custom scheme (e.g. buddies:xyz) → owning app's openUrl.
  const parsed = parseSchemeUrl(value);
  if (parsed && hasScheme(parsed.scheme)) {
    return dispatchUrl(value);
  }

  // 3. VFS path.
  if (value.startsWith("/")) {
    let entry;
    try {
      entry = await vfsStat(value);
    } catch {
      entry = null;
    }
    if (!entry) return false;
    await openEntry(entry);
    return true;
  }

  // 4. App id or label, exact case-insensitive match.
  const needle = value.toLowerCase();
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== "app") continue;
    if (id.toLowerCase() === needle || (entry.label || "").toLowerCase() === needle) {
      await openApp(id);
      return true;
    }
  }

  // 5. Fallback: treat as a bare URL token. Mirrors Surf's own URL bar.
  const mod = await loadAppModule("surf");
  await mod.show({ url: "https://" + value });
  return true;
}

// Selection-aware activation: if there's a highlighted suggestion, use
// it; otherwise dispatch the raw input string.
async function activate(state) {
  const selected = state.suggestions[state.selectedIndex];
  if (selected) {
    close();
    if (selected.kind === "path") {
      await openEntry(selected.entry);
    } else {
      await openApp(selected.id);
    }
    return;
  }
  const value = state.input.value.trim();
  if (!value) return;
  const ok = await dispatch(value);
  if (ok) close();
  else state.showError(`Can’t find “${value}”.`);
}

export async function openRunDialog(initialValue = "") {
  if (activeWin) {
    activeInput?.focus();
    activeInput?.select();
    return;
  }

  // Body content only — the titlebar/close/frame come from cb-window once
  // this is mounted below. Run is a non-modal floating window (no backdrop).
  const body = document.createElement("div");
  body.className = "cb-dialog-body cb-run-body";

  const hint = document.createElement("div");
  hint.className = "cb-run-hint";
  hint.textContent = "Type an app name, VFS path, or URL.";
  body.appendChild(hint);

  const input = document.createElement("input");
  input.className = "cb-run-input";
  input.type = "text";
  input.spellcheck = false;
  input.autocomplete = "off";
  if (initialValue) input.value = initialValue;
  body.appendChild(input);
  activeInput = input;

  const error = document.createElement("div");
  error.className = "cb-run-error";
  body.appendChild(error);

  const btns = document.createElement("div");
  btns.className = "cb-actions cb-dialog-buttons";
  // Browse… sits far-left (margin-right:auto in CSS) — opens the file picker
  // as a SHEET attached to this Run window (it slides out of Run, dimming it),
  // and fills the input with the chosen path. Run stays open underneath.
  const browse = document.createElement("button");
  browse.className = "cb-dialog-btn cb-run-browse";
  browse.textContent = "Browse…";
  browse.addEventListener("mousedown", async (e) => {
    e.preventDefault();
    const picked = await pickPath({
      title: "Browse",
      mode: "any",
      startPath: "/Home",
      parent: activeWin,
    });
    if (picked) {
      input.value = picked;
      updateSuggestions();
    }
    input.focus();
  });
  btns.appendChild(browse);
  const cancel = document.createElement("button");
  cancel.className = "cb-dialog-btn";
  cancel.textContent = "Cancel";
  cancel.addEventListener("mousedown", (e) => {
    e.preventDefault();
    close();
  });
  btns.appendChild(cancel);
  const ok = document.createElement("button");
  ok.className = "cb-dialog-btn primary";
  ok.textContent = "Run";
  ok.addEventListener("mousedown", (e) => {
    e.preventDefault();
    activate(state);
  });
  btns.appendChild(ok);

  // Mutable state passed to helpers so they can update selection / read
  // input without closure-juggling.
  const state = {
    input,
    suggestions: /** @type {Array<any>} */ ([]),
    selectedIndex: -1,
    showError(msg) {
      error.textContent = msg || "";
      error.classList.toggle("visible", !!msg);
    },
  };

  function renderSuggestions() {
    if (state.suggestions.length === 0) {
      closePopup();
      return;
    }

    // Reuse the popup element across renders so typing doesn't strobe
    // open/close animations. The popup styling is borrowed from
    // cb-context-menu so it visually matches the rest of the chrome.
    let popup = activePopup;
    let isNew = false;
    if (!popup) {
      popup = document.createElement("div");
      popup.className = "cb-context-menu cb-run-popup";
      activePopup = popup;
      isNew = true;
    }
    popup.replaceChildren();

    state.suggestions.forEach((s, i) => {
      const row = document.createElement("div");
      row.className = "cb-context-menu-item cb-run-suggestion";
      if (i === state.selectedIndex) row.classList.add("is-highlighted");
      const icoBox = document.createElement("span");
      icoBox.className = "cb-run-suggestion-icon";
      if (s.icon) paintGlyph(icoBox, s.icon);
      row.appendChild(icoBox);
      const lab = document.createElement("span");
      lab.className = "cb-run-suggestion-label";
      lab.textContent = s.label;
      row.appendChild(lab);
      if (s.kind === "path" && s.entry?.path) {
        const path = document.createElement("span");
        path.className = "cb-run-suggestion-hint";
        path.textContent = s.entry.path;
        row.appendChild(path);
      }
      row.addEventListener("mousemove", () => {
        if (state.selectedIndex !== i) {
          state.selectedIndex = i;
          updateHighlight();
        }
      });
      // mousedown so we beat the input's blur + the outside-click
      // listener; preventDefault keeps focus on the input.
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        state.selectedIndex = i;
        activate(state);
      });
      popup.appendChild(row);
    });

    if (isNew) {
      document.body.appendChild(popup);
      requestAnimationFrame(() => popup.classList.add("open"));
    }
    positionPopup(popup);
  }

  function updateHighlight() {
    if (!activePopup) return;
    const rows = activePopup.querySelectorAll(".cb-run-suggestion");
    rows.forEach((r, i) => r.classList.toggle("is-highlighted", i === state.selectedIndex));
    const sel = /** @type {HTMLElement | undefined} */ (rows[state.selectedIndex]);
    sel?.scrollIntoView({ block: "nearest" });
  }

  // Position the popup directly above the text input — left edge aligned
  // with the input, bottom edge flush against the input's top. Width
  // tracks the input so suggestion icons line up with the caret column.
  function positionPopup(popup) {
    const inRect = input.getBoundingClientRect();
    popup.style.minWidth = inRect.width + "px";
    popup.style.left = inRect.left + "px";
    // offsetHeight is the LAYOUT height — unaffected by the open/closing
    // scale transform. getBoundingClientRect() returns the transformed
    // rect, which under scale(0.94) would short the popup by ~6% and
    // park the bottom edge underneath the input.
    popup.style.top = "0px";
    const popH = popup.offsetHeight;
    // Just enough to clear the popup's 2px shadow + input's 1px focus ring.
    const GAP = 4;
    const above = inRect.top - popH - GAP;
    if (above >= 8) {
      popup.style.top = above + "px";
    } else {
      popup.style.top = inRect.bottom + GAP + "px";
    }
  }

  let updateToken = 0;
  async function updateSuggestions() {
    const my = ++updateToken;
    state.showError("");
    const raw = input.value;
    const q = raw.trim();
    let next = [];
    const schemeMatch = parseSchemeUrl(q);
    if (q.startsWith("/")) {
      next = await matchPath(q);
    } else if (schemeMatch && hasScheme(schemeMatch.scheme)) {
      // Suppress app suggestions — Enter would otherwise launch the app
      // by name and drop the URL payload.
      next = [];
    } else if (!/^https?:\/\//i.test(q)) {
      next = matchApps(q);
    }
    // Late results from a previous keystroke are discarded so the user
    // never sees stale suggestions flicker in.
    if (my !== updateToken) return;
    state.suggestions = next;
    state.selectedIndex = next.length > 0 ? 0 : -1;
    renderSuggestions();
  }

  input.addEventListener("input", updateSuggestions);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      activate(state);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (state.suggestions.length === 0) return;
      state.selectedIndex = (state.selectedIndex + 1) % state.suggestions.length;
      updateHighlight();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (state.suggestions.length === 0) return;
      state.selectedIndex =
        (state.selectedIndex - 1 + state.suggestions.length) % state.suggestions.length;
      updateHighlight();
      return;
    }
    if (e.key === "Tab") {
      const sel = state.suggestions[state.selectedIndex];
      if (!sel) return;
      e.preventDefault();
      input.value = sel.kind === "path" ? sel.entry.path : sel.label;
      updateSuggestions();
      return;
    }
  });

  // Run is a non-modal floating cb-window (no backdrop): the chrome, drag,
  // and z-order come from the window machinery. rememberGeom:false + the
  // explicit bottom-left placement below mean every open resets to the
  // default corner (dragging it elsewhere never persists).
  const win = await mountWindow({
    app: "run",
    title: "Run",
    classNames: "cb-run-dialog",
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    noTaskButton: true,
    rememberGeom: false,
    width: 360,
    styles: runSheets,
    body: [body, btns],
    onClose: () => close(),
  });
  activeWin = win;
  // Anchor bottom-left, just above the taskbar. #content is fixed inset:0,
  // so absolute coords == viewport coords.
  win.style.left = "16px";
  win.style.top = Math.max(8, window.innerHeight - win.offsetHeight - 56) + "px";
  // Run is a normal window for focus purposes: bring it to the front + make it
  // active on open (and it activates on click like any window). Browse opens
  // the picker with an explicit `parent`, so Run no longer needs to stay out of
  // the activation stack.
  win.activate?.();

  // A click outside Run dismisses the autocomplete popup but does NOT close
  // Run itself — Run stays open until Esc / Cancel / Run / a pick. pointerdown
  // capture so we beat any in-app handlers.
  activeOutsideListener = (e) => {
    if (win.contains(e.target)) return;
    if (activePopup?.contains(e.target)) return;
    // A dialog/sheet is open on top of Run (e.g. the Browse picker): let it
    // own input — don't even close the popup from its dim.
    if (document.querySelector(".cb-dialog, .cb-modal-host, .cb-dialog-sheet-dim")) return;
    closePopup();
  };
  document.addEventListener("pointerdown", activeOutsideListener, true);

  // Escape is staged: an open autocomplete popup swallows the first press
  // (just dismiss the suggestions), and only a second press — with no popup —
  // closes Run itself. Matches the usual "Esc backs out one level" feel.
  activeKeyUnregister = pushHandler("cb-run-dialog", (e) => {
    if (e.key !== "Escape") return false;
    if (activePopup) {
      closePopup();
      return true;
    }
    close();
    return true;
  });

  requestAnimationFrame(() => {
    input.focus();
    if (initialValue) input.select();
  });
}

export function initRunDialog() {
  pushHandler("run-dialog-launcher", (e) => {
    if (e.key !== "F2") return false;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    if (isTextInput(e)) return false;
    openRunDialog();
    return true;
  });
}
