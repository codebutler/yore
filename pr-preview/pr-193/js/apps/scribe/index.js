// Scribe — write Wren, run it, prod the result in a REPL. The editor
// pane and the REPL pane share ONE persistent VM (lazily created on
// first Run or first prompt submit), so a class or var declared in the
// file is visible from the REPL on the next line. Reset VM rebuilds the
// VM and reseeds the stdlib, dropping all user state.
//
// File-backed via the standard document-window flow: drafts under
// /Home/Library/Scribe/Drafts/, saved files under /Home/Documents/Scribe/.
// Window cache keyed by inode so a rename in Filer doesn't lose the
// live VM.
//
// REPL niceties from js/wren/repl.js: multi-line input detection,
// auto-print of bare expressions (rewrites to a unique result var so
// repeated expressions don't trip Wren's already-declared error), and
// an in-memory ↑/↓ history. The input is a plain <input> for v1 — see
// js/wren/FUTURE.md for the deferred CodeMirror upgrade.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { APPS } from "../../app-registry.js";
import { mountDictionaryView } from "./dictionary-view.js";
import { markDocumentEdited } from "../../document-window.js";
import { createCodeEditor } from "../../code-editor.js";
import { wireSplitter } from "../../splitter.js";
import { createVM } from "../../wren/index.js";
import { needsMore, buildInterpretSource, createHistory } from "../../wren/repl.js";

const SAVE_DEBOUNCE_MS = 400;
const SPLIT_KEY = "cb.scribe.editorSplit";
const DICT_OPEN_KEY = "cb.scribe.dictionaryOpen";
const DICT_WIDTH_KEY = "cb.scribe.dictionaryWidth";
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.85;
const DICT_MIN_PX = 200;

function clampSplit(r) {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}
function storedSplit() {
  try {
    const r = parseFloat(localStorage.getItem(SPLIT_KEY) || "");
    return Number.isFinite(r) ? clampSplit(r) : 0.6;
  } catch {
    return 0.6;
  }
}

