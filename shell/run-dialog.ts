import { Style } from "../sdk/gui/internal/style.ts";
// Run dialog — keyboard-driven launcher. Type an app name, VFS path, or
// URL; Enter dispatches to launchApp / openEntry / Browser. Live
// autocomplete uses the toolkit's retained typeahead-listbox primitive —
// an anchored, update-in-place popup that floats above the dialog (no
// backdrop, dialog anchored bottom-left); the input never loses focus
// while it's open (arrow keys move a caller-owned highlight, rows
// activate on pointerdown so a click can't blur the input first).
//
// Triggers: F2 (global, no modifier) or Alt+F2, and the Start menu's "Run…" entry.
//
// The suggestion UI is loaded lazily on first open so arming the global F2
// handler does not construct or evaluate the popup engine.

import { pushHandler, isTextInput } from "../sdk/system/keyboard.ts";
import type * as ToolkitModule from "../sdk/gui/toolkit.ts";
import type { Listbox, Window } from "../sdk/gui/toolkit.ts";
import type {
  GlyphIcon,
  GlyphSpec,
  glyphForEntry as glyphForEntryFn,
} from "../sdk/system/icons.ts";
import type { FileEntry } from "../sdk/system/files/internal/entries.ts";
import { mountWindow } from "../sdk/system/windows/mount.ts";
import { APPS, openApp } from "../sdk/system/apps.ts";
import { Surf } from "../sdk/system/scripting/clients.ts";
import { folder, stat as vfsStat, list as vfsList } from "../sdk/system/files.ts";
import { openEntry } from "../sdk/system/files/internal/file-opener.ts";
import { glyphForEntry, glyphFromName } from "../sdk/system/icons.ts";
import { parseSchemeUrl, hasScheme, dispatchUrl } from "../sdk/system/urls.ts";
import { hasOpenTransientWindow } from "../sdk/system/windows.ts";
import { workingArea } from "../sdk/system/windows/internal/index.ts";
import { isMobile } from "../sdk/system/environment/internal/mobile.ts";
import { viewport } from "../sdk/platform/viewport.ts";
import { widgetKernel } from "../sdk/gui/internal/widget-kernel-access.ts";
import { itemAt } from "../sdk/std/array.ts";
import { desktopEnvironment } from "../sdk/system/environment.ts";

const MAX_SUGGESTIONS = 8;

// One autocomplete row: a VFS path match or a windowed-app match.
type Suggestion =
  | { kind: "path"; entry: FileEntry; label?: string; icon: GlyphSpec | null }
  | { kind?: undefined; id: string; label: string; icon: GlyphIcon | null };

// The toolkit Input widget — RunState/activeInput hold this widget handle
// (not a raw <input>) once the popup engine loads. Type-only reference to the
// (dynamically loaded) toolkit module — erased at transpile time.
type InputWidget = InstanceType<(typeof ToolkitModule)["Input"]>;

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
type ToolkitMod = typeof ToolkitModule;
type PopupEngine = {
  openListbox: ToolkitMod["openListbox"];
  Box: ToolkitMod["Box"];
  Text: ToolkitMod["Text"];
  Input: ToolkitMod["Input"];
  Button: ToolkitMod["Button"];
  Icon: ToolkitMod["Icon"];
  accent: ToolkitMod["accentColor"];
  hex: ToolkitMod["hexColor"];
};
let enginePromise: Promise<PopupEngine> | null = null;
function loadPopupEngine() {
  return (enginePromise ??= import("../sdk/gui/toolkit.ts").then((toolkitMod) => ({
    openListbox: toolkitMod.openListbox,
    Box: toolkitMod.Box,
    Text: toolkitMod.Text,
    Input: toolkitMod.Input,
    Button: toolkitMod.Button,
    Icon: toolkitMod.Icon,
    accent: toolkitMod.accentColor,
    hex: toolkitMod.hexColor,
  })));
}

// Run's body and autocomplete popup use shared toolkit widgets. Its semantic
// floating-dialog frame owns collapse admission and active chrome; the DOM
// backend only realizes that presentation.
type RunWin = Window;

