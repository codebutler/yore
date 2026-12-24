// protocol.ts — the frozen message contract between the wine worker shell
// (wine-worker-shell.ts, main thread) and the guest worker (guest-worker.js +
// guest-main.ts), issue #594. The whole interpreter stack — wasm run loop,
// renderer, managed compositor, input handling, guest VFS — lives in ONE
// dedicated worker; the main thread is a thin shell that owns the Yore windows,
// transfers their canvases (transferControlToOffscreen), forwards input, and
// watchdogs the worker's heartbeat.
//
// Pure types + constants only: this module is imported by BOTH sides (dom lib
// on main, webworker lib in the worker) and by bun tests — keep it free of
// runtime code and DOM-only types (OffscreenCanvas exists in both libs).

import type { WineIniValue, WineRegistryValue } from "../catalog.ts";
import type { UplinkEvent, UplinkRequest } from "./uplink.ts";

export type WineRunMode = "managed" | "native";

/** Worker posts a heartbeat on this cadence while the run loop is alive. */
export const HEARTBEAT_MS = 500;
/** Main declares the guest unresponsive after this long without a beat.
 *  8s (was 4s): PuTTY's first terminal paint under software GL can stall a
 *  single host GDI call past the old budget even with sliced run(); false
 *  "not responding" prompts were worse than a slightly slower hang detect. */
export const WATCHDOG_TIMEOUT_MS = 8000;
/** How long a program that is being closed may say nothing before terminate(). */
export const SHUTDOWN_GRACE_MS = 1500;
/** How long it may go on saving its files while it is being closed. */
export const LAST_SAVES_MS = 30_000;

export interface BootSibling {
  relPath: string;
  bytes: Uint8Array;
}

// ── Audio bridge ops (worker → main) ───────────────────────────────────────
// The worker runs the vendored WebAudio code (voices, MIDI oscillator synth,
// beeps) against a PROXY node graph (worker/audio.ts); each proxy mutation
// serializes to one of these ops, applied to the real AudioContext on main
// (routed through Yore's master gain so volume/mute apply). Node ids are
// worker-allocated ints; target 0 is the driver's master gain.

export type AudioNodeKind = "gain" | "osc" | "src" | "pan" | "convolver" | "compressor";
export type AudioParamName = "gain" | "frequency" | "detune" | "pan" | "playbackRate";
export type AudioParamMethod =
  | "value"
  | "setValueAtTime"
  | "linearRampToValueAtTime"
  | "exponentialRampToValueAtTime"
  | "setTargetAtTime"
  | "cancelScheduledValues";

export type AudioOp =
  | { op: "node"; id: number; kind: AudioNodeKind }
  | { op: "buffer"; id: number; rate: number; channels: Float32Array<ArrayBuffer>[] }
  | { op: "srcbuf"; id: number; buf: number }
  /** A convolver's impulse response. */
  | { op: "convbuf"; id: number; buf: number }
  /** createPeriodicWave(real, imag), kept under `id` for osc-wave. */
  | { op: "wave"; id: number; real: Float32Array<ArrayBuffer>; imag: Float32Array<ArrayBuffer> }
  | { op: "osc-wave"; id: number; wave: number }
  | { op: "prop"; id: number; prop: "type" | "loop"; value: string | boolean }
  | { op: "param"; id: number; param: AudioParamName; method: AudioParamMethod; args: number[] }
  | { op: "connect"; id: number; target: number }
  /** Connect a node to another node's AudioParam (modulation). */
  | { op: "connect-param"; id: number; target: number; param: AudioParamName }
  /** Disconnect all outputs, or only those to `target` (its `param` if given). */
  | { op: "disconnect"; id: number; target?: number; param?: AudioParamName }
  | { op: "start"; id: number; when: number | null }
  | { op: "stop"; id: number; when: number | null }
  | { op: "watch-ended"; id: number }
  /** The worker dropped its last reference to node or buffer `id`. */
  | { op: "release"; id: number }
  | { op: "resume" };

