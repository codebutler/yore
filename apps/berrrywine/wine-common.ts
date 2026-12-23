// wine-common.ts — pure, DOM-free helpers + shared types for the Wine app's
// worker runner (worker/guest-main.ts + wine-worker-shell.ts, issue #594) and
// its DOM-free lifecycle (index.ts). Everything here must stay importable under
// the no-DOM gate (webworker lib) AND the drivers unit (dom lib): structural
// types only, no DOM/worker globals at module load.

import type { GuestFs } from "./mirror.ts";
import type { WineDecorations } from "./settings.ts";
import type { EmulatedAccess } from "../../sdk/system/emulated.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { WineLaunchSetup } from "./worker/protocol.ts";

// ── Shared driver surface (formerly in wine-window.ts) ──────────────────────
// The runner's public types, kept DOM-free so both the worker driver
// (wine-worker-shell.ts, platform-capability-backed) and the app lifecycle (index.ts,
// no-DOM) can import them.

export interface WineBootInput {
  /** Guest-visible exe name, e.g. "calc.exe". */
  name: string;
  bytes: Uint8Array;
  /** The exe's YoreFS sibling files (rel path from the exe's folder → bytes),
   *  mapped into the guest as c:\<relpath> for data/DLL lookups. */
  siblings: Array<{ relPath: string; bytes: Uint8Array }>;
  /** Extra command line, e.g. "/s" for screensavers. */
  args?: string;
  /** GetVersion override some apps need (demo catalog's `winver`). */
  winver?: number;
  /** DLL basenames to force-load (beyond import-table detection). */
  dlls?: string[];
  /** Installer state and mounts a catalog program needs. */
  setup?: WineLaunchSetup;
  /** Writable YoreFS folder backing the guest C:\ — the program's own folder,
   *  when writable. Set → live write-through (guest writes/saves land here and
   *  persist, visible in Filer). Undefined → transient in-memory C:\ only
   *  (read-only locations, e.g. a mounted disc). */
  mirrorDir?: string;
  /** What the program may have (sdk/system/emulated.ts): "files", the whole
   *  file tree as Z:, the clipboard, the network and web links; "own", the
   *  program's folder and what the user pastes, copies, opens or saves. */
  access: EmulatedAccess;
  /** Whose registry and INI values it keeps. Left out: those the programs of
   *  the catalog share. */
  registry?: string;
}

export interface WineDriver {
  boot(input: WineBootInput): Promise<void>;
  /** Yore titlebar × on the primary window. Returns true when translated into
   *  a guest WM_CLOSE (window stays open until the guest closes); false when
   *  there's no live guest window and the Yore window should just close. */
  requestClose(): boolean;
  /** Resolves after the worker flushes its live files or its shutdown grace expires. */
  teardown(): Promise<void>;
  isRunning(): boolean;
}

export interface WineCallbacks {
  /** Boot-phase status line, shown in the standard progress dialog. */
  onStatus: (msg: string) => void;
  /** The first guest window appeared and adopted the primary window — index.ts
   *  closes the progress dialog and reveals this (until-now hidden) window. */
  onAdopted: () => void;
  /** Boot failed before a usable guest window — close progress, tear down the
   *  runner window, and surface `message` (alert). Optional for older callers. */
  onFailed?: (message: string) => void;
  setTitle: (title: string) => void;
  /** The primary yore-window element (set by index.ts right after mount). */
  getPrimaryWin: () => Window | null;
}

/** Sanitize a launch key into an ASCII token safe for the window `group`
 *  attribute (taskbar/CSS selectors). Same shape as Executor's instanceToken. */