let activeWin: RunWin | null = null;
let activeListbox: Listbox | null = null; // once open
let activeInput: InputWidget | null = null;
let activeKeyUnregister: (() => void) | null = null;

// Keyboard, input and listbox notifications discard completion. Keep their
// native work with the desktop captured before closing Run can detach it.
function ownRunOperation(run: () => Promise<unknown>): void {
  const owner = desktopEnvironment();
  owner.retirement.own(run());
}

function close() {
  if (activeKeyUnregister) {
    activeKeyUnregister();
    activeKeyUnregister = null;
  }
  closePopup();
  if (activeWin) {
    const w = activeWin;
    activeWin = null;
    activeInput = null;
    // Run is short-lived, but it is still a normal mounted window. Route its
    // teardown through the shared close lifecycle so renderer effects, frame
    // state, process notification, retained-widget disposal, and focus repair
    // have the same single owner as every other window.
    ownRunOperation(() =>
      import("../sdk/system/windows.ts").then(({ destroyWindowGroup }) => {
        destroyWindowGroup(w);
      }),
    );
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
  const out: { id: string; label: string; icon: GlyphIcon | null }[] = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== "app") continue;
    out.push({
      id,
      label: entry.label || id,
      icon: entry.icon ? glyphFromName(entry.icon) : null,
    });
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
  let entries: FileEntry[];
  try {
    entries = await vfsList(dir);
  } catch {
    return [];
  }
  const out: Suggestion[] = [];
  for (const e of entries) {
    // FileEntry carries `label` through its index signature — narrow it.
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
    await Surf.openWindow({ url: value });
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
  await Surf.openWindow({ url: "https://" + value });
  return true;
}

// Selection-aware activation: if there's a highlighted suggestion, use
// it; otherwise dispatch the raw input string.
async function activate(state: RunState) {
  const selected = itemAt(state.suggestions, state.selectedIndex);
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

  const mobile = isMobile();
  // The dialog body's + suggestion popup's toolkit pieces — awaited once, up
  // front, so every helper defined below (buildSuggestionRow,
  // renderSuggestions) can just close over `engine` without re-checking
  // readiness per keystroke.
  const engine = await loadPopupEngine();
  const { Box, Input, Button, accent, hex } = engine;

  // Body content only — the titlebar/close/frame come from yore-window once
  // this is mounted below. Run is a non-modal floating window (no backdrop).
  // Reproduces `.yore-run-body` exactly (10/12/12 padding, 15px — this is the
  // body's OWN class; it happened to also carry `.yore-dialog-body` in the
  // classic markup, but `.yore-run-body`'s later-in-cascade same-specificity
  // rule won every overlapping property, so only its own declarations ever
  // painted — "port what painted").
  const bodyBox = new Box().padT(10).padX(12).padB(12).size(15);

  bodyBox.child(
    new Box().opacity(0.7).size(13).mB(6).text("Type the name of an app, a file's path, or a URL."),
  );

  // Keep the frame steady; the inset ring signals focus.
  const input = new Input({ bare: true })
    .w("100%")
    .border(accent(0.35))
    .focusStyle(new Style().focusRing());
  if (mobile) input.minH(44);
  // A command line: typed exactly as keyed.
  input.spellcheck(false);
  input.autocorrect(false);
  input.autocapitalize("none");
  input.autocomplete("off");
  if (initialValue) input.value(initialValue);
  bodyBox.child(input);
  activeInput = input;

  // Reproduces `.yore-run-error` (6px top margin, 13px, a hardcoded
  // `rgb(200 60 60)` — the classic rule referenced an undefined
  // `--c-error` custom property with that literal as its fallback, so the
  // fallback is what actually painted in every theme; not a token this
  // module invents, "port what painted"). Hidden unless there's a message.
  const errorWidget = new Box().mT(6).size(13).foreground(hex("#c83c3c"));
  errorWidget.setHidden(true);
  bodyBox.child(errorWidget);

  const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
  // Browse… sits far-left (margin-right:auto) — opens the file picker as a
  // SHEET attached to this Run window (it slides out of Run, dimming it),
  // and fills the input with the chosen path. Run stays open underneath.
  const browseWidget = new Button("Browse…").focusOnPress(false);
  if (mobile) browseWidget.minH(44);
  browseWidget.mR("auto");
  browseWidget.onClick(async () => {
    const owner = activeWin;
    if (!owner) return;
    const { pickPath } = await import("../sdk/system/dialog/internal/file-picker.ts");
    if (activeWin !== owner) return;
    const picked = await pickPath({
      title: "Browse",
      mode: "any",
      startPath: folder("home"),
      parent: owner,
    });
    // The picker can outlive the Run instance that opened it. A late result
    // must not write to or focus a disposed input, or mutate a newly opened
    // Run window through the module-level active state.
    if (activeWin !== owner) return;
    if (picked) {
      input.value(picked);
      ownRunOperation(updateSuggestions);
    }
    input.focus();
  });
  btnsBox.child(browseWidget);
  const cancelWidget = new Button("Cancel").focusOnPress(false);
  if (mobile) cancelWidget.minH(44);
  cancelWidget.onClick(() => {
    close();
  });
  btnsBox.child(cancelWidget);
  const okWidget = new Button("Run").dialog({ primary: true }).focusOnPress(false);
  if (mobile) okWidget.minH(44);
  okWidget.onPointerPress((event) => {
    event.preventDefault();
    ownRunOperation(() => activate(state));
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
  // showing the full VFS path. `Box`/`Text` come from the lazily-loaded
  // toolkit (see loadPopupEngine).
  function buildSuggestionRow(s: Suggestion) {
    const row = new engine.Box()
      .flexRow()
      .items("center")
      .gap(10)
      .padX(10)
      .padY(mobile ? 8 : 4)
      .lineHeight("16px");
    if (mobile) row.minH(44);
    const icoBox = new engine.Box()
      .flexNone()
      .w(16)
      .h(16)
      .relative()
      .inlineFlex()
      .justify("center");
    if (s.icon) {
      icoBox.child(
        new engine.Icon(s.icon, {
          box: 16,
          icon: 16,
          overlay: 9,
          overlayOffset: -3,
          accent: 1,
        }),
      );
    }
    row.child(icoBox);
    row.child(new engine.Text(s.label ?? "").style("inline").flexNone().nowrap());
    if (s.kind === "path" && s.entry.path) {
      row.child(
        new engine.Text(s.entry.path)
          .style("inline")
          .grow()
          .align("right")
          .opacity(0.55)
          .size(13)
          .ellipsis(),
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
      const handle = engine
        .openListbox(
          // The widget, not a captured rect: Run's window can be dragged while
          // the popup is open, so the anchor is re-measured on every render —
          // matches the classic popup's per-render getBoundingClientRect().
          // On mobile Run anchors to the top of workingArea(), so open
          // suggestions below the input where they stay reachable above the
          // virtual keyboard.
          { anchor: input, placement: mobile ? "bottom-start" : "top-start", matchWidth: true },
          widgetKernel(input).requireEnvironment(),
        )
        .onActivate(({ index }) => {
          state.selectedIndex = index;
          ownRunOperation(() => activate(state));
        })
        .onHover(({ index }) => {
          if (state.selectedIndex !== index) {
            state.selectedIndex = index;
            activeListbox?.highlight(index);
          }
        })
        .onDismissRequest((request) => {
          // A press on a modal above, or inside the Run window, keeps it open.
          const rect = activeWin?.rect();
          const inside =
            !!rect &&
            request.x >= rect.left &&
            request.x <= rect.left + rect.width &&
            request.y >= rect.top &&
            request.y <= rect.top + rect.height;
          if (hasOpenTransientWindow() || inside) request.preventDefault();
        })
        .onDismiss(() => {
          if (activeListbox === handle) activeListbox = null;
        });
      activeListbox = handle;
    }
    activeListbox.rows(state.suggestions.map(buildSuggestionRow));
    activeListbox.highlight(state.selectedIndex);
  }

  function updateHighlight() {
    activeListbox?.highlight(state.selectedIndex);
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
    if (my !== updateToken || activeInput !== input) return;
    state.suggestions = next;
    state.selectedIndex = next.length > 0 ? 0 : -1;
    renderSuggestions();
  }

  input.onInput(() => {
    ownRunOperation(updateSuggestions);
  });
  input.onKeys((event) => {
    if (event.kind !== "down") return;
    if (event.key === "Enter") {
      ownRunOperation(() => activate(state));
      event.consume();
      return;
    }
    if (event.key === "ArrowDown") {
      if (state.suggestions.length === 0) return;
      state.selectedIndex = (state.selectedIndex + 1) % state.suggestions.length;
      updateHighlight();
      event.consume();
      return;
    }
    if (event.key === "ArrowUp") {
      if (state.suggestions.length === 0) return;
      state.selectedIndex =
        (state.selectedIndex - 1 + state.suggestions.length) % state.suggestions.length;
      updateHighlight();
      event.consume();
      return;
    }
    if (event.key === "Tab") {
      const sel = itemAt(state.suggestions, state.selectedIndex);
      if (!sel) return;
      input.value((sel.kind === "path" ? sel.entry.path : sel.label) ?? "");
      ownRunOperation(updateSuggestions);
      event.consume();
      return;
    }
  });

  // Run is a non-modal floating yore-window (no backdrop): the chrome, drag,
  // and z-order come from the window machinery. rememberGeom:false + the
  // explicit bottom-left placement below mean every open resets to the
  // default corner (dragging it elsewhere never persists).
  const placeMobileRun = (frame: Window) => {
    const wa = workingArea();
    const waW = Math.max(0, wa.right - wa.left);
    frame.setGeometry({
      left: wa.left,
      top: wa.top,
      width: waW,
    });
  };
  const win = await mountWindow({
    app: "run",
    title: "Run",
    dialog: "floating",
    noMinimize: true,
    noMaximize: true,
    noCollapse: true,
    noResize: true,
    noTaskButton: !mobile,
    rememberGeom: false,
    width: mobile ? Math.max(280, workingArea().width) : 360,
    // The DOM renderer supplies the universal layered base for this toolkit body.
    body: [bodyBox, btnsBox],
    onClose: () => {
      close();
    },
    // On desktop, anchor bottom-left just above the taskbar. On mobile, anchor
    // full-width at the top of workingArea() directly below the top taskbar so
    // nothing clips behind the taskbar or overflows horizontally.
    setup: (frame) => {
      if (mobile) {
        placeMobileRun(frame);
        return;
      }
      const h = frame.frame().height || 121;
      frame.setGeometry({
        left: 16,
        // Preserve main's 56px bottom offset explicitly.
        top: Math.max(8, viewport().height - h - 56),
      });
    },
  });
  activeWin = win;
  if (mobile) {
    win.own(
      desktopEnvironment().services.geometry.subscribe(() => {
        if (activeWin === win && win.lifecycle === "mounted") placeMobileRun(win);
      }),
    );
  }
  // Run is a normal window for focus purposes: bring it to the front + make it
  // active on open (and it activates on click like any window). Browse opens
  // the picker with an explicit `parent`, so Run no longer needs to stay out of
  // the activation stack.
  win.activate();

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

  win.own(
    widgetKernel(input)
      .requireEnvironment()
      .services.scheduler.frame(() => {
        if (activeWin !== win) return;
        input.focus();
        if (initialValue) input.selectAll();
      }),
  );
}

export function initRunDialog() {
  // The GLOBAL tier: a desktop shortcut yields to the focused widget, so a
  // control that gives F2 a meaning of its own (PropertyGrid's "edit value")
  // keeps it; F2 anywhere else still opens Run. Alt+F2 is everywhere, as on
  // other Linux desktops: no field or program has a use for it.
  return pushHandler(
    "run-dialog-launcher",
    (e) => {
      if (e.key !== "F2") return false;
      if (e.meta || e.ctrl || e.shift) return false;
      if (!e.alt && isTextInput(e)) return false;
      ownRunOperation(() => openRunDialog());
      return true;
    },
    { tier: "global" },
  );
}