// ── main → worker ──────────────────────────────────────────────────────────

/** A catalog file the engine mounts itself, beyond its place at c:\<rel>:
 *  every alias it is installed at, and an image it decodes for the program. */
export interface WineMount {
  /** Its path in the program folder (= a BootSibling relPath). */
  rel: string;
  /** Every guest path, "c:\\…" (its own one included). */
  guestPaths: string[];
  decodeImage?: boolean;
}

/** What a program's installer would have left on the machine, applied
 *  before the program starts (catalog launches; a plain Open… has none). */
export interface WineLaunchSetup {
  mounts?: WineMount[];
  registry?: WineRegistryValue[];
  /** A storage.js registry export the media's installer wrote. */
  registryStore?: Record<string, string>;
  ini?: WineIniValue[];
  environment?: Record<string, string>;
  /** Win16 modules an NE program links beside its own. */
  win16Modules?: string[];
  desktopColorDepth?: 8;
  ansiCodePage?: number;
  /** Map an imported DLL from the program's folder only when the engine's
   *  registry lists it as loadable (lib/dll-registry.js), as berrry-wine's own
   *  boot does; the engine's handlers answer the rest. The catalog's
   *  programs were set up for that rule. Without it every sibling DLL an
   *  import names is mapped, which a program opened from the user's own
   *  files expects. */
  registryDlls?: boolean;
}

export interface BootMessage {
  type: "boot";
  /** Guest-visible exe name, e.g. "mspaint.exe". */
  name: string;
  bytes: Uint8Array;
  siblings: BootSibling[];
  args?: string;
  winver?: number;
  dlls?: string[];
  setup?: WineLaunchSetup;
  /** Write guest C:\ mutations straight through to YoreFS (the exe's folder
   *  is writable). Paired with `sab` — the write-through servicer's SAB. */
  mirror: boolean;
  /** #660: shared control/data buffer the worker's C:\ SyncVfsClient blocks on
   *  for synchronous write-through; the shell services each request against the
   *  async VFS. Absent for a read-only exe location (transient C:\, no persist).
   *  Shared by structured clone (a SharedArrayBuffer isn't transferable). */
  sab?: SharedArrayBuffer;
  /** #660: the Z:\ (host) drive's SAB — a live window onto the user's home folder
   *  at its VFS path (browse the host from inside Windows apps). Absent for a
   *  program that has only its own folder. The worker's Z: client
   *  lists/reads/writes it; the shell services it against the VFS with nothing
   *  but that folder in it. */
  hostSab?: SharedArrayBuffer;
  mode: WineRunMode;
  /** This machine's name as Yore knows it (net-fs identity) — what the guest's
   *  GetComputerName / gethostname() report. Absent ⇒ "pc". */
  hostname?: string;
  /** Guest screen size (fixed 640×480 managed; the Yore desktop in native). */
  screen: { w: number; h: number };
  /** Session-cached compiled interpreter module; null on the first boot —
   *  the worker then compiles the WAT itself and posts `compiled` back. */
  wasmModule: WebAssembly.Module | null;
  /** Pre-fetched src/api_table.json (session-cached on main). */
  apiTable: unknown;
  /** Snapshot of localStorage "reg:*" / "ini:*" keys — seeds the worker-local
   *  registry store; writes stream back via storage-set. */
  storageSeed: Record<string, string>;
  /** Absolute URL base of vendor/berrry-wine/ (trailing slash). */
  vendorBase: string;
  /** Absolute URL base of vendor/wine-runtime/ (bundled DLL fallback). */
  runtimeDllBase: string;
  /** Narrate the cursor pipeline to the console (settings.ts wineCursorDebug). */
  cursorDebug?: boolean;
  /** settings.ts wineKeyDebug: trace keyboard routing ([wine-keys]). */
  keyDebug?: boolean;
  /** settings.ts winePerfDebug: report guest blocks per second ([wine-perf]). */
  perfDebug?: boolean;
  /** Input-routing and USER trace categories (settings.ts wineUserTrace); 0 = off. */
  userTrace?: number;
  /** The dropdown-menu float surface (transferred). */
  dropdownCanvas: OffscreenCanvas;
  /** A compositing renderer needs completed dropdown frames reported. */
  dropdownDisplayPaced?: boolean;
  verbose?: boolean;
}

