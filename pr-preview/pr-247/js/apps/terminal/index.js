// js/apps/terminal/index.js — the Terminal app: a cb-window hosting one or
// more tabs, each an xterm.js renderer over its own TerminalSession. A tab's
// session comes from a PROVIDER (ash / JS shell / a Linux kernel console —
// see PROVIDERS below). No window caching — each Start/dock launch opens a
// fresh window (its own tab set), like Filer's new-folder-per-launch; the
// in-window "+" opens a new-tab menu (PC Shell / Linux), while ⌘T adds a tab
// inheriting the active tab's shell.
//
// Close kills, it doesn't hide. A terminal that's been closed is gone (SIGHUP
// the shells, drop the window) — minimize/collapse is the affordance for
// "keep it running in the background". Since issue #90 that's the desktop
// default: the × destroys the window, so Terminal no longer overrides
// _closeAction. It just SIGHUPs its shells + disposes renderers on the
// TOPIC_BEFORE_CLOSE signal (fired while the window is still in the DOM,
// before it's removed). A multi-tab _closePrompt warns before closing
// several sessions at once.

import { mountWindow } from "../../app-mount.js";
import { appWindows, loadAppModule } from "../../app-registry.js";
import {
  showWindowGroup,
  hideWindowGroup,
  closeWindow,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { confirmDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { tooltip } from "../../tooltip.js";
import { notify } from "../../notify.js";
import { beep } from "../../audio.js";
import { dispatchUrl, isInternalUrl } from "../../url-schemes.js";
import { importCss } from "../../css-import.js";
import { loadTemplate } from "../../template-loader.js";
import { createXtermRenderer } from "./renderer-xterm.js";
import { openSession } from "./session.js";
import { openShSession } from "./sh-session.js";

const styleSheet = importCss(import.meta.url, "./style.css");
const xtermSheet = importCss(import.meta.url, "../../../vendor/xterm/xterm.css");
const enc = new TextEncoder();

// Session providers — everything a tab's "shell" can be. Each self-describes:
// `label` names it in the defaults menu + tab tooltip; `cwd: false` means the
// provider neither accepts a starting cwd nor reports one (no OSC 7), so tabs
// don't try to inherit it. The Linux provider reaches the Linux app's
// published openConsole() intent via loadAppModule — the network-service
// auto-connect pattern: first use launches the app (tray icon) and boots the
// kernel on demand; later tabs share it. NOT a cross-app import.
// `menu: true` lists the provider in the "+" button's left-click new-tab menu
// (user-facing taxonomy: the desktop's own shell vs a real Linux kernel); the
// legacy JS shell stays reachable via the right-click defaults menu only.
const PROVIDERS = {
  ash: { id: "ash", label: "PC Shell", menu: true, cwd: true, open: openShSession },
  js: { id: "js", label: "JS shell (legacy)", menu: false, cwd: true, open: openSession },
  linux: {
    id: "linux",
    label: "Linux",
    menu: true,
    cwd: false,
    open: async () => (await loadAppModule("linux")).openConsole(),
  },
};

// An OSC 8 hyperlink click → the desktop, never a real browser tab: an internal
// scheme (notes:, paint:, …) routes through the URL dispatcher; an http(s) link
// opens in Surf. Mirrors the Run dialog's routing.
async function openTerminalLink(url) {
  if (!url) return;
  if (isInternalUrl(url)) {
    dispatchUrl(url);
    return;
  }
  if (/^https?:\/\//i.test(url)) {
    const surf = await loadAppModule("surf");
    await surf.show?.({ url });
  }
}

// Per-window teardown on close. closeWindow fires TOPIC_BEFORE_CLOSE before
// the default destroy removes the window from the DOM — that's the moment to
// SIGHUP every shell + dispose its renderer. Doing it here (rather than in
// onQuit) matters because by the time the registry's auto-quit sweep runs the
// window is already detached and appWindows() no longer lists it. Gated on
// win._term so it only acts on terminal windows.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  const state = win._term;
  if (!state) return;
  for (const tab of state.tabs.values()) {
    tab.session?.kill();
    tab.renderer?.dispose();
  }
  state.tabs.clear();
  state.ro?.disconnect();
});

