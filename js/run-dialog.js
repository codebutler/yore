// Run dialog — keyboard-driven launcher. Type an app name, VFS path, or
// URL; Enter dispatches to launchApp / openEntry / Browser. Live
// autocomplete uses sdk/gui/listbox.ts's typeahead-listbox primitive —
// an anchored, update-in-place popup that floats above the dialog (no
// backdrop, dialog anchored bottom-left); the input never loses focus
// while it's open (arrow keys move a caller-owned highlight, rows
// activate on pointerdown so a click can't blur the input first).
//
// Triggers: F2 (global, no modifier), and the Start menu's "Run…" entry.
//
// This module is in js/main.js's pre-swControlled static import graph (it's
// imported at boot so the F2 handler is armed immediately), so it must not
// statically import a .ts module — the first uncontrolled page load can't
// transpile raw TypeScript. sdk/gui/listbox.ts + sdk/gui/toolkit.ts (for the
// suggestion rows) are loaded lazily instead, on first actual open — always
// well after the service worker has taken control.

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

// Lazily loads the toolkit pieces the suggestion popup needs. Cached after
// first resolution — the module graph is warm for every open after the
// first (see the header comment for why this can't be a static import).
let enginePromise = null;
function loadPopupEngine() {
  return (enginePromise ??= Promise.all([
    import("../sdk/gui/listbox.ts"),
    import("../sdk/gui/toolkit.ts"),
  ]).then(([listboxMod, toolkitMod]) => ({
    openListbox: listboxMod.openListbox,
    Box: toolkitMod.Box,
    Span: toolkitMod.Span,
  })));
}

// Run's body renders in its window's shadow root, so the styling for its body
// content — cb-dialog.css (.cb-dialog-body / buttons) and cb-run-dialog.css
// (.cb-run-input / hint / error) — is adopted there via `styles`. (The
// autocomplete popup is a separate sdk/gui/listbox.ts floater, styled with
// fluent toolkit widget calls — see buildSuggestionRow below — not CSS.)
const runSheets = [
  importCss(import.meta.url, "../css/cb-dialog.css"),
  importCss(import.meta.url, "../css/cb-run-dialog.css"),
];

let activeWin = null;
let activeListbox = null; // ListboxHandle from sdk/gui/listbox.ts, once open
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
  if (!activeListbox) return;
  const lb = activeListbox;
  activeListbox = null;
  lb.close();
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

  // 2. Registered custom scheme (e.g. buzz:xyz) → owning app's openUrl.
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

  // The suggestion popup's toolkit pieces — awaited once, up front, so every
  // helper defined below (buildSuggestionRow, renderSuggestions) can just
  // close over `engine` without re-checking readiness per keystroke.
  const engine = await loadPopupEngine();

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

  // Build one suggestion row as toolkit widgets: a 16×16 icon slot (glyph +
  // optional corner-overlay badge — the classic "doc with creator badge"
  // look), a nowrap label, and — for a path match — a right-ellipsized hint
  // showing the full VFS path. `Box`/`Span` come from the lazily-loaded
  // toolkit (see loadPopupEngine); run-dialog.js is a classic (non-toolkit)
  // module, so touching `.el` directly (for paintGlyph, which wants a raw
  // DOM container) is fine — the no-DOM/toolkit-purity gates only cover
  // js/apps/**/*.ts.
  function buildSuggestionRow(s) {
    const row = new engine.Box().flexRow().gap(10).padX(10).padY(4).lineHeight("16px");
    const icoBox = new engine.Box()
      .flexNone()
      .w(16)
      .h(16)
      .relative()
      .inlineFlex()
      .justify("center");
    if (s.icon) {
      paintGlyph(icoBox.el, s.icon);
      // Both rules below were previously run-dialog-only CSS (the now-deleted
      // css/cb-run-dialog.css block) with no shared home elsewhere, so
      // they're inlined here instead of reaching for a rule that no longer
      // exists. Base .px-icon defaults to 1em (js/base-sheet.js) — force the
      // classic 16px so the glyph doesn't shrink to the ambient font-size.
      for (const glyphEl of icoBox.el.querySelectorAll(".px-icon")) {
        glyphEl.style.width = "16px";
        glyphEl.style.height = "16px";
      }
      // The corner-overlay badge (glyph.overlay — the classic "doc with
      // creator badge" look) overrides that to a smaller corner chip.
      const overlay = icoBox.el.querySelector(".cb-glyph-overlay");
      if (overlay) {
        overlay.style.position = "absolute";
        overlay.style.right = "-3px";
        overlay.style.bottom = "-3px";
        overlay.style.width = "9px";
        overlay.style.height = "9px";
        overlay.style.color = "rgb(var(--c-accent) / 1)";
        overlay.style.filter = [
          "drop-shadow(1px 0 0 var(--bg-window))",
          "drop-shadow(-1px 0 0 var(--bg-window))",
          "drop-shadow(0 1px 0 var(--bg-window))",
          "drop-shadow(0 -1px 0 var(--bg-window))",
        ].join(" ");
      }
    }
    row.child(icoBox);
    row.child(new engine.Span(s.label).flexNone().whiteSpace("nowrap"));
    if (s.kind === "path" && s.entry?.path) {
      row.child(
        new engine.Span(s.entry.path).grow().align("right").opacity(0.55).size(13).ellipsis(),
      );
    }
    return row;
  }

  function renderSuggestions() {
    if (state.suggestions.length === 0) {
      closePopup();
      return;
    }
    if (!activeListbox) {
      activeListbox = engine.openListbox({
        // A function, not a captured rect: Run's window can be dragged while
        // the popup is open, so the anchor is re-measured on every render —
        // matches the classic popup's per-render getBoundingClientRect().
        anchor: () => input.getBoundingClientRect(),
        placement: "top-start",
        matchWidth: true,
        className: "cb-run-popup",
        renderRow: buildSuggestionRow,
        onActivate: (s, i) => {
          state.selectedIndex = i;
          activate(state);
        },
        onHover: (s, i) => {
          if (state.selectedIndex !== i) {
            state.selectedIndex = i;
            activeListbox?.setHighlight(i);
          }
        },
      });
    }
    activeListbox.setItems(state.suggestions);
    activeListbox.setHighlight(state.selectedIndex);
  }

  function updateHighlight() {
    activeListbox?.setHighlight(state.selectedIndex);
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
    if (activeListbox?.contains(e.target)) return;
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
    if (activeListbox) {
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