/** Reply to view-open: the Yore window's canvas, control transferred. */
export interface CanvasMessage {
  type: "canvas";
  hwnd: number;
  canvas: OffscreenCanvas;
  /** A compositing renderer shows this canvas, so every frame drawn to it must
   *  be committed back as `view-frame` (`CanvasWorkerTransfer.displayPaced`). */
  displayPaced?: boolean;
}

export type InputKind = "down" | "up" | "move" | "wheel" | "keydown" | "keyup" | "keypress";

/** One forwarded DOM input event. Pointer coords are canvas-local device px
 *  for the view/dropdown surface they landed on (`hwnd`; 0 = dropdown float),
 *  or absolute guest-desktop coords when `abs` (native mode, whose mapping is
 *  window-independent). The worker maps to guest coords and feeds the
 *  renderer's input queue; `down` also raises the guest window (host
 *  activation → guest activation) and applies Win32 modal blocking. */
export interface InputMessage {
  type: "input";
  hwnd: number;
  kind: InputKind;
  x?: number;
  y?: number;
  abs?: boolean;
  button?: number;
  deltaY?: number;
  vk?: number;
  ch?: number;
  /** Modifier state the browser reported with a key event. A modifier's own
   *  key-down can be missed (pressed before the window had focus, or by a
   *  driver that only sets the flags), and translation reads this state. */
  mods?: { shift: boolean; ctrl: boolean; alt: boolean };
  /** A "down" that is the second click of a double-click (DOM `detail >= 2`).
   *  The worker folds it into a WM_LBUTTONDBLCLK so listbox folder navigation
   *  (the Open/Save dialog) works in the worker runner, not just main-thread. */
  dbl?: boolean;
}

/** Yore titlebar × — ask the guest window to close (WM_CLOSE). */
export interface CloseRequestMessage {
  type: "close-request";
  hwnd: number;
}

/** Native mode: the Yore desktop resized — the guest screen follows. */
export interface ScreenResizeMessage {
  type: "screen-resize";
  w: number;
  h: number;
}

/** The user restored the (minimized) Yore window from the taskbar — ask the
 *  guest to un-minimize its window (WM_SYSCOMMAND / SC_RESTORE) so it paints
 *  again. Without this the guest window stays hidden and the restored Yore
 *  window shows a dead frame. */
export interface RestoreRequestMessage {
  type: "restore-request";
  hwnd: number;
}

/** Graceful teardown: stop the loop, flush the mirror, reply shutdown-done. */
export interface ShutdownMessage {
  type: "shutdown";
}

/** TEST ONLY: spin forever inside the worker — proves the freeze watchdog
 *  end-to-end without needing a wedging guest program. */
/** Yore's clipboard changed — worker installs it into the guest EDIT buffer so a
 *  Ctrl+V / Edit▸Paste inside the guest yields the host text. */
export interface ClipboardHostMessage {
  type: "clipboard-host";
  text: string;
}

/** Something in the folder that is C:\ was changed on the desktop, by the program
 *  itself or by others. `rel`: where, "" for all of it. */
export interface FilesChangedMessage {
  type: "files-changed";
  rel: string;
}

export interface DebugHangMessage {
  type: "debug-hang";
}

/** Clock/state sync for the worker's audio proxy: pushed after every applied
 *  audio-ops batch and on a 1s cadence while audio is live, so the proxy's
 *  currentTime estimate (ctxTime + local elapsed) tracks the real context. */
export interface AudioTimeMessage {
  type: "audio-time";
  ctxTime: number;
  state: "running" | "suspended";
}

/** A watched node's real `onended` fired. */
export interface AudioEndedMessage {
  type: "audio-ended";
  node: number;
}

