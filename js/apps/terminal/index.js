// js/apps/terminal/index.js — the Terminal app: a cb-window hosting an
// xterm.js renderer over a TerminalSession (the JS shell + kernel running real
// coreutils). No window caching — each launch opens a fresh terminal (new
// session on the shared kernel), like Filer's new-folder-per-launch.

import { mountWindow } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { importCss } from "../../css-import.js";
import { loadTemplate } from "../../template-loader.js";
import { getProc } from "../../app-registry.js";
import { createXtermRenderer } from "./renderer-xterm.js";
import { openSession } from "./session.js";

const styleSheet = importCss(import.meta.url, "./style.css");
const xtermSheet = importCss(import.meta.url, "../../../vendor/xterm/xterm.css");
const enc = new TextEncoder();

async function makeTerminalWindow() {
  const win = await mountWindow({
    app: "terminal",
    title: "Terminal",
    width: 720,
    height: 440,
    styles: [xtermSheet, styleSheet],
    body: () => loadTemplate("js/apps/terminal/template.html", "tpl-terminal"),
    setup: (mountedWin, root) => wireTerminal(mountedWin, root),
  });
  return win;
}

function wireTerminal(win, root) {
  const screen = root.querySelector(".term-screen");
  const renderer = createXtermRenderer();
  renderer.open(screen);
  const proc = getProc("terminal");
  win._term = { renderer, session: null };

  // Refocus the terminal on any pointer activity in the window (doom-style).
  proc.addListener(win, "pointerdown", () => renderer.focus());

  // Keep the grid fitted to the window as it resizes.
  const ro = new ResizeObserver(() => renderer.fit());
  ro.observe(screen);
  proc.observe(ro);

  openSession({ winsize: { cols: renderer.cols(), rows: renderer.rows() } })
    .then((session) => {
      if (win.dataset.closed) {
        session.kill();
        renderer.dispose();
        return;
      }
      win._term.session = session;
      renderer.onData((bytes) => session.write(bytes));
      session.onData((bytes) => renderer.write(bytes));
      renderer.onResize((cols, rows) => session.resize(cols, rows));
      renderer.fit();
      renderer.focus();
      proc.registerTeardown(() => {
        session.kill();
        renderer.dispose();
      });
    })
    .catch((e) => {
      renderer.write(enc.encode(`\r\n\x1b[31mterminal: ${e?.message ?? e}\x1b[0m\r\n`));
    });
}

export function create() {
  function isVisible() {
    return appWindows("terminal").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await makeTerminalWindow();
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("terminal")) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  function onQuit() {
    for (const w of appWindows("terminal")) {
      w._term?.session?.kill();
      w._term?.renderer?.dispose();
    }
  }

  return { show, hide, isVisible, onQuit };
}