function storedDictOpen() {
  try {
    return localStorage.getItem(DICT_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function applyStoredDictWidth(dictPane) {
  try {
    const px = parseInt(localStorage.getItem(DICT_WIDTH_KEY) || "", 10);
    if (Number.isFinite(px) && px >= DICT_MIN_PX) {
      dictPane.style.flex = `0 0 ${px}px`;
    }
  } catch {}
}

// Insert a Dictionary-supplied snippet. Always at the end of the doc
// on its own line — predictable, matches AppleScript Script Editor's
// "Insert" behavior, and avoids the foot-gun where the editor caret is
// sitting inside a previous snippet's string literal (we'd append
// inside the quotes). `cursorOffset` is the byte position inside the
// snippet where the user is most likely to want to edit next — between
// the first "" for string args, or inside the Bus.on handler body.
function insertAtCursor(entry, { text, cursorOffset }) {
  const view = entry.editor?.view;
  if (!view) return;
  const docEnd = view.state.doc.length;
  const lastChar = docEnd === 0 ? "\n" : view.state.doc.sliceString(docEnd - 1, docEnd);
  const prefix = lastChar === "\n" ? "" : "\n";
  const insert = prefix + text + "\n";
  const cursorAt =
    cursorOffset != null
      ? docEnd + prefix.length + cursorOffset
      : docEnd + prefix.length + text.length;
  view.dispatch({
    changes: { from: docEnd, insert },
    selection: { anchor: cursorAt, head: cursorAt },
  });
  view.focus();
}

function pathLabel(path) {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

function liveScribes() {
  return getAllInstanceWindows("scribe");
}

function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

async function ensureParentFolders(path) {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
    }
  }
}

export function create() {
  const scribeDocumentCfg = {
    type: "wren",
    appLabel: "Scribe",
    fileIcon: "px-script",
    folderIcon: "px-script",
    draftBody: { type: "wren", creator: "scribe", body: "" },
    open: (p) => show(p),
    // "Save as Droplet" — move the script into /Home/Library/Scripts/
    // Droplets/ and register it as a launchable pseudo-app (issue #60).
    // The move is inode-preserving, so this window follows via followById.
    extraMenuItems: (win) => [
      { separator: true },
      {
        label: "Save as Droplet",
        action: async () => {
          const entry = win._instance;
          if (!entry) return;
          flushSave(entry);
          try {
            const { saveAsDroplet } = await import("../../scripting/droplets.js");
            entry.creator = await saveAsDroplet(entry.id);
          } catch (e) {
            console.error("[scribe] save as droplet failed:", e);
          }
        },
      },
    ],
  };

  let beforeCloseUnsub = null;

  function isVisible() {
    return liveScribes().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "scribe") return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      try {
        entry.vm?.dispose();
      } catch {}
      entry.vm = null;
      try {
        entry.editor?.destroy();
      } catch {}
      entry.editor = null;
      try {
        entry.dictView?.destroy();
      } catch {}
      entry.dictView = null;
    });
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (getAllInstanceWindows("scribe").length === 0) {
        const opened = await restoreDrafts(scribeDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(scribeDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[scribe] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, { type: "wren", creator: "scribe", body: "" });
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "scribe",
      instanceKey: id,
      title: "scribe:" + id,
      label: pathLabel(entryStat.path),
      document: scribeDocumentCfg,
      minimized: true,
      width: 640,
      height: 520,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/scribe/template.html", "tpl-scribe"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          editor: null,
          vm: null,
          vmBusy: false,
          replBuffer: "",
          replCounter: 0,
          history: createHistory(),
          saveTimer: null,
          id,
          path: entryStat.path,
          creator: entryStat.creator || null,
        };
        mountedWin._instance = entry;
        entry.ready = wireScribeWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => {
      win._instance.editor?.focus();
    }, 80);
  }

  function hide() {
    for (const win of liveScribes()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
  }

  async function wireScribeWindow(entry) {
    const root = entry.root;
    const editorMount = root.querySelector(".scribe-editor");
    const splitter = root.querySelector(".scribe-splitter");
    const editorPane = root.querySelector(".scribe-editor-pane");
    const replPane = root.querySelector(".scribe-repl-pane");
    const output = root.querySelector(".scribe-output");
    const input = /** @type {HTMLInputElement} */ (root.querySelector(".scribe-input"));
    const promptEl = root.querySelector(".scribe-prompt");
    const runBtn = root.querySelector(".scribe-run");
    const resetBtn = root.querySelector(".scribe-reset");
    const clearBtn = root.querySelector(".scribe-clear");
    const dictBtn = root.querySelector(".scribe-dict-toggle");
    const dictPane = /** @type {HTMLElement} */ (root.querySelector(".scribe-dict-pane"));
    const dictSplitter = root.querySelector(".scribe-dict-splitter");
    const rootEl = /** @type {HTMLElement} */ (root.querySelector(".scribe-root"));
    const statusVm = root.querySelector(".scribe-status-vm");
    const statusLine = root.querySelector(".scribe-status-line");

    entry.output = output;
    entry.input = input;
    entry.promptEl = promptEl;
    entry.statusVm = statusVm;

    const initial = await readFileBody(entry);

    entry.editor = createCodeEditor({
      parent: editorMount,
      doc: initial,
      language: "wren",
      readOnly: !isWritablePath(entry.path),
      onChange: () => scheduleSave(entry),
      onUserEdit: () => markDocumentEdited(entry.win),
      onSelectionChange: () => updateLineCol(entry, statusLine),
    });

    updateLineCol(entry, statusLine);

    // Editor vs REPL split is a row inside the body; same wireSplitter helper
    // Text uses, configured for vertical (axis y).
    wireSplitter(splitter, {
      axis: "y",
      getSize: () => editorPane.getBoundingClientRect().height,
      setSize: (px) => {
        const total = editorPane.parentElement.getBoundingClientRect().height;
        if (total <= 0) return;
        const ratio = clampSplit(px / total);
        applySplit(editorPane, replPane, ratio);
        try {
          localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
        } catch {}
      },
    });
    applySplit(editorPane, replPane, storedSplit());

    runBtn.addEventListener("click", () => runEditor(entry));
    resetBtn.addEventListener("click", () => resetVM(entry));
    clearBtn.addEventListener("click", () => {
      output.textContent = "";
    });

    // ── Dictionary panel ──────────────────────────────────────────────
    const dictView = mountDictionaryView({
      container: dictPane,
      apps: APPS,
      onInsert: (snippet) => insertAtCursor(entry, snippet),
    });
    entry.dictView = dictView;

    if (storedDictOpen()) rootEl.classList.add("scribe-dict-open");
    applyStoredDictWidth(dictPane);

    dictBtn.addEventListener("click", () => {
      const open = !rootEl.classList.contains("scribe-dict-open");
      rootEl.classList.toggle("scribe-dict-open", open);
      try {
        localStorage.setItem(DICT_OPEN_KEY, open ? "1" : "0");
      } catch {}
      if (open) {
        setTimeout(() => entry.editor?.focus(), 50);
      }
    });

    wireSplitter(dictSplitter, {
      axis: "x",
      getSize: () => dictPane.getBoundingClientRect().width,
      // The splitter sits between the editor and the dict pane; dragging
      // to the LEFT widens the dict. wireSplitter's setSize receives the
      // splitter's distance from the container's left edge — convert
      // that to the dict's width by subtracting from the container width.
      setSize: (px) => {
        const totalW = dictSplitter.parentElement.getBoundingClientRect().width;
        const want = Math.max(DICT_MIN_PX, totalW - px);
        dictPane.style.flex = `0 0 ${want}px`;
        try {
          localStorage.setItem(DICT_WIDTH_KEY, String(Math.round(want)));
        } catch {}
      },
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const line = input.value;
        input.value = "";
        submitReplLine(entry, line);
      } else if (e.key === "ArrowUp") {
        const prev = entry.history.prev();
        if (prev != null) {
          e.preventDefault();
          input.value = prev;
        }
      } else if (e.key === "ArrowDown") {
        const next = entry.history.next();
        if (next != null) {
          e.preventDefault();
          input.value = next;
        }
      }
    });

    // Ctrl-R / Cmd-R runs editor source. Captured at the document level so
    // it fires whether focus is in editor or REPL input.
    entry.root.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "r" || e.key === "R")) {
        e.preventDefault();
        runEditor(entry);
      }
    });

    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          entry.path = newPath;
          entry.win.setTitle(pathLabel(newPath));
          entry.editor?.setReadOnly(!isWritablePath(newPath));
        },
        onGone: () => {
          hideWindowGroup(entry.win);
          entry.unfollow?.();
        },
      }),
    );

    appendOutput(entry, 'Wren stdlib loaded. Try System.print("hi")', "info");
  }

  function applySplit(editorPane, replPane, ratio) {
    editorPane.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
    replPane.style.flex = `1 1 0`;
  }

  function updateLineCol(entry, statusLine) {
    if (!entry.editor || !statusLine) return;
    const state = entry.editor.view.state;
    const sel = state.selection.main;
    const lineObj = state.doc.lineAt(sel.head);
    const line = lineObj.number;
    const col = sel.head - lineObj.from + 1;
    statusLine.textContent = `Line ${line}, Col ${col}`;
  }

  async function readFileBody(entry) {
    try {
      const rec = await readById(entry.id);
      // Remember the record's creator so saves don't clobber it — a
      // script saved as a droplet carries creator "droplet:<stem>"
      // (drives double-click → Run routing) and must keep it.
      if (rec?.creator) entry.creator = rec.creator;
      return rec?.body || "";
    } catch (e) {
      console.error("[scribe] load failed:", e);
      return "";
    }
  }

  function scheduleSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.editor) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const body = entry.editor.getValue();
    writeById(entry.id, { type: "wren", creator: entry.creator || "scribe", body }).catch((e) => {
      console.error("[scribe] save failed:", e);
    });
  }

  function appendOutput(entry, text, kind) {
    if (!entry.output) return;
    const line = document.createElement("div");
    line.className = "scribe-line-" + (kind || "out");
    line.textContent = text;
    entry.output.appendChild(line);
    entry.output.scrollTop = entry.output.scrollHeight;
  }

  function setVmStatus(entry, label, state) {
    if (!entry.statusVm) return;
    entry.statusVm.textContent = label;
    if (state) entry.statusVm.dataset.state = state;
    else delete entry.statusVm.dataset.state;
  }

  async function ensureVM(entry) {
    if (entry.vm) return entry.vm;
    setVmStatus(entry, "VM starting…", "running");
    entry.vm = await createVM({
      stdlib: true,
      write: (s) => {
        const trimmed = s.replace(/\n$/, "");
        if (trimmed) appendOutput(entry, trimmed, "out");
      },
      onError: (_type, module, line, message) => {
        appendOutput(entry, `${module || "main"}:${line}: ${message}`, "err");
      },
    });
    setVmStatus(entry, "VM ready", null);
    return entry.vm;
  }

  async function runEditor(entry) {
    if (entry.vmBusy) return;
    const source = entry.editor?.getValue() ?? "";
    if (!source.trim()) return;
    entry.vmBusy = true;
    setVmStatus(entry, "Running…", "running");
    try {
      const vm = await ensureVM(entry);
      appendOutput(entry, "// Run", "info");
      const result = await vm.interpret(source);
      setVmStatus(
        entry,
        result === 0 ? "VM ready" : "Run finished with errors",
        result === 0 ? null : "error",
      );
    } catch (e) {
      appendOutput(entry, String(e?.message || e), "err");
      setVmStatus(entry, "VM error", "error");
    } finally {
      entry.vmBusy = false;
    }
  }

  async function resetVM(entry) {
    if (entry.vmBusy) return;
    if (entry.vm) {
      try {
        entry.vm.dispose();
      } catch {}
      entry.vm = null;
    }
    entry.replBuffer = "";
    entry.replCounter = 0;
    if (entry.promptEl) {
      entry.promptEl.textContent = ">";
      delete entry.promptEl.dataset.cont;
    }
    appendOutput(entry, "// VM reset", "info");
    setVmStatus(entry, "VM idle", null);
  }

  async function submitReplLine(entry, line) {
    if (entry.vmBusy) {
      appendOutput(entry, line, "in");
      appendOutput(entry, "// VM busy, ignoring", "info");
      return;
    }
    entry.history.push(line);
    entry.history.reset();

    // Multi-line buffer: append, then decide whether to dispatch or wait
    // for more. The prompt switches to `…` while the buffer is open.
    entry.replBuffer += (entry.replBuffer ? "\n" : "") + line;
    appendOutput(entry, (entry.replBuffer === line ? "> " : "… ") + line, "in");

    if (needsMore(entry.replBuffer)) {
      if (entry.promptEl) {
        entry.promptEl.textContent = "…";
        entry.promptEl.dataset.cont = "1";
      }
      return;
    }

    const source = entry.replBuffer;
    entry.replBuffer = "";
    if (entry.promptEl) {
      entry.promptEl.textContent = ">";
      delete entry.promptEl.dataset.cont;
    }

    entry.vmBusy = true;
    setVmStatus(entry, "Running…", "running");
    try {
      const vm = await ensureVM(entry);
      const toRun = buildInterpretSource(source, entry.replCounter++);
      const result = await vm.interpret(toRun);
      setVmStatus(
        entry,
        result === 0 ? "VM ready" : "Last statement failed",
        result === 0 ? null : "error",
      );
    } catch (e) {
      appendOutput(entry, String(e?.message || e), "err");
      setVmStatus(entry, "VM error", "error");
    } finally {
      entry.vmBusy = false;
    }
  }

  return { show, hide, isVisible, openFile, onQuit };
}