/** decodeAudioData finished on main. duration is 0 when !ok. */
export interface AudioDecodedMessage {
  type: "audio-decoded";
  id: number;
  ok: boolean;
  duration: number;
}

/** Reply to pick-file: the chosen Yore file's basename + bytes (both null on
 *  cancel). The worker writes it into the guest C:\ and refreshes the guest
 *  Open dialog's listbox. */
export interface PickedFileMessage {
  type: "picked-file";
  reqId: number;
  name: string | null;
  bytes: Uint8Array | null;
}

/** Main→worker: what happened to an uplink stream the worker opened (see
 *  worker/uplink.ts) — connected, bytes arrived, the far end closed, or the
 *  connect/stream failed. */
export type UplinkEventMessage = UplinkEvent;

/** Main→worker: the Wine instance's Yore window group gained/lost host focus
 *  (another Yore app is active). Guest NC paint uses this so Win98 titlebars
 *  unhilite — matching Executor's IN_SUSPEND/IN_RESUME. */
export interface HostFocusMessage {
  type: "host-focus";
  focused: boolean;
}

/** A click on one of the guest's notification-area icons, as the guest's
 * callback message would carry it: `msg` is the WM_* mouse message (lParam),
 * `x`/`y` the desktop point it happened at. */
export interface TrayMouseMessage {
  type: "tray-mouse";
  key: string;
  msg: number;
  x: number;
  y: number;
}

export type MainToWorker =
  | BootMessage
  | CanvasMessage
  | InputMessage
  | CloseRequestMessage
  | ScreenResizeMessage
  | RestoreRequestMessage
  | ShutdownMessage
  | DebugHangMessage
  | AudioTimeMessage
  | AudioEndedMessage
  | AudioDecodedMessage
  | ClipboardHostMessage
  | FilesChangedMessage
  | PickedFileMessage
  | UplinkEventMessage
  | HostFocusMessage
  | TrayMouseMessage;

// ── worker → main ──────────────────────────────────────────────────────────

/** Boot-progress line for the loading overlay. */
export interface StatusMessage {
  type: "status";
  text: string;
}

/** First-boot WAT compile finished — main caches the module for the session. */
export interface CompiledMessage {
  type: "compiled";
  module: WebAssembly.Module;
}

/** The run loop started — the shell arms the heartbeat watchdog. */
export interface RunningMessage {
  type: "running";
}

/** #660: a worker SyncVfsClient parked on Atomics.wait for an FS request — the
 *  shell services it against the async VFS and notifies back. `drive` selects
 *  which servicer's SAB has the pending request: "c" = the exe folder (C:\
 *  write-through), "z" = the Z:\ live drive. Absent ⇒ "c". */
export interface GoMessage {
  type: "go";
  drive?: "c" | "z";
}

export interface HeartbeatMessage {
  type: "heartbeat";
}

/** A guest top-level window appeared: mount a Yore window (or adopt the boot
 *  panel when `primary`), create a w×h canvas, transfer it back (`canvas`).
 *  x/y are guest-desktop coords (used by native mode positioning). */
export interface ViewOpenMessage {
  type: "view-open";
  hwnd: number;
  primary: boolean;
  /** The guest top-level that owns this one (0 = unowned). Win32 keeps an
   *  owned window above its owner, so a modal dialog cannot be covered by the
   *  window it belongs to; the shell mirrors this as Yore window ownership. */
  owner: number;
  w: number;
  h: number;
  x: number;
  y: number;
  title: string;
}

/** The view's content crop changed size — the worker already resized the
 *  transferred canvas bitmap; main updates CSS size + refits the Yore window. */
export interface ViewGeomMessage {
  type: "view-geom";
  hwnd: number;
  w: number;
  h: number;
}

export interface ViewTitleMessage {
  type: "view-title";
  hwnd: number;
  title: string;
}

/** The guest window's own icon changed (WM_SETICON, or first seen): 16×16
 *  straight RGBA for its taskbar button, or null for none (the app's glyph). */