// Ghostty is the default renderer (Ghostty's WASM VT parser); its module — and
// the ~0.6 MB inlined-WASM bundle — is dynamically imported on first use, so it
// is compiled lazily when the first tab opens. xterm.js is the bundled,
// synchronous alternative. Both expose the identical renderer duplex, so the
// app/session below are renderer-agnostic.
async function makeRenderer(kind) {
  if (kind === "ghostty") {
    const { createGhosttyRenderer } = await import("./renderer-ghostty.js");
    return createGhosttyRenderer();
  }
  return createXtermRenderer();
}

/** @param {{ shell?: string }} [opts] - first tab's provider id (default: saved default) */
async function makeTerminalWindow({ shell } = {}) {
  const win = await mountWindow({
    app: "terminal",
    title: "Terminal",
    width: 720,
    height: 440,
    styles: [xtermSheet, styleSheet],
    body: () => loadTemplate("js/apps/terminal/template.html", "tpl-terminal"),
    setup: (mountedWin, root) => wireTerminal(mountedWin, root, shell),
  });
  return win;
}

function wireTerminal(win, root, firstShell) {
  const tabsEl = root.querySelector(".term-tabs");
  const panes = root.querySelector(".term-panes");
  const newBtn = root.querySelector(".term-newtab");

  // tabs: id -> { id, n, screen, tabEl, renderer, session }
  const state = { tabs: new Map(), activeId: null, counter: 0, tabsEl, panes };
  win._term = state;

  function killTab(tab) {
    tab.session?.kill();
    tab.renderer?.dispose();
  }

  // Make `id` the visible tab: swap pane display, sync the strip, fit + focus.
  function activate(id) {
    const tab = state.tabs.get(id);
    if (!tab) return;
    state.activeId = id;
    for (const [tid, t] of state.tabs) {
      t.screen.style.display = tid === id ? "block" : "none";
    }
    tabsEl.value = id; // silent — no tab-change re-entry
    tab.renderer.fit();
    tab.renderer.focus();
  }

  function focusActive() {
    state.tabs.get(state.activeId)?.renderer.focus();
  }

  function cycle(dir) {
    const ids = [...state.tabs.keys()];
    if (ids.length < 2) return;
    const i = ids.indexOf(state.activeId);
    activate(ids[(i + dir + ids.length) % ids.length]);
  }

  // Close ONE tab (× on the tab): SIGHUP its shell, drop the pane. When the
  // last tab goes, close the window through the normal flow (→ _closePrompt,
  // then the default destroy → TOPIC_BEFORE_CLOSE teardown above).
  function closeTab(id) {
    const tab = state.tabs.get(id);
    if (!tab) return;
    const ids = [...state.tabs.keys()];
    const idx = ids.indexOf(id);
    killTab(tab);
    tab.tabEl.remove();
    tab.screen.remove();
    state.tabs.delete(id);
    if (state.tabs.size === 0) {
      closeWindow(win);
      return;
    }
    if (state.activeId === id) {
      const rest = [...state.tabs.keys()];
      activate(rest[Math.min(idx, rest.length - 1)]);
    }
  }

  // Tab shortcuts intercepted before xterm forwards the key to the shell.
  // Returning false swallows the event. Meta (⌘) OR Ctrl+Shift to avoid
  // clobbering terminal control chars (Ctrl+W is readline word-erase).
  function handleKey(e) {
    if (e.type !== "keydown") return true;
    const mod = e.metaKey || (e.ctrlKey && e.shiftKey);
    if (mod && e.code === "KeyT") {
      e.preventDefault();
      newTab({ shell: activeShell(), cwd: activeCwd() });
      return false;
    }
    if (mod && e.code === "KeyW") {
      e.preventDefault();
      closeTab(state.activeId);
      return false;
    }
    if (e.ctrlKey && e.code === "Tab") {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
      return false;
    }
    if (e.metaKey && e.shiftKey && e.code === "BracketRight") {
      e.preventDefault();
      cycle(1);
      return false;
    }
    if (e.metaKey && e.shiftKey && e.code === "BracketLeft") {
      e.preventDefault();
      cycle(-1);
      return false;
    }
    // Jump to previous/next prompt (OSC 133 marks from the shell).
    if (mod && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
      const r = state.tabs.get(state.activeId)?.renderer;
      const ms = r?.marks?.() ?? [];
      if (ms.length) {
        e.preventDefault();
        const { top } = r.viewport();
        const target =
          e.code === "ArrowUp"
            ? [...ms].reverse().find((m) => m.line < top)
            : ms.find((m) => m.line > top);
        if (target) r.scrollToAbsLine(target.line);
        return false;
      }
    }
    return true;
  }

  // The cwd of the active tab (OSC 7), so a new tab opens in the same place.
  function activeCwd() {
    return state.tabs.get(state.activeId)?.cwd;
  }

  // The active tab's provider id — "+" / ⌘T inherit it (a new tab next to a
  // Linux tab is another Linux console; the saved default is for fresh windows).
  function activeShell() {
    return state.tabs.get(state.activeId)?.shell;
  }

  // New-tab defaults (renderer + shell), persisted across launches. Read
  // fresh per use (no long-lived module state); written by the "+" button's
  // right-click settings menu.
  const DEFAULTS_KEY = "cb.term.defaults";
  function tabDefaults() {
    try {
      const d = JSON.parse(localStorage.getItem(DEFAULTS_KEY) || "{}");
      return {
        renderer: d.renderer === "xterm" ? "xterm" : "ghostty",
        shell: Object.hasOwn(PROVIDERS, d.shell) ? d.shell : "ash",
      };
    } catch {
      return { renderer: "ghostty", shell: "ash" };
    }
  }
  function setTabDefault(key, value) {
    const d = tabDefaults();
    d[key] = value;
    try {
      localStorage.setItem(DEFAULTS_KEY, JSON.stringify(d));
    } catch {
      /* private mode etc. — the pick still applies via tabDefaults' fallback */
    }
  }

  /** @param {{ renderer?: string, shell?: string, cwd?: string }} [opts] */
  async function newTab({ renderer: rendererKind, shell, cwd } = {}) {
    const defs = tabDefaults();
    rendererKind ??= defs.renderer;
    shell = Object.hasOwn(PROVIDERS, shell ?? "") ? shell : defs.shell;
    const provider = PROVIDERS[shell];
    const id = `t${++state.counter}`;
    const n = state.counter;

    const screen = document.createElement("div");
    screen.className = "term-screen";
    panes.appendChild(screen);

    const tabEl = document.createElement("cb-tab");
    tabEl.setAttribute("value", id);
    tabEl.dataset.renderer = rendererKind;
    tabEl.dataset.shell = shell;
    const tabGlyph = shell === "linux" ? "px-linux" : "px-terminal";
    tabEl.innerHTML =
      `<span class="px-icon ${tabGlyph} term-tab-glyph"></span>` +
      `<span class="term-tab-label">${n}</span>` +
      `<button class="term-tab-close" tabindex="-1" aria-label="Close tab">` +
      `<span class="px-icon px-close"></span></button>`;
    tooltip(tabEl, `${provider.label} · ${rendererKind === "ghostty" ? "Ghostty" : "xterm.js"}`);
    tabsEl.appendChild(tabEl);
    tabEl.querySelector(".term-tab-close").addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation(); // don't let cb-tabs activate the tab first
      closeTab(id);
    });

    // Build the renderer (Ghostty's is async — it compiles its WASM the first
    // time). If it fails, drop the half-built tab rather than leave a dead one.
    let renderer;
    try {
      renderer = await makeRenderer(rendererKind);
    } catch (err) {
      console.error(`[terminal] ${rendererKind} renderer init failed:`, err);
      tabEl.remove();
      screen.remove();
      return;
    }
    if (win.dataset.closed) {
      renderer.dispose();
      tabEl.remove();
      screen.remove();
      return;
    }
    const tab = {
      id,
      n,
      rendererKind,
      shell,
      screen,
      tabEl,
      renderer,
      session: null,
      cwd: undefined,
    };
    state.tabs.set(id, tab);

    // The tab shows the title the shell sets via OSC (cwd at the prompt, the
    // running command while one runs); until one arrives it falls back to the
    // tab number. Sessions that emit no title (ash, custom Linux) keep the number.
    const labelEl = tabEl.querySelector(".term-tab-label");
    renderer.onTitle?.((title) => {
      labelEl.textContent = title?.trim() || String(n);
    });

    // Bell (BEL / OSC visual bell): a short system beep plus a one-shot flash of
    // the pane, so it works whether or not audio is muted.
    renderer.onBell?.(() => {
      beep({ freq: 660, type: "sine", volume: 0.06, decay: 0.18 });
      screen.classList.remove("term-bell-flash");
      void screen.offsetWidth; // restart the animation
      screen.classList.add("term-bell-flash");
    });
    // OSC 7: the shell reports its cwd; remember it so a new tab opens here.
    renderer.onCwd?.((path) => {
      tab.cwd = path;
    });
    // OSC 52: a program asked to set the clipboard.
    renderer.onClipboard?.((text) => {
      navigator.clipboard?.writeText(text).catch(() => {});
    });
    // OSC 9 / 777 / 99: a program raised a desktop notification → a toast. The
    // program's own title is the header when it sent one (OSC 777/99); otherwise
    // "Terminal" labels the source. notify() needs body text, so a title-only
    // notification (kitty's default) shows the title as the message.
    renderer.onNotify?.(({ title, body }) => {
      notify(body || title || "", { title: body ? title || "Terminal" : "Terminal" });
    });
    // OSC 8: a hyperlink was clicked → open it on the desktop.
    renderer.onLink?.((url) => openTerminalLink(url));
    // OSC 133 prompt marks → the gutter overlay: one dot per visible prompt,
    // tinted by the command's exit status; clicking a dot scrolls that prompt
    // to the top. Hidden until the first mark arrives, so sessions whose shell
    // doesn't emit 133 (ash, custom Linux) never show a gutter.
    const gutter = document.createElement("div");
    gutter.className = "term-gutter";
    gutter.style.display = "none";
    screen.appendChild(gutter);
    const drawGutter = () => {
      const ms = renderer.marks?.() ?? [];
      gutter.replaceChildren();
      if (!ms.length) return;
      const { top, rows, cellHeight } = renderer.viewport();
      if (!cellHeight) return;
      gutter.style.display = "block";
      for (const m of ms) {
        const row = m.line - top;
        if (row < 0 || row >= rows) continue;
        const dot = document.createElement("button");
        dot.className = "term-mark" + (m.exit ? " is-failed" : m.running ? " is-running" : "");
        dot.style.top = `${Math.round(row * cellHeight + (cellHeight - 7) / 2)}px`;
        tooltip(dot, m.running ? "Running…" : m.exit === undefined ? "Prompt" : `Exit ${m.exit}`);
        dot.addEventListener("click", () => renderer.scrollToAbsLine(m.line));
        gutter.appendChild(dot);
      }
    };
    renderer.onMarksChanged?.(drawGutter);
    renderer.onViewportChange?.(drawGutter);
    renderer.onResize(() => requestAnimationFrame(drawGutter)); // cellHeight changed

    // Show the new pane before opening the renderer so it lays out with real
    // dims (open + fit on a display:none element gives a 0×0 grid).
    activate(id);
    renderer.open(screen);
    renderer.fit();
    renderer.onKey(handleKey);

    try {
      // The provider opens the session (ash/JS shell directly; Linux boots the
      // kernel service on demand). cwd only when the provider supports one.
      const session = await provider.open({
        winsize: { cols: renderer.cols(), rows: renderer.rows() },
        cwd: provider.cwd ? cwd : undefined,
      });
      if (win.dataset.closed || !state.tabs.has(id)) {
        session.kill();
        renderer.dispose();
        return;
      }
      tab.session = session;
      renderer.onData((bytes) => session.write(bytes));
      session.onData((bytes) => renderer.write(bytes));
      renderer.onResize((cols, rows) => session.resize(cols, rows));
      renderer.fit();
      if (state.activeId === id) renderer.focus();
    } catch (err) {
      renderer.write(enc.encode(`\r\n\x1b[31mterminal: ${err?.message ?? err}\x1b[0m\r\n`));
    }
    return tab;
  }

  tabsEl.addEventListener("tab-change", (e) => activate(e.detail.value));
  // "+" opens the new-tab menu — one entry per menu:true provider (PC Shell /
  // Linux). ⌘T stays the instant path (new tab, active tab's shell, no menu).
  // RIGHT-clicking "+" opens the defaults menu — two radio groups (renderer,
  // shell) that persist via localStorage. Picking a radio keeps the menu open
  // (keepOpen/radioGroup, js/menu.js) so both can be set in one visit.
  newBtn.addEventListener("click", () => {
    const r = newBtn.getBoundingClientRect();
    openMenu({
      x: r.left,
      y: r.bottom,
      items: [
        { header: "New Tab" },
        ...Object.values(PROVIDERS)
          .filter((p) => p.menu)
          .map((p) => ({
            label: p.label,
            action: () => newTab({ shell: p.id, cwd: activeCwd() }),
          })),
      ],
    });
  });
  newBtn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const defs = tabDefaults();
    const radio = (group, label, value) => ({
      label,
      indicator: "radio",
      current: defs[group] === value,
      keepOpen: true,
      radioGroup: group,
      action: () => setTabDefault(group, value),
    });
    const r = newBtn.getBoundingClientRect();
    openMenu({
      x: r.left,
      y: r.bottom,
      items: [
        { header: "Default Renderer" },
        radio("renderer", "Ghostty", "ghostty"),
        radio("renderer", "xterm.js", "xterm"),
        { separator: true },
        { header: "Default Shell" },
        // One radio per provider — picking Linux makes new windows/tabs boot
        // the kernel service on demand (network-style auto-connect).
        ...Object.values(PROVIDERS).map((p) => radio("shell", p.label, p.id)),
      ],
    });
  });
  // Refocus the active tab on any pointer activity in the window (doom-style).
  win.addEventListener("pointerdown", () => focusActive());

  // Keep the active grid fitted as the window resizes (hidden panes have no
  // layout box, so only the visible one is meaningful to fit).
  state.ro = new ResizeObserver(() => state.tabs.get(state.activeId)?.renderer.fit());
  state.ro.observe(panes);

  // Close kills the shells (the default destroy + the TOPIC_BEFORE_CLOSE
  // teardown above); warn first if more than one is running so the user
  // doesn't lose several sessions to a stray click. (Tab × and the last-tab
  // auto-close go through here with ≤1 tab → no prompt.)
  win._closePrompt = () => {
    const n = state.tabs.size;
    if (n <= 1) return true;
    return confirmDialog(`Close this terminal? ${n} tabs will be closed.`, {
      title: "Close Terminal",
      okLabel: "Close",
    });
  };

  newTab({ shell: firstShell }); // open the first tab
}

export function create() {
  function isVisible() {
    return appWindows("terminal").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await makeTerminalWindow();
    showWindowGroup(win);
  }

  // Published intent: open a terminal window whose first tab runs the given
  // provider (the Linux app passes { shell: "linux" }). Reached via
  // loadAppModule("terminal") — never a cross-app import.
  /** @param {{ shell?: string }} [opts] */
  async function openWith({ shell } = {}) {
    const win = await makeTerminalWindow({ shell });
    showWindowGroup(win);
    return win;
  }

  function hide() {
    for (const w of appWindows("terminal")) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  function onQuit() {
    for (const w of appWindows("terminal")) {
      w._term?.ro?.disconnect();
      for (const t of w._term?.tabs?.values() ?? []) {
        t.session?.kill();
        t.renderer?.dispose();
      }
      w._term?.tabs?.clear();
    }
  }

  return { show, hide, isVisible, onQuit, openWith };
}