export function wineInstanceToken(key: string): string {
  return key.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

export const VENDOR_BASE = "vendor/berrry-wine/";

// The classic scripts the guest worker loads, in the runtime's own dependency
// order (upstream index.html's WINE_RUNTIME_SCRIPTS, minus everything that is
// page chrome — the browser shell, touch/phone UI, media import, the lobby —
// or an optional backend pc does not vendor: guest threads, the recorder, and
// lib/app-profiles.js, whose per-program byte patches are exactly what pc
// never runs). region-map.generated.js must stay
// first: several libraries read its global at evaluation time.
// vendor/berrry-wine/fetch.sh's LIB_FILES vendors exactly these.
export const WORKER_RUNTIME_SCRIPTS = [
  "lib/region-map.generated.js",
  "lib/mem-utils.js",
  "lib/dib.js",
  "lib/gdi-surface.js",
  "lib/surface.js",
  "lib/resources-icon.js",
  "lib/renderer-input.js",
  "lib/presentation-filter.js",
  "lib/renderer.js",
  "lib/dll-registry.js",
  "lib/byte-provider.js",
  "lib/app-files.js",
  "lib/pe.js",
  "lib/process-boot.js",
  "lib/ne-load-error.js",
  "lib/ne-image.js",
  "lib/ne-invoke.js",
  "lib/ne-lifecycle.js",
  "lib/ne-sources.js",
  "lib/ne-guest-bridge.js",
  "lib/dll-loader.js",
  "lib/storage.js",
  "lib/filesystem.js",
  "lib/font-substitutions.js",
  // TinySynth (fetch.sh's VENDOR_LIB_FILES): the General MIDI synthesizer
  // MIDI output plays through. It defines a global the engine looks up when
  // a program opens a MIDI device, through the worker's AudioContext proxy.
  "lib/vendor/webaudio-tinysynth.js",
  "lib/host-audio.js",
  "lib/host-window.js",
  // The GPU stream (Direct3D, OpenGL, Glide): the guest's frontend, and the
  // shared render Worker host.js spawns from lib/d3d-render-worker.js.
  "lib/gpu-backend.js",
  "lib/gpu-stream.generated.js",
  "lib/gpu-stream.js",
  "lib/gpu-stream-doorbell.js",
  "lib/d3d9-shader.js",
  "lib/d3d-shader-ir.js",
  "lib/render-clear.js",
  "lib/d3d-command-stream.js",
  "lib/render-worker.js",
  "lib/d3d-geometry-batches.js",
  "lib/d3d9-software-backend.js",
  "lib/gpu-stream-webgl.js",
  "lib/gpu-stream-software.js",
  "lib/gpu-stream-host.js",
  "lib/d3dim-host.js",
  "lib/gl-command-stream.js",
  "lib/worker-imports.js",
  "lib/vfs-seed.js",
  "lib/shared-heap.js",
  "lib/host-imports.js",
  "lib/thread-manager.js",
  "host.js",
];

// Managed mode keeps a fixed guest screen (windows are cropped + re-hosted, so
// the guest's own coordinate space is invisible). Native mode instead makes the
// guest screen == the real Yore desktop so window coordinates ARE Yore-desktop
// coordinates.
export const GUEST_W = 640;
export const GUEST_H = 480;

export const WM_CLOSE = 0x0010;
export const WM_SYSCOMMAND = 0x0112;
export const SC_RESTORE = 0xf120;
const WS_CAPTION = 0x00c00000;
const WS_BORDER = 0x00800000;

// ── Guest cursor → Yore cursor theme token ──────────────────────────────────
// The guest's WM_SETCURSOR flow (defwndproc maps HT codes to IDC_SIZE* over
// the resize borders, apps SetCursor their own stock cursors) lands on the
// `set_cursor` host import with an IDC handle. Both drivers override that
// import (the vendored one writes to a canvas that's detached on main /
// offscreen in the worker — dead either way) and translate the handle to one
// of Yore's cursor THEME TOKENS (sdk/platform/renderer/cursor-set.js, `--cursor-<token>`), so guest
// cursors — including the frame resize arrows — render as the pixelart set,
// not bare browser cursors. Low 16 bits of the handle = the IDC resource id.
const IDC_CURSOR_TOKENS: Record<number, string> = {
  0x7f00: "default", // IDC_ARROW
  0x7f01: "text", // IDC_IBEAM
  0x7f02: "wait", // IDC_WAIT
  0x7f03: "crosshair", // IDC_CROSS
  0x7f04: "crosshair", // IDC_UPARROW → closest themed match
  0x7f82: "nwse-resize", // IDC_SIZENWSE
  0x7f83: "nesw-resize", // IDC_SIZENESW
  0x7f84: "ew-resize", // IDC_SIZEWE
  0x7f85: "ns-resize", // IDC_SIZENS
  0x7f86: "move", // IDC_SIZEALL
  0x7f88: "not-allowed", // IDC_NO
  0x7f89: "pointer", // IDC_HAND
  0x7f8a: "progress", // IDC_APPSTARTING
  0x7f8b: "help", // IDC_HELP
};

/** Every token cursorTokenForHandle can emit — the shell validates worker-sent
 *  cursor names against this before touching the DOM (the worker runs guest
 *  code; never let it inject arbitrary style text). */
export const CURSOR_TOKENS: ReadonlySet<string> = new Set(Object.values(IDC_CURSOR_TOKENS));

/** Map a guest cursor handle (load_cursor's `0x60000 | IDC id`, or a WAT
 *  stock-handle like 0x67F84) to a Yore cursor theme token. Unknown / custom
 *  cursor handles fall back to the arrow. */
export function cursorTokenForHandle(hcur: number): string {
  return IDC_CURSOR_TOKENS[hcur & 0xffff] ?? "default";
}

// ── Structural types for the vendored classic-script globals ──────────────
// (The slices both drivers touch; each side declares its own richer local
// types where it needs more.)

export interface WineExports {
  get_staging(): number;
  load_pe(len: number): number;
  init_dx_com_thunks?(): void;
  set_exe_name?(ptr: number, len: number): void;
  set_extra_cmdline?(ptr: number, len: number): void;
  set_winver?(ver: number): void;
  /** Returns 1 when queued, 0 when the 64-slot post queue was full (DROPPED). */
  post_message_q?(hwnd: number, msg: number, wParam: number, lParam: number): number;
  /** Current depth of the 64-slot post queue (debug/backpressure visibility). */
  get_post_queue_count?(): number;
  /** Deepest visible child window containing screen point (0 = none). */
  wnd_child_from_point_deep?(parent: number, sx: number, sy: number): number;
  /** Control class of hwnd: 1=Button, 2=Edit, 3=Static, 0=not a control. */
  ctrl_get_class?(hwnd: number): number;
  menu_open_hwnd?(): number;
  menu_open_top?(): number;
  menu_open_hover?(): number;
  /** Hit-test an open dropdown at a guest-desktop point; updates hover index. */
  menu_hover_from_point?(sx: number, sy: number): number;
  menu_bar_item_x?(hwnd: number, top: number): number;
  menu_paint_dropdown?(hwnd: number, top: number, x: number, y: number, hover: number): void;
  menu_dropdown_height?(hwnd: number, top: number): number;
  wnd_top_level?(hwnd: number): number;
  /** The guest window with keyboard focus (0 if none). */
  get_focus_hwnd?(): number;
  opendlg_refresh_listbox?(dlgHwnd: number): void;
  hittest_sync?(hwnd: number, x: number, y: number): number;
  get_capture_hwnd?(): number;
  get_caret_visible?(): number;
  get_caret_hwnd?(): number;
  // Clipboard bridge (patches/clipboard-exports.patch). The system EDIT control
  // keeps one in-guest plaintext buffer shared by Ctrl+C/X/V and the
  // WM_COPY/WM_CUT/WM_PASTE the Edit menu sends; these read/replace it so Yore can
  // mirror it to sdk/system/clipboard.ts. Optional — a runtime re-vendored without the
  // patch simply disables the bridge.
  get_clipboard_ptr?: () => number;
  get_clipboard_len?: () => number;
  set_clipboard?: (ptr: number, len: number) => void;
  guest_alloc?: (size: number) => number;
  get_image_base?: () => number;
  get_guest_base?: () => number;
  /** Turn USER trace categories on (1 = non-client/system commands, 2 = menus). */
  set_user_trace?(mask: number): void;
  /** The icon Win98's taskbar would show for a window (small, big, class), 0 if none drawable. */
  window_shell_icon?(hwnd: number): number;
  /** Rasterize an HICON to size×size straight RGBA at wasm address `dst`; 0 on failure. */
  icon_rasterize_rgba?(hIcon: number, size: number, dst: number): number;
}

/** HTCLIENT — do_nchittest's "inside the client area" answer. */
export const HTCLIENT = 1;

// Hover cursors are computed HOST-SIDE, not via the guest. The guest's
// WM_SETCURSOR round-trip can't do this job: the message rides the guest's
// 64-slot post queue (laggy under an interpreted-x86 pump, silently dropped
// when full), and the WAT never routes WM_SETCURSOR to child controls at all
// — so an EDIT's I-beam never fired and border resize cursors raced host
// resets. Yore IS the window manager: it already hit-tests every move
// (hittest_sync) and can resolve the control under the pointer
// (wnd_child_from_point_deep + ctrl_get_class), so it applies the Win98
// class cursor directly — instant, raceless. The guest's own SetCursor
// (Reversi's cross, an app hourglass) still arrives via the set_cursor host
// import and OVERRIDES the hover cursor until the pointer moves to a region
// with a different hover cursor.

/** ctrl_get_class code for EDIT controls (1=Button, 2=Edit, 3=Static). */
export const CTRL_CLASS_EDIT = 2;

// ── Clipboard bridge helpers (pure) ─────────────────────────────────────────
// The guest EDIT control stores newlines as bare LF (Enter → 0x0A; see
// 09c3-controls.wat), which matches the host clipboard — so bytes cross as
// Latin-1 with only a defensive CR/CRLF→LF pass on inbound host text.

/** Collapse CRLF and lone CR to LF (the guest EDIT control's newline). */
export function normalizeNewlines(s: string): string {
  return s.replace(/\r\n?/g, "\n");
}

/** Decode a guest clipboard byte range as Latin-1 (1 byte = 1 codepoint). */
export function latin1Decode(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** Encode text to Latin-1 bytes (non-Latin-1 codepoints truncate to low 8
 *  bits — v1 is ASCII-clean, matching the Executor Scrap bridge). */
export function latin1Encode(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** One tick of the bidirectional clipboard sync. `guest`/`host` are the current
 *  guest-buffer and Yore-clipboard texts (both LF-normalized); `lastSynced` is the
 *  text both sides last agreed on. A non-empty guest change wins (a copy just
 *  happened in the guest); otherwise a host change flows in. Returning the text
 *  the caller should propagate keeps the memory/DOM glue out of the decision. */
export function decideClipboardSync(
  guest: string,
  host: string,
  lastSynced: string,
): { dir: "toHost" | "toGuest" | "none"; text: string } {
  if (guest !== lastSynced && guest !== "") return { dir: "toHost", text: guest };
  if (host !== lastSynced) return { dir: "toGuest", text: host };
  return { dir: "none", text: lastSynced };
}

// HT code → sizing token (defwndproc's own WM_SETCURSOR mapping):
// HTLEFT/HTRIGHT=10/11, HTTOP/HTBOTTOM=12/15, HTTOPLEFT/HTBOTTOMRIGHT=13/17,
// HTTOPRIGHT/HTBOTTOMLEFT=14/16. Every other non-client hit (caption, menu,
// sysbuttons, border of a non-resizable window) shows the arrow.
const HT_RESIZE_TOKENS: Record<number, string> = {
  10: "ew-resize",
  11: "ew-resize",
  12: "ns-resize",
  15: "ns-resize",
  13: "nwse-resize",
  17: "nwse-resize",
  14: "nesw-resize",
  16: "nesw-resize",
};

/** The Win98 class cursor for a hover position: sizing arrows on resize
 *  borders, I-beam over EDIT controls, arrow everywhere else. */
export function hoverCursorToken(hit: number, ctrlClass: number): string {
  if (hit === HTCLIENT) return ctrlClass === CTRL_CLASS_EDIT ? "text" : "default";
  return HT_RESIZE_TOKENS[hit] ?? "default";
}

/** Frame-sizing tokens — a guest set_cursor carrying one of these while the
 *  pointer is in the client area is a stale border WM_SETCURSOR echo still
 *  draining from the guest queue, not an app choice; the drivers ignore it. */
export function isResizeToken(token: string): boolean {
  return token.endsWith("-resize");
}

/** The slice of a WineAssembly instance the exe/sibling loaders touch. */
export interface WineExeHost {
  instance: { exports: WineExports } | null;
  memory: { buffer: ArrayBufferLike } | null;
  hostCtx?: { vfs?: GuestFs; lastUnimplemented?: string };
  _exeBytes?: Uint8Array;
  _exeName?: string;
  _exeUrl?: string;
}

// ── Guest window geometry ──────────────────────────────────────────────────

/** The crop of the guest back-canvas a view shows.
 *    managed — everything EXCEPT the caption band and outer resize border (the
 *      region real Wine leaves to the app when the host WM owns the frame; the
 *      menu bar stays). Matches `_computeClientRect`'s fallback metrics (3px
 *      frame, 19px caption, 4px bottom band).
 *    native  — the WHOLE window (caption + border included): the guest's own
 *      Win98 decoration IS the frame, shown in a chromeless Yore window. */
export function contentCrop(
  win: { style: number; w: number; h: number },
  mode: WineDecorations,
): { x: number; y: number; w: number; h: number } {
  if (mode === "native") {
    return { x: 0, y: 0, w: Math.max(1, win.w), h: Math.max(1, win.h) };
  }
  const style = win.style >>> 0;
  const hasCaption = (style & WS_CAPTION) === WS_CAPTION;
  const hasBorder = hasCaption || !!(style & WS_BORDER);
  const bw = hasBorder ? 3 : 0;
  const top = bw + (hasCaption ? 19 : 0);
  const bot = hasBorder ? 4 : 0;
  return {
    x: bw,
    y: top,
    w: Math.max(1, win.w - bw * 2),
    h: Math.max(1, win.h - top - bot),
  };
}

// ── Failure narration ──────────────────────────────────────────────────────

/** Turn the interpreter's raw crash line — "ERROR: <msg> @ EIP=0x… yield=N
 *  [unimplemented: X]" — into a human-readable one sentence. */
export function cleanErrorLine(line: string): string {
  const base = /^ERROR:\s*(.*?)\s*@ EIP=/.exec(line)?.[1] ?? line.replace(/^ERROR:\s*/, "");
  const unimpl = /\[unimplemented:\s*([^\]]+)\]/.exec(line)?.[1];
  if (unimpl) return `${base || "The program crashed"} (unimplemented Windows API: ${unimpl}).`;
  return base || "The program crashed at startup.";
}

/** The guest called a Win32 entry point the interpreter doesn't implement: the
 *  vendored runtime dumps registers + a stack trace to the console and then
 *  traps (`unreachable`), which kills the guest outright. With devtools closed —
 *  i.e. for every real user — that is indistinguishable from a hang, and gives no
 *  hint that the cause is a MISSING FEATURE rather than a broken program. So the
 *  shell shows this sentence in a real dialog (issue #797), which also makes the
 *  whole bug class self-reporting: every user who hits one can name the API.
 *
 *  `api` is the import name the runtime read, or empty/"(null/ordinal)" for an
 *  import that came in by ordinal (no name in the PE at all). */
export function unimplementedApiMessage(exeName: string, api: string): string {
  const name = (api || "").trim();
  const named = name && name !== "(null/ordinal)" && !name.startsWith("(ordinal");
  const what = named
    ? `a Windows function Berrrywine doesn’t implement yet:\n\n${name}`
    : `a Windows function Berrrywine doesn’t implement yet — imported by ordinal, so the program doesn’t name it${name ? ` (${name})` : ""}.`;
  return (
    `${exeName} stopped: it called ${what}\n\n` +
    `Please report it at github.com/codebutler/pc/issues — the browser console has the full register dump.`
  );
}

// ── Exe / guest-VFS loading ────────────────────────────────────────────────

/** Put the exe image on the guest C:\ as both c:\app.exe and c:\<name> (the
 *  paths GetModuleFileName and a program re-reading its own image look for).
 *  host.js's loadExe then maps it from the bytes it is handed. */
export function seedExeImage(wine: WineExeHost, bytes: Uint8Array, name: string): void {
  const vfs = wine.hostCtx?.vfs;
  if (!vfs) return;
  vfs.files.set("c:\\app.exe", { data: bytes, attrs: 0x20 });
  vfs.files.set("c:\\" + name.toLowerCase(), { data: bytes, attrs: 0x20 });
}

/** Map the exe's YoreFS sibling files into the guest C:\ (lowercased backslash
 *  paths, parent dirs registered so GetFileAttributes(dir) sees a directory —
 *  mirrors host.js loadFiles()). */
export function importSiblings(
  wine: WineExeHost,
  siblings: Array<{ relPath: string; bytes: Uint8Array }>,
): void {
  const vfs = wine.hostCtx?.vfs;
  if (!vfs) return;
  for (const { relPath, bytes } of siblings) {
    const p = "c:\\" + relPath.replace(/\//g, "\\").toLowerCase();
    vfs.files.set(p, { data: bytes, attrs: 0x20 });
    let d = p;
    for (;;) {
      const i = d.lastIndexOf("\\");
      if (i <= 2) break;
      d = d.slice(0, i);
      vfs.dirs.add(d);
    }
  }
}

// ── DLL resolution ─────────────────────────────────────────────────────────

/** Non-system DLLs that must be supplied as real files (the interpreter
 *  implements the Win32 core — kernel32/user32/gdi32/… — natively, but these
 *  are ordinary libraries a program ships or expects alongside it). Used only
 *  to name a missing dependency in the failure alert. */
export const NEEDS_DLL_FILE = new Set([
  "msvcrt.dll",
  "mfc42.dll",
  "mfc42u.dll",
  "msvcp60.dll",
  "oleaut32.dll",
  "d3drm.dll",
  "cards.dll",
]);

/** The VC6 / MFC 4.2 usermode runtime DLLs vendored under vendor/wine-runtime
 *  (see its SOURCE.md). Served as a fallback when a program imports one but its
 *  file isn't sitting next to the exe — so MFC/CRT apps (mspaint, wordpad, …)
 *  run without the user hand-placing DLLs. Basenames are lowercase. */
export const BUNDLED_RUNTIME_DLLS = new Set([
  "mfc42.dll",
  "mfc42u.dll",
  "msvcp60.dll",
  "msvcrt.dll",
  "msvcirt.dll",
  "oleaut32.dll",
  "olepro32.dll",
  "comcat.dll",
  "asycfilt.dll",
]);

/** Fetch one bundled runtime DLL from `base` (absolute or page-relative URL of
 *  vendor/wine-runtime/, trailing slash). Null when absent/unreachable. */
export async function loadBundledRuntimeDll(
  base: string,
  name: string,
): Promise<Uint8Array | null> {
  try {
    const resp = await fetch(base + name);
    if (!resp.ok) return null;
    return new Uint8Array(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

/** Resolve the full DLL set: start from the exe's imports + the caller's
 *  list, and pull each one's bytes from a sibling file or — as a fallback —
 *  the bundled VC6/MFC4.2 runtime. Recurse through each resolved DLL's own
 *  imports so a program that ships none of the runtime still links
 *  mfc42 → msvcrt/msvcp60/oleaut32. System DLLs the interpreter implements
 *  natively resolve to nothing and are skipped. */
export async function resolveDllSet(opts: {
  wanted: Set<string>;
  byBase: Map<string, Uint8Array>;
  detect: (bytes: Uint8Array) => string[] | null | undefined;
  runtimeDllBase: string;
  /** The engine's own policy (lib/dll-registry.js isBuiltinOnlyDll): a
   *  system DLL it implements itself, never mapped from a file even when a
   *  program ships one beside it (Hexen II's opengl32.dll). */
  builtinOnly?: (name: string) => boolean;
  /** Names the caller asked for by name (a catalog's `dlls`): always mapped. */
  seeds?: ReadonlySet<string>;
  /** When given, an imported DLL that is not a seed is mapped only when this
   *  says so (lib/dll-registry.js isLoadableDll). */
  loadable?: (name: string) => boolean;
}): Promise<Map<string, Uint8Array>> {
  const resolved = new Map<string, Uint8Array>();
  const queue = Array.from(opts.wanted);
  while (queue.length) {
    // This private dense queue is nonempty here; read its head before
    // removing it so the existing length proof also covers the value's type.
    const name = queue[0];
    queue.shift();
    if (name === undefined) throw new Error("Runtime DLL queue contains an empty slot");
    if (resolved.has(name)) continue;
    if (opts.builtinOnly?.(name)) continue;
    if (opts.loadable && !opts.seeds?.has(name) && !opts.loadable(name)) continue;
    const bytes =
      opts.byBase.get(name) ??
      (BUNDLED_RUNTIME_DLLS.has(name)
        ? await loadBundledRuntimeDll(opts.runtimeDllBase, name)
        : null);
    if (!bytes) continue;
    resolved.set(name, bytes);
    try {
      for (const dep of opts.detect(bytes) || []) {
        const d = dep.toLowerCase();
        if (!resolved.has(d)) queue.push(d);
      }
    } catch {
      /* best-effort dependency scan */
    }
  }
  return resolved;
}

/** Order a resolved DLL set so every dependency precedes its dependents (mfc42
 *  imports msvcrt/msvcp60/oleaut32) — DFS topological sort over each DLL's own
 *  import table, restricted to DLLs actually in the set. Cycles are broken by
 *  the `visiting` guard. */
export function orderDllsByDeps(
  resolved: Map<string, Uint8Array>,
  detect: (bytes: Uint8Array) => string[] | null | undefined,
): Array<{ name: string; bytes: Uint8Array }> {
  const order: Array<{ name: string; bytes: Uint8Array }> = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    if (done.has(name) || visiting.has(name)) return;
    const bytes = resolved.get(name);
    if (!bytes) return;
    visiting.add(name);
    try {
      for (const dep of detect(bytes) || []) {
        const d = dep.toLowerCase();
        if (resolved.has(d)) visit(d);
      }
    } catch {
      /* best-effort dependency scan */
    }
    visiting.delete(name);
    done.add(name);
    order.push({ name, bytes });
  };
  for (const name of resolved.keys()) visit(name);
  return order;
}