export interface ViewIconMessage {
  type: "view-icon";
  hwnd: number;
  width: number;
  height: number;
  rgba: ArrayBuffer | null;
}

/** Native mode: guest window moved (program move, caption drag) — main moves
 *  the Yore window to these guest==desktop coords. */
export interface ViewPositionMessage {
  type: "view-position";
  hwnd: number;
  x: number;
  y: number;
}

/** The guest window is gone — close its Yore window (primary only when the
 *  program exited; the app session owns the primary frame). */
export interface ViewCloseMessage {
  type: "view-close";
  hwnd: number;
}

/** Primary guest window was destroyed while a sibling still lives (PuTTY
 *  config → terminal). Rebind the primary shell view to `to` and drop any
 *  secondary view that was tracking it. */
export interface ViewRebindMessage {
  type: "view-rebind";
  from: number;
  to: number;
}

/** The worker drew into a view's canvas this turn — the surface commit a
 *  compositing renderer needs to resample the window. Sent only for canvases
 *  attached with `displayPaced`. */
export interface ViewFrameMessage {
  type: "view-frame";
  hwnd: number;
}

export interface DropdownFrameMessage {
  type: "dropdown-frame";
}

/** The guest minimized its window (WM_SYSCOMMAND / SC_MINIMIZE) — minimize the
 *  Yore window to the taskbar instead of destroying/freezing it. The view stays
 *  alive; a taskbar restore round-trips back as restore-request. */
export interface ViewMinimizeMessage {
  type: "view-minimize";
  hwnd: number;
}

/** The guest window is no longer minimized (restored by the program or in
 *  response to a restore-request) — un-minimize the Yore window so it paints. */
export interface ViewRestoreMessage {
  type: "view-restore";
  hwnd: number;
}

/** The guest top-level window that owns the keyboard changed (the one
 *  holding keyboard focus, else the frontmost): a dialog opened or closed.
 *  The shell moves keyboard focus to that view's canvas while this program's
 *  windows are the active ones. 0 when there is none. */
export interface ViewKeyboardMessage {
  type: "view-keyboard";
  hwnd: number;
}

/** The primary view's guest window is gone and the program has no other
 *  visible top-level window, but it is still running from the notification
 *  area (it has a Shell_NotifyIcon icon): hide the primary Yore window rather than leave
 *  the dead window's last frame on screen. The next window the program shows
 *  is rebound onto the primary view (view-rebind), which shows it again. */
export interface ViewHideMessage {
  type: "view-hide";
  hwnd: number;
}

/** The guest set the mouse cursor (WM_SETCURSOR / SetCursor): `name` is a Yore
 *  cursor theme token from wine-common.ts's cursorTokenForHandle (the shell
 *  re-validates against CURSOR_TOKENS before styling — worker messages are
 *  guest-driven). Applied to every view canvas: Win32 has one screen cursor,
 *  and only the canvas under the pointer can be showing it anyway. */
export interface CursorMessage {
  type: "cursor";
  name: string;
}

/** Show/hide/position the dropdown-menu float. dx/dy are the dropdown
 *  anchor's offset from the OWNER view's canvas origin, in guest px — main
 *  maps through that canvas's client rect (its own device→css scale). The
 *  worker paints the dropdown into the transferred dropdownCanvas. */
export interface DropdownMessage {
  type: "dropdown";
  visible: boolean;
  ownerHwnd?: number;
  dx?: number;
  dy?: number;
  w?: number;
  h?: number;
}

/** Registry/INI write-through (value null = remove). Keys are validated
 *  main-side against the reg:/ini: prefixes. */
export interface StorageSetMessage {
  type: "storage-set";
  key: string;
  value: string | null;
}

/** ShellExecute of an http(s) link inside the guest. */
export interface OpenUrlMessage {
  type: "open-url";
  url: string;
}

/** A file on a guest drive, by the desktop's name for it: its "/"-separated path
 *  within the drive's folder. */
