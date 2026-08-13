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

import { pushHandler, isTextInput } from "./keyboard.ts";
import type { ListboxHandle } from "../sdk/gui/listbox.ts";
import type { GlyphSpec, glyphForEntry as glyphForEntryFn } from "./icon-glyph.ts";
import type { VfsEntry } from "./vfs/entries.ts";
import { mountWindow } from "./app-mount.ts";
import { APPS, openApp, loadAppModule } from "./app-registry.ts";
import { stat as vfsStat, list as vfsList } from "./vfs/index.ts";
import { openEntry } from "./file-opener.ts";
import { paintGlyph, glyphForEntry } from "./icon-glyph.ts";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "./url-schemes.ts";
import { pickPath } from "./file-picker.ts";
import { importCss } from "./css-import.ts";

const MAX_SUGGESTIONS = 8;

// One autocomplete row: a VFS path match or a windowed-app match.
type Suggestion =
  | { kind: "path"; entry: VfsEntry; label?: string; icon: GlyphSpec | null }
  | { kind?: undefined; id: string; label: string; icon: string | null };

// The toolkit Input widget — RunState/activeInput hold this widget handle
// (not a raw <input>) once the popup engine loads. Type-only reference to the
// (dynamically loaded) toolkit module — erased at transpile time, same
// pattern as `ToolkitMod` below, so this stays legal in the pre-swControlled
// static import graph.
type InputWidget = InstanceType<(typeof import("../sdk/gui/toolkit.ts"))["Input"]>;

interface RunState {
  input: InputWidget;
  suggestions: Suggestion[];
  selectedIndex: number;
  showError: (msg: string) => void;
}

// Lazily loads the toolkit pieces the dialog body AND the suggestion popup
// need. Cached after first resolution — the module graph is warm for every
// open after the first (see the header comment for why this can't be a
// static import).
type ToolkitMod = typeof import("../sdk/gui/toolkit.ts");
type PopupEngine = {
  openListbox: (typeof import("../sdk/gui/listbox.ts"))["openListbox"];
  Box: ToolkitMod["Box"];
  Span: ToolkitMod["Span"];
  Input: ToolkitMod["Input"];
  Button: ToolkitMod["Button"];
  accent: ToolkitMod["accent"];
  fg: ToolkitMod["fg"];
};
let enginePromise: Promise<PopupEngine> | null = null;
function loadPopupEngine() {
  return (enginePromise ??= Promise.all([
    import("../sdk/gui/listbox.ts"),
    import("../sdk/gui/toolkit.ts"),
  ]).then(([listboxMod, toolkitMod]) => ({
    openListbox: listboxMod.openListbox,
    Box: toolkitMod.Box,
    Span: toolkitMod.Span,
    Input: toolkitMod.Input,
    Button: toolkitMod.Button,
    accent: toolkitMod.accent,
    fg: toolkitMod.fg,
  })));
}

// Run's body is built as sdk/gui toolkit widgets (see buildBody below) — every
// visual property is a fluent call, so this module never depended on the
// deleted css/yore-dialog.css's `.yore-dialog-body`/`.yore-dialog-buttons`/
// `.yore-dialog-btn` rules, nor css/yore-run-dialog.css's body-content rules, to
// render correctly (same discipline as js/dialog.js's PR1 conversion). Only
// the window-frame rule (suppressing yore-run-dialog's roll-up button) is left
// in CSS — chrome selectors can't be expressed as a widget call; the force-
// active rules that keep Run's OWN buttons clickable while unfocused live in
// sdk/gui/window-surface.ts's FRAME_CSS (`.yore-window.yore-run-dialog`, epic
// #420 dialogs PR4 — relocated from css/yore-dialog.css, which co-tenanted
// both dialogs and Run). (The autocomplete popup is a separate
// sdk/gui/listbox.ts floater, styled with fluent toolkit widget calls — see
// buildSuggestionRow below — not CSS either.)
const runSheets = [importCss(import.meta.url, "../css/yore-run-dialog.css")];