export interface UnsavedFile {
  drive: "c" | "z";
  path: string;
}

/** The program exited (cleanly or by crash). `reason` is the human-readable
 *  failure line (already cleaned worker-side); null for a clean exit.
 *  `sawWindow` = at least one guest window ever appeared. */
export interface ExitedMessage {
  type: "exited";
  /** The files whose last changes could not be written. */
  unsaved: UnsavedFile[];
  reason: string | null;
  sawWindow: boolean;
}

/** Boot failed before the program could run. */
export interface FatalMessage {
  type: "fatal";
  message: string;
}

/** The guest called a Win32 entry point the interpreter doesn't implement. The
 *  vendored runtime traps (`unreachable`) immediately after, so this is the last
 *  thing the guest ever says — and the ONLY place the API's name is known. The
 *  shell turns it into a dialog (issue #797); the console dump is untouched.
 *  `api` is empty for an ordinal import the PE never named. */
export interface UnimplementedMessage {
  type: "unimplemented";
  api: string;
}

export interface ShutdownDoneMessage {
  type: "shutdown-done";
  /** The files whose last changes could not be written. */
  unsaved: UnsavedFile[];
}

/** The guest EDIT clipboard changed (a copy happened in the guest) — main
 *  mirrors it to Yore's clipboard (sdk/system/clipboard.ts). */
export interface ClipboardCopyMessage {
  type: "clipboard-copy";
  text: string;
}

/** A microtask-batched run of audio proxy mutations (order-preserving; buffer
 *  channel data rides along as transferables). */
export interface AudioOpsMessage {
  type: "audio-ops";
  ops: AudioOp[];
}

/** decodeAudioData request — main decodes and replies audio-decoded. */
export interface AudioDecodeMessage {
  type: "audio-decode";
  id: number;
  bytes: Uint8Array;
}

/** The guest Open dialog's Upload button — main shows the Yore file picker and
 *  replies picked-file. */
export interface PickFileMessage {
  type: "pick-file";
  reqId: number;
}

/** The guest Save dialog's Download button — main asks for a Yore folder and
 *  writes the bytes there. Name is sanitized main-side. */
export interface FileDownloadMessage {
  type: "file-download";
  name: string;
  bytes: Uint8Array;
}

/** Worker→main: open / feed / close a stream leaving the guest's virtual LAN
 *  room (worker/uplink.ts). The shell opens it through Yore's network seam by
 *  name and answers with uplink-event. */
export type UplinkRequestMessage = UplinkRequest;

/** One guest notification-area icon (Shell_NotifyIcon). `rgba` is a
 * `width`×`height` straight-alpha image, or null when the guest has not given
 * the icon an HICON yet. */
export interface TrayIconState {
  key: string;
  tip: string;
  width: number;
  height: number;
  rgba: ArrayBuffer | null;
}

/** The guest's complete notification-area icon set, sent whenever it changes. */
export interface TrayIconsMessage {
  type: "tray-icons";
  icons: TrayIconState[];
}

export type WorkerToMain =
  | StatusMessage
  | CompiledMessage
  | RunningMessage
  | HeartbeatMessage
  | ViewOpenMessage
  | ViewGeomMessage
  | ViewTitleMessage
  | ViewIconMessage
  | ViewPositionMessage
  | ViewCloseMessage
  | ViewRebindMessage
  | ViewMinimizeMessage
  | ViewRestoreMessage
  | ViewKeyboardMessage
  | ViewHideMessage
  | ViewFrameMessage
  | DropdownFrameMessage
  | CursorMessage
  | DropdownMessage
  | GoMessage
  | StorageSetMessage
  | OpenUrlMessage
  | ExitedMessage
  | FatalMessage
  | UnimplementedMessage
  | ShutdownDoneMessage
  | ClipboardCopyMessage
  | AudioOpsMessage
  | AudioDecodeMessage
  | PickFileMessage
  | FileDownloadMessage
  | UplinkRequestMessage
  | TrayIconsMessage;