// The mounted Run window — a .yore-window div plus the window-manager's
// expando methods this module touches.
type RunWin = HTMLElement & { activate?: () => void };

let activeWin: RunWin | null = null;
let activeListbox: ListboxHandle<Suggestion> | null = null; // once open
let activeInput: InputWidget | null = null;
let activeKeyUnregister: (() => void) | null = null;
let activeOutsideListener: ((e: PointerEvent) => void) | null = null;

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
    w.classList.remove("visible"); // yore-window fade-out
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
  const out: { id: string; label: string; icon: string | null }[] = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== "app") continue;
    out.push({ id, label: entry.label || id, icon: entry.icon || null });
  }
  return out;
}

function matchApps(q: string) {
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

async function matchPath(q: string) {
  // Treat the user's input as "directory part + basename prefix" so
  // typing "/Apps/T" lists everything under /Apps that starts with T,
  // and "/Apps/" lists the folder contents.
  const slash = q.lastIndexOf("/");
  if (slash < 0) return [];
  const dir = slash === 0 ? "/" : q.slice(0, slash);
  const prefix = q.slice(slash + 1).toLowerCase();
  let entries: VfsEntry[];
  try {
    entries = await vfsList(dir);
  } catch {
    return [];
  }
  const out: Suggestion[] = [];
  for (const e of entries) {
    // VfsEntry carries `label` through its index signature — narrow it.
    const rawLabel = typeof e.label === "string" ? e.label : "";
    const name = (e.name || "").toLowerCase();
    const label = rawLabel.toLowerCase();
    if (prefix && !name.startsWith(prefix) && !label.startsWith(prefix)) continue;
    out.push({
      kind: "path",
      entry: e,
      label: rawLabel || e.name,
      icon: glyphForEntry(e as Parameters<typeof glyphForEntryFn>[0]),
    });
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

// Best-effort dispatch. Returns true on a successful launch; false when
// nothing matched (caller surfaces an inline error).
async function dispatch(raw: string) {
  const value = raw.trim();
  if (!value) return false;

  // 1. http(s) URL → Surf app, always navigate (don't toggle).
  if (/^https?:\/\//i.test(value)) {
    const mod = await loadAppModule("surf");
    await mod.show?.({ url: value });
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
  await mod.show?.({ url: "https://" + value });
  return true;
}

// Selection-aware activation: if there's a highlighted suggestion, use
// it; otherwise dispatch the raw input string.
async function activate(state: RunState) {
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
  const value = state.input.getValue().trim();
  if (!value) return;
  const ok = await dispatch(value);
  if (ok) close();
  else state.showError(`Can’t find “${value}”.`);
}

export async function openRunDialog(initialValue = "") {
  if (activeWin) {
    activeInput?.focus();
    activeInput?.selectAll();
    return;
  }

  // The dialog body's + suggestion popup's toolkit pieces — awaited once, up
  // front, so every helper defined below (buildSuggestionRow,
  // renderSuggestions) can just close over `engine` without re-checking
  // readiness per keystroke.
  const engine = await loadPopupEngine();
  const { Box, Input, Button, accent } = engine;

  // Body content only — the titlebar/close/frame come from yore-window once
  // this is mounted below. Run is a non-modal floating window (no backdrop).
  // Reproduces `.yore-run-body` exactly (10/12/12 padding, 15px — this is the
  // body's OWN class; it happened to also carry `.yore-dialog-body` in the
  // classic markup, but `.yore-run-body`'s later-in-cascade same-specificity
  // rule won every overlapping property, so only its own declarations ever
  // painted — "port what painted").
  const bodyBox = new Box().padT(10).padX(12).padB(12).size(15);
  // `.el` boundary: mountWindow's `body:` option (js/app-mount.ts) takes raw
  // DOM Nodes, not toolkit widgets — this module mounts directly via
  // mountWindow rather than the toolkitApp lifecycle, so the widget tree's
  // root elements cross into that DOM-level API here.
  const body = bodyBox.el;

  bodyBox.child(new Box().opacity(0.7).size(13).mB(6).text("Type an app name, VFS path, or URL."));

  // Bare Input, no toolkit chrome — the adopted base sheet's
  // `input[type="text"]` rule (font/size/letter-spacing/color/bg/border/
  // padding/box-sizing) out-specifies `.yore-run-input`'s own resting
  // declarations at every overlapping property (0-1-1 beats 0-1-0), so the
  // base face is what actually painted at rest; only `.yore-run-input:focus`'s
  // border-color + box-shadow (a :focus-qualified class selector beats the
  // base's plain `input:focus`) ever won. "Port what painted", not "fix".
  const input = new Input({ bare: true }).w("100%").focusStyle((s) => {
    // `shadow` isn't in the toolkit's StyleRefinement key list (yet), but
    // the refinement object IS the widget, so the call captures fine at
    // runtime — restate that structurally rather than widening the toolkit.
    (s.border(accent(0.95)) as unknown as { shadow: (v: string) => void }).shadow(
      `0 0 0 1px ${accent(0.35)}`,
    );
  });
  input.attr("spellcheck", "false");
  input.attr("autocomplete", "off");
  if (initialValue) input.value(initialValue);
  bodyBox.child(input);
  activeInput = input;

  // Reproduces `.yore-run-error` (6px top margin, 13px, a hardcoded
  // `rgb(200 60 60)` — the classic rule referenced an undefined
  // `--c-error` custom property with that literal as its fallback, so the
  // fallback is what actually painted in every theme; not a token this
  // module invents, "port what painted"). Hidden unless there's a message.
  const errorWidget = new Box().mT(6).size(13).color("rgb(200 60 60 / 1)");
  errorWidget.setHidden(true);
  bodyBox.child(errorWidget);

  const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
  // `.el` boundary: same mountWindow `body:` reason as `body` above.
  const btns = btnsBox.el;
  // Browse… sits far-left (margin-right:auto) — opens the file picker as a
  // SHEET attached to this Run window (it slides out of Run, dimming it),
  // and fills the input with the chosen path. Run stays open underneath.
  const browseWidget = new Button("Browse…").dialog();
  browseWidget.style("margin-right", "auto");
  browseWidget.on("mousedown", async (e) => {
    e.preventDefault();
    const picked = await pickPath({
      title: "Browse",
      mode: "any",
      startPath: "/Home",
      parent: activeWin,
    });
    if (picked) {
      input.value(picked);
      updateSuggestions();
    }
    input.focus();
  });
  btnsBox.child(browseWidget);
  const cancelWidget = new Button("Cancel").dialog();
  cancelWidget.on("mousedown", (e) => {
    e.preventDefault();
    close();
  });
  btnsBox.child(cancelWidget);
  const okWidget = new Button("Run").dialog({ primary: true });
  okWidget.on("mousedown", (e) => {
    e.preventDefault();
    activate(state);
  });
  btnsBox.child(okWidget);

  // Mutable state passed to helpers so they can update selection / read
  // input without closure-juggling.
  const state: RunState = {
    input,
    suggestions: [],
    selectedIndex: -1,
    showError(msg: string) {
      errorWidget.text(msg || "");
      errorWidget.setHidden(!msg);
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
  function buildSuggestionRow(s: Suggestion) {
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
      // css/yore-run-dialog.css block) with no shared home elsewhere, so
      // they're inlined here instead of reaching for a rule that no longer
      // exists. Base .px-icon defaults to 1em (js/base-sheet.js) — force the
      // classic 16px so the glyph doesn't shrink to the ambient font-size.
      for (const glyphEl of icoBox.el.querySelectorAll<HTMLElement>(".px-icon")) {
        glyphEl.style.width = "16px";
        glyphEl.style.height = "16px";
      }
      // The corner-overlay badge (glyph.overlay — the classic "doc with
      // creator badge" look) overrides that to a smaller corner chip.
      const overlay = icoBox.el.querySelector<HTMLElement>(".yore-glyph-overlay");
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
        anchor: () => input.rect(),
        placement: "top-start",
        matchWidth: true,
        className: "yore-run-popup",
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
    const raw = input.getValue();
    const q = raw.trim();
    let next: Suggestion[] = [];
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

  input.onInput(() => updateSuggestions());
  input.onKey((key, preventDefault) => {
    if (key === "Enter") {
      preventDefault();
      activate(state);
      return;
    }
    if (key === "ArrowDown") {
      preventDefault();
      if (state.suggestions.length === 0) return;
      state.selectedIndex = (state.selectedIndex + 1) % state.suggestions.length;
      updateHighlight();
      return;
    }
    if (key === "ArrowUp") {
      preventDefault();
      if (state.suggestions.length === 0) return;
      state.selectedIndex =
        (state.selectedIndex - 1 + state.suggestions.length) % state.suggestions.length;
      updateHighlight();
      return;
    }
    if (key === "Tab") {
      const sel = state.suggestions[state.selectedIndex];
      if (!sel) return;
      preventDefault();
      input.value((sel.kind === "path" ? sel.entry.path : sel.label) ?? "");
      updateSuggestions();
      return;
    }
  });

  // Run is a non-modal floating yore-window (no backdrop): the chrome, drag,
  // and z-order come from the window machinery. rememberGeom:false + the
  // explicit bottom-left placement below mean every open resets to the
  // default corner (dragging it elsewhere never persists).
  const win = await mountWindow({
    app: "run",
    title: "Run",
    classNames: "yore-run-dialog",
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    noTaskButton: true,
    rememberGeom: false,
    width: 360,
    // This body is built entirely from sdk/gui toolkit widgets (Button etc.),
    // so it needs the SAME base-sheet layering a toolkit window gets from
    // js/gui-app.ts's toolkitApp — without it, base-sheet.js's plain
    // (unlayered) `button`/`button:hover`/`button:active` rules always
    // outrank a toolkit widget's compiled pseudo-state class (issue #107;
    // see js/dialog.js's identical `layeredBase: true` comment for the full
    // rationale — this module predates the toolkit window lifecycle too and
    // mounts directly via mountWindow, so opting in here is the same fix).
    layeredBase: true,
    styles: runSheets,
    body: [body, btns],
    onClose: () => close(),
  });
  activeWin = win;
  // Anchor bottom-left, just above the taskbar. Under permanent html-canvas
  // hosts, left/top live on the `yore-win-host` — poking `win.style` is a no-op
  // (and mountWindow may already have cascaded a top-left seed). Dynamic
  // import: this file is in the pre-SW boot graph and can't statically pull
  // a `.ts` module.
  {
    const { windowHandle } = await import("../sdk/platform/window.ts");
    const frame = windowHandle(win);
    const h = frame.frameNode().offsetHeight() || win.offsetHeight || 121;
    frame.setFrame({
      left: 16,
      top: Math.max(8, window.innerHeight - h - 56),
    });
  }
  // Run is a normal window for focus purposes: bring it to the front + make it
  // active on open (and it activates on click like any window). Browse opens
  // the picker with an explicit `parent`, so Run no longer needs to stay out of
  // the activation stack.
  win.activate?.();

  // A click outside Run dismisses the autocomplete popup but does NOT close
  // Run itself — Run stays open until Esc / Cancel / Run / a pick. pointerdown
  // capture so we beat any in-app handlers.
  activeOutsideListener = (e: PointerEvent) => {
    if (win.contains(e.target as Node | null)) return;
    if (activeListbox?.contains(e.target as Node)) return;
    // A dialog/sheet is open on top of Run (e.g. the Browse picker): let it
    // own input — don't even close the popup from its dim.
    if (document.querySelector(".yore-dialog, .yore-modal-host, .yore-dialog-sheet-dim")) return;
    closePopup();
  };
  document.addEventListener("pointerdown", activeOutsideListener, true);

  // Escape is staged: an open autocomplete popup swallows the first press
  // (just dismiss the suggestions), and only a second press — with no popup —
  // closes Run itself. Matches the usual "Esc backs out one level" feel.
  activeKeyUnregister = pushHandler("yore-run-dialog", (e) => {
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
    if (initialValue) input.selectAll();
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
