# Terminal — design

Design for a *real* terminal in pc: a Ghostty-WASM visual emulator sitting on
top of a genuine tty/process substrate that runs commands as processes — real
`wasm32-wasi` programs (uutils coreutils) over the existing VFS from day one,
with only the irreducible shell intrinsics (`cd`, `export`, app-launch) staying
in JS. The explicit non-goal is a window that merely *looks* like a terminal —
and a secondary non-goal is reimplementing coreutils in JavaScript: `ls`/`cat`/
`cp` are the real uutils binaries, not toy JS stand-ins. The visible terminal
is the thin top of a layered stack (terminal ⟂ tty ⟂ kernel/process ⟂ shell)
where "running a command" and "running an app" are the same primitive: a
process.

**Layered on top of:** the registry's process/service model (`getProc`,
`registerService`, `listRunningProcesses`, Internals' Processes tab), the VFS
(`sdk/system/files/internal/`), `mountWindow` (`sdk/system/windows/mount.ts`), and the already-vendored
`@bjorn3/browser_wasi_shim` (`vendor/flite/flite.mjs`, proven by the Flite
voice running a real WASI CLI binary in-browser today).

> **Status & how to read this doc (kept current — last touched 2026-06).** This
> is the canonical terminal **design and implementation** record. **§1–22 are the
> original V1 design** (the JS-shell process supervisor + real-WASI uutils
> coreutils over the VFS); that substrate is **built and on `main`** — every
> `§X of docs/terminal.md` reference in `sdk/system/kernel/internal/`, `sdk/lib/sh/internal/`, `sdk/system/kernel/internal/tty/`, and
> `apps/terminal/` resolves here. **§23 is the living implementation log for
> Phase-3 "terminal breadth" (#91)**: `grep`/`sed`/`awk` as wasm (#94), the
> module-worker COEP fix (#95), and a real BusyBox **`ash`** (`sh.wasm`) via the
> `yore_spawn` host bridge (#102 — = option B of §10.0). Where §19's "Phase 3" and
> §21's "deferred" items have since shipped, **§23 is authoritative** over the
> original-design wording. **Keep §23 current as terminal work lands.** Deep build
> provenance lives in `vendor/coreutils/SOURCE.md`, `vendor/busybox/SOURCE.md`,
> and the `docs/terminal-sh-*-plan.md` working notes.

## Contents

1. [Goals & non-goals](#1-goals--non-goals)
2. [Context — what we already have](#2-context--what-we-already-have)
3. [Conceptual model](#3-conceptual-model)
4. [Architecture](#4-architecture)
5. [Module layout](#5-module-layout)
6. [Shared VT model and cell painters](#6-shared-vt-model-and-cell-painters)
7. [PTY + line discipline (`sdk/system/kernel/internal/tty/`)](#7-pty--line-discipline-sdksystemkernelinternaltty)
8. [Process model & the kernel service (`sdk/system/kernel/internal/`)](#8-process-model--the-kernel-service-sdksystemkernelinternal)
9. [The process contract & `spawn`](#9-the-process-contract--spawn)
10. [The shell](#10-the-shell)
11. [Shell intrinsics — the only JS commands](#11-shell-intrinsics--the-only-js-commands)
12. [App-launch host commands](#12-app-launch-host-commands)
13. [WASI host & the VFS⇄WASI-FS bridge](#13-wasi-host--the-vfswasi-fs-bridge)
14. [Real coreutils via uutils (Rust → wasm32-wasi)](#14-real-coreutils-via-uutils-rust--wasm32-wasi)
15. [Interactive WASI programs (folded into the v1 backing)](#15-interactive-wasi-programs-folded-into-the-v1-backing)
16. [The terminal app](#16-the-terminal-app)
17. [Lifecycle & cleanup](#17-lifecycle--cleanup)
18. [Testing strategy](#18-testing-strategy)
19. [Build order / phasing](#19-build-order--phasing)
20. [Open questions](#20-open-questions)
21. [Deferred / future](#21-deferred--future)
22. [Prior art & references](#22-prior-art--references)
23. [Phase 3 — terminal breadth: grep/sed/awk, the worker COEP fix & real ash (#91)](#23-phase-3--terminal-breadth-grepsedawk-the-worker-coep-fix--real-ash-91)

---

## 1. Goals & non-goals

### Goals

- **An actual terminal, not a fake.** The visible window is a VT emulator
  (Ghostty WASM) whose only contract is bytes-in / bytes-out. It has no
  knowledge of the shell, the VFS, or apps.
- **A genuine tty.** A pseudo-terminal (pty) pair with a line discipline:
  echo, canonical vs raw mode, signal-generating control chars
  (Ctrl-C → SIGINT, Ctrl-D → EOF, Ctrl-Z → SIGTSTP), and a window size that
  propagates on resize.
- **Processes as the universal primitive.** A command is a process with
  `{ argv, env, cwd, stdin, stdout, stderr } → exitCode`. A JS builtin and a
  WASI binary satisfy the *same* contract; the shell dispatches both without
  caring which it is. "Launching an app" is just another builtin.
- **Real coreutils over the real VFS, from the start.** `ls`, `cat`, `cp`,
  `mv`, `rm`, `mkdir`, `wc`, `head`, `tail`, `sort`, … are the actual
  [uutils/coreutils][uutils] `wasm32-wasi` binaries, run on the WASI host
  (§13) against actual VFS records under `/Home`, obeying the VFS write policy
  (EROFS outside writable mounts). **No JS reimplementation of coreutils** —
  that JS-only phase is explicitly skipped as uninteresting busywork.
- **JS only where WASI cannot reach.** The sole JS commands are shell
  intrinsics that mutate shell/kernel state or cross into the desktop —
  `cd`, `export`, `alias`, `jobs`/`fg`/`bg`, and the app-launch verbs
  (`open`, `quit`). A sandboxed WASI process structurally cannot do these
  (§11); everything else is a `/bin` WASI program.
- **Visible in Internals.** The kernel registers as a service
  (`registerService`) and its processes surface in the existing Processes
  tab — the terminal is a first-class part of the OS, not a sandboxed island.

### Non-goals

- **Not a real OS kernel.** No memory protection, no real scheduling
  preemption between JS builtins (they're cooperative async functions),
  no syscall ABI beyond what WASI preview1 already gives us.
- **No POSIX shell language compliance (v1).** The v1 shell is a small,
  honest pipeline+redirection parser, not bash. A real `sh.wasm` is a Phase-3
  option (§15), not a goal of the JS shell.
- **No networking sockets from WASI programs (v1).** WASI preview1 sockets
  are out of scope; net access stays in JS-land via the existing
  `sdk/system/yorenet.ts` surface if a builtin ever needs it.
- **Not multi-user / no real uid-gid.** WASI has no users; `whoami`-style
  data comes from `identity.js`, not a passwd file.

[uutils]: https://github.com/uutils/coreutils

---

## 2. Context — what we already have

Three existing subsystems make this tractable without inventing a kernel from
scratch:

### 2.1 The process/service substrate (`sdk/system/apps.ts`)

- **`ProcessRecord` + `getProc(id)`** (registry lines ~318–396) — a per-owner
  handle whose `setInterval` / `setTimeout` / `rAF` / `addListener` / `onBus` /
  `observe` / `registerTeardown` helpers auto-record every resource so
  `killApp(id)` can tear them down even if cooperative cleanup never runs.
- **Services** (registry lines ~723–754) — `registerService(id, { label,
  isActive(), quit() })`, surfaced by Internals' Processes tab as a distinct
  "service" row with a Stop button. Existing examples:
  `sdk/system/neighbors/internal/bootstrap.ts` (`sharing`), `sdk/system/web/internal/bootstrap.ts`
  (`web-server`).
- **`listRunningProcesses()`** (registry lines ~704–721) — the data Internals
  renders; emits on `TOPIC_PROCESSES_CHANGED`.

The kernel service plugs into exactly this: `registerService('kernel', …)`,
and (Phase 3+) the kernel's process table can feed a richer Internals view.

### 2.2 A working WASI runtime (`vendor/flite/`, `sdk/system/speech/internal/voices/flite.ts`)

The Flite voice **already runs a real `wasm32-wasi` CLI binary in-browser**:

```js
// sdk/system/speech/internal/voices/flite.ts (paraphrased)
const { WASI, WASIProcExit, File, OpenFile, PreopenDirectory, ConsoleStdout }
  = await import("../../../../vendor/flite/flite.mjs");
const root = new PreopenDirectory(".", new Map());
const fds = [
  new OpenFile(new File([])),   // fd 0 stdin
  new ConsoleStdout(() => {}),  // fd 1 stdout
  new ConsoleStdout(() => {}),  // fd 2 stderr
  root,                         // fd 3 preopen "."
];
const wasi = new WASI(["flite", "-voice", "slt", text, "out.wav"], [], fds);
const inst = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi.wasiImport });
try { wasi.start(inst); } catch (e) { if (!(e instanceof WASIProcExit)) throw e; }
const wav = root.dir.contents.get("out.wav");   // read result back out
```

That is the POSIX compatibility layer. `@bjorn3/browser_wasi_shim` is a
pure-JS WASI **preview1** implementation with an **in-memory, synchronous**
virtual filesystem (`File`, `Directory`, `OpenFile`, `PreopenDirectory`,
`ConsoleStdout`, and a subclassable `Fd`). The full preview1 syscall surface
(`fd_read`, `fd_write`, `path_open`, `fd_readdir`, `path_filestat_get`, …) is
implemented. Any uutils/busybox `wasm32-wasi` build runs on it.

> The shim is currently *bundled inside* `vendor/flite/flite.mjs` (alongside
> the 21 MB flite.wasm). Phase 1 decouples it into its own tiny
> `vendor/wasi/` subvendor (just the shim) so the terminal doesn't pull in
> flite. Same bun-bundler pattern as the other subvendors (`build.json` +
> `entry.mjs`, dep already in `vendor/package.json`).

### 2.3 The VFS (`sdk/system/files/internal/`)

Async, IndexedDB-backed under `/Home` (writable), static/listing mounts
elsewhere (EROFS on mutation). Surface we lean on:
`stat`, `list`, `readBlob`, `readURL`, `write`, `mkdir`, `move`, `copy`,
`remove`, `moveToTrash`, `pathFor`. The shell's `cwd` is a VFS path; builtins
and the WASI bridge both resolve against it.

The mismatch to design around: **VFS is async; the WASI shim FS is sync.**
§13 is entirely about that bridge.

---

## 3. Conceptual model

Four layers, each ignorant of the ones above it:

```
  Ghostty WASM            VT emulator. Bytes in → glyphs. Keys → bytes out.
       ⇅  bytes           (no shell/VFS/app knowledge)
  PTY (tty)               master⇄slave byte streams + line discipline
       ⇅  fds             (echo, canonical mode, ^C/^D/^Z, winsize)
  Kernel / process table  pids, fds, process groups, spawn(), signals
       ⇅  stdio
  Shell (a process)       parse → pipeline → spawn builtins / WASI programs
```

Invariants:

- **The renderer is swappable.** Anything implementing `GhosttyTerminal`
  (§6) works. **xterm.js** (which the real ghostty-web is API-compatible with)
  serves as the dev-harness renderer so the whole stack runs and is tested
  before the Ghostty artifact lands.
- **A command is a process.** One contract (§9) for JS builtins *and* WASI
  programs. The shell, pipes, and redirection are written once against it.
- **The shell is itself a process** spawned by the kernel as session leader on
  a tty — so "replace the JS shell with `sh.wasm`" is a Phase-3 swap, not a
  rewrite.

---

## 4. Architecture

```
┌──────────────────────────────────────────────────────────────┐
│ apps/terminal/  (yore-window, shadow DOM)                     │
│   GhosttyTerminal renderer  ── write(bytes) ─▶ render          │
│                             ◀─ onData(bytes) ── keys/paste     │
│                             ── onResize(c,r) ─▶                │
└───────────────┬──────────────────────────────────────────────┘
        master  │  bytes ↕
┌───────────────┴──────────────────────────────────────────────┐
│ sdk/system/kernel/internal/tty/   Pty { master, slave } + LineDiscipline               │
│   echo · ICANON line editing · ^C→SIGINT ^D→EOF ^Z→SIGTSTP     │
│   winsize(cols,rows) → SIGWINCH + $COLUMNS/$LINES              │
└───────────────┬──────────────────────────────────────────────┘
        slave    │  stdin/stdout/stderr (Stream, §9.1)
┌───────────────┴──────────────────────────────────────────────┐
│ sdk/system/kernel/internal/   service('kernel')                                 │
│   process table: { pid, pgid, argv, cwd, env, fds, status }    │
│   spawn(spec) → runs a JS builtin OR a WASI program            │
│   signals · pipes · wait() · exit codes                        │
│   ── WASI host + VFS⇄FS bridge (§13) ──▶ vendor/wasi shim      │
└───────────────┬──────────────────────────────────────────────┘
                │
        ┌───────┴────────┐
        ▼                ▼
  JS intrinsics    /bin/* WASI programs        (both = process contract)
  (cd, export,     (uutils coreutils,
   open <app>…)     in a worker, §13.2 B)
```

The terminal model uses ghostty-vt WASM in a worker. DOM and Skia paint its
closed cell snapshots; the PTY and shell remain independent of either painter.

---

## 5. Module layout

```
sdk/system/kernel/internal/tty/
  pty.js            Pty pair: two Streams + winsize, SIGWINCH emit
  line-discipline.js  canonical/raw mode, echo, control-char → signal map
  index.js          public surface (openPty, etc.)

sdk/system/kernel/internal/
  index.js          createKernel() → the service; spawn/wait/kill/signal
  process.js        Process record + status state machine
  stream.js         byte Stream (async-iterable, EOF, backpressure)
  devfs.js          /dev/null|stdin|stdout|stderr|tty|zero|full special fds (§10.5)
  builtins/         JS shell intrinsics ONLY (no coreutils — those are WASI)
    shell.js        cd export unset env alias jobs fg bg type which exit …
    apps.js         open / quit (registry handoffs)
  wasi/
    host.js         run a wasm32-wasi module on the process contract
    vfs-bridge.js   PreopenDirectory backed by a VFS subtree snapshot (§13)
  bootstrap.js      registerService('kernel', …); singleton kernel

sdk/lib/sh/internal/
  index.js          createShell({ tty, kernel, cwd }) → REPL loop
  parser.js         bash-parser wrapper → AST (+ incomplete-input detect, §10.1)
  expand.js         POSIX expansion pipeline over env+VFS (pure core, §10.2)
  exec.js           execute the AST: pipelines, redirection, control flow,
                    functions, subshells, $() — over Streams (§10.5–10.6)
  readline.js       interactive line editor: history, completion, ^R (§10.7)
  job-control.js    foreground/background, ^Z/^C, jobs/fg/bg/wait

apps/terminal/
  manifest.ts                       registry literal
  index.ts  view.ts  store.ts  terminal-model.ts  terminal-window.ts
                                    sdk/gui toolkit port (no template.html/style.css),
                                    DOM-FREE (#627 Phase 3 §5)

sdk/platform/terminal/   renderer-independent VT session and policy
  model.ts              Ghostty VT owner: cells, selection, history, modes, graphics
  worker.ts             module worker; changed rows + transferable image updates
  session.ts            async client, host-owned worker, renderer adoption leases
  grid.ts               closed cell/cursor/selection/scrollback/image messages
  key-encoder.ts        bounded key encoding using the acknowledged native modes
  term-protocol.ts      shared OSC host effects + streaming scanner/writer
  term-marks.ts         prompt/status state + tracked line observations
  scrollback-search.ts  yielding cell search + navigation
  paint.ts  palette.ts  shared style interpretation and ANSI palette

sdk/platform/vendors/
  ghostty-vt.ts          engine adapter + native tracked grid positions
  ghostty-key.ts         pinned engine key enum

sdk/platform/renderer/
  dom/terminal-surface.ts    canvas cell painter + browser input/clipboard
  dom/terminal-scrollback.ts native browser scrollbar
  dom/terminal-theme.ts      CSS tokens → terminal colors
  skia-terminal.ts          Skia cells, graphics, input and scrollbar

vendor/wasi/            decoupled @bjorn3/browser_wasi_shim (Phase 1)
vendor/coreutils/       uutils wasm32-wasi multicall binary (Phase 1)
vendor/busybox/         busybox.wasm (grep/sed/awk/vi) + sh.wasm (ash) (Phase 3)
vendor/file/            file/libmagic wasm32-wasi + embedded magic db (§23.9)
vendor/vim/             Vim 9.2 TUI wasm32-wasi (`vim`, not BusyBox `vi`) (§23.5)
```

`sdk/system/kernel/internal/tty/`, `sdk/system/kernel/internal/`, `sdk/lib/sh/internal/` are **service dirs** (like `sdk/system/yorenet.ts`,
`sdk/net/yorelink/`) — shared, importable, outliving any single window. The terminal
app is just one client; a second terminal window is a second pty + shell on
the same kernel.

**Renderer boundary (#1517):** the app creates a semantic `TerminalSurface()`
with `{ mode: "interactive" }` by default. Its contract carries no backend name.
The "+" menu chooses the shell; `TERM_PROGRAM` identifies the terminal as
`Yore`. Readiness reports `imageProtocol: "kitty" | "none"`; the app derives
`TERM=xterm-kitty` or `xterm-256color` from that capability. The old private
`yore.terminal.backend` preference is no longer read. Both desktop renderers
use the same worker-owned VT. Raw Wren consoles keep their scrollback, font,
EOL and cursor options and do not opt into interactive host OSC effects.

---

## 6. Shared VT model and cell painters

The application uses `sdk/gui/engines.ts`'s `TerminalSurface`, with options,
actions and events in `sdk/platform/renderer/terminal-surface-contract.ts`.
It writes bytes, receives byte input and cell geometry, and subscribes to title,
bell, cwd, clipboard, notification, marks and viewport events. It never mounts
an element or selects an engine.

`TerminalSession` obtains an owned module worker from `workerHost()`. The host
provides worker creation in the browser and on native; releasing the host
terminates its workers. `TerminalModel` owns one unmodified `ghostty-vt.wasm`
instance, the streaming OSC observer, search and selection. The existing pinned
Ghostty bundle is imported only by the worker's engine adapter; neither cell
painter imports the vendor's browser terminal. No vendored artifacts change.

The model emits plain cell text, width, flags, resolved colors and hyperlink
URIs; cursor, selection, marks, viewport and history length; and cropped image
placements with RGBA assets. No VT pointers, canvas handles or browser objects
cross this boundary. The worker sends changed rows and transfers changed image
assets once per generation. Native dirty-row reads avoid copying the complete
viewport on every keystroke. Painters interpret the same runs and image layers.

Keystrokes use the native encoder. The client can encode a bounded key operation
locally only when its mode snapshot acknowledges every preceding output/resize.
Otherwise the worker encodes after those messages, preserving application-cursor
and Kitty modes. Output parsing, search, history reflow and image decoding stay
in the worker. Local key encoding also waits for acknowledgement of every
preceding worker operation, so Enter cannot overtake queued text or paste.
Grid frames acknowledge operations that repaint; a closed `processed` event
acknowledges operations that do not. Printable Skia keys wait for host text commits, so SDL/IME text
is delivered once. Option/AltGr printables also wait: committed text consumes
those layout modifiers, while an Alt press that produces no text is encoded
on release (or before the next press). Ctrl-only shortcuts remain immediate.
Focused block cursors repaint the styled cell glyph over the cursor fill in
the cell's background color; if that equals the cursor color, its RGB inverse
keeps the glyph visible. Both painters cover the full width of a wide cell.
The browser Skia host preserves `insertFromPaste` provenance
as a closed text-input source; the model applies bracketed-paste framing when
enabled. Terminal declares a multiline editing target so Enter reaches the VT.
DOM uses its textarea; clipboard and link activation remain
host effects. Double/triple click word/line selection belongs to the model.
Captured pointer rows may extend beyond the viewport. The model advances
scrollback and the selection endpoint every 50 ms while the primary button is
held outside an edge, then parks at the history limit. Release, lost capture,
blur, resize and disposal retire the timer. Both adapters project the host's
held-button mask to the same VT button numbers, including middle/right motion.

### 6.1 Escape-sequence feature coverage

| Feature | Shared implementation (DOM and Skia) |
|---|---|
| SGR, truecolor, cursor/scroll regions, insert/delete, alternate screen, query replies | Native VT; cells carry resolved colors and flags. |
| Title OSC 0/2, cwd OSC 7, clipboard OSC 52 set | Stream observer → shared protocol → host event. Clipboard reads remain refused. |
| Bell BEL | Stream scanner ignores OSC terminators and emits only actual bell controls. |
| Notifications OSC 9 / 777 / 99 | Shared dispatch and Kitty multipart/base64 title/body assembly. |
| Mouse 1000/1002/1003 + SGR 1006, focus 1004 | Shared model reads native modes and emits reports through `onData`. Shift allows selection during mouse tracking. |
| Hyperlink OSC 8 / bare URLs | Native explicit URI or shared soft-wrap-aware URL detection → cell state → host link activation on Ctrl/⌘ click. |
| Dynamic colors OSC 10/11/12, 4/104, 110–112 | Native set/query/reset; desktop theme updates native defaults without replacing program overrides. |
| Shell integration OSC 133 | Observer feeds the VT through each terminator before recording the position. Native tracked grid references survive reflow and expire on history trim. |
| Cursor shape DECSCUSR | Closed block/bar/underline state; painter realizes focus and blinking. |
| Synchronized output 2026 | Shared publication pause, released by the closing sequence or a one-second timeout. |
| Bracketed paste | Shared model wraps pasted text when enabled. |
| Kitty graphics APC G | Native RGB/RGBA/PNG decode, chunking, crop/offset/z layers, scrollback, replacement/deletion and virtual placeholders. Painters consume RGBA assets and placements. Animation playback and file/shared-memory transfers remain unwired. |
| Sixel / iTerm2 graphics | Unsupported. |

**SIGWINCH:** geometry is still delivered through the existing PTY contract.
The engine's source provenance and update procedure remain in §22.3 and
`vendor/ghostty/README.md`. The removed xterm/Ghostty DOM adapters are no longer
runtime implementations; their vendored source artifacts remain untouched.

---

## 7. PTY + line discipline (`sdk/system/kernel/internal/tty/`)

> **Partly retired (§23.16):** the `Pty` pair (`pty.ts`) and its Streams are
> gone. The `LineDiscipline` remains and is driven by ash's session
> (`sh-session.ts`), with ash's own termios setting its modes (§23.14).

### 7.1 `Pty`

A pty is two byte Streams (§9.1) cross-wired through a line discipline plus a
window size:

```ts
interface Pty {
  master: { write(b: Uint8Array): void; onData(cb): void };  // terminal side
  slave:  Stream;            // process side: the shell's stdin/stdout/stderr
  setWinsize(cols: number, rows: number): void;
  winsize(): { cols: number; rows: number };
}
```

Data flow:
- **master.write(keys)** → line discipline → (echo back to master if enabled)
  + (on Enter in canonical mode) push the cooked line to `slave` readable.
- **slave.write(out)** → straight to master.onData → renderer.

### 7.2 Line discipline

`line-discipline.js` is a pure, testable state machine (no DOM, no timers) —
prime `bun test` material. Responsibilities:

- **Canonical (cooked) mode:** buffer a line, handle Backspace/Ctrl-U/Ctrl-W,
  echo edits, deliver the line on `\r`/`\n`. The shell reads cooked lines.
- **Raw mode:** byte-for-byte passthrough (a full-screen WASI program, or the
  shell's own line editor, takes over editing). Realized for BusyBox `vi` in the
  ash tab — `sh-session.js` flips to raw via `ld.setMode("raw")` and routes
  keystrokes through the `onRaw` callback; see §23.5.
- **Control chars → signals** (configurable like termios `c_cc`):
  - `^C` (0x03) → `SIGINT` to the foreground process group
  - `^D` (0x04) → EOF on `slave` readable (if line empty)
  - `^Z` (0x1a) → `SIGTSTP` to the foreground group
  - `^\\` (0x1c) → `SIGQUIT`
- **Echo policy:** on in canonical, off for password reads (`ECHO` flag).

### 7.3 Window size

WASI preview1 has **no `ioctl`/`TIOCGWINSZ`**. So winsize reaches programs two
ways: the kernel delivers `SIGWINCH` to the foreground group (JS builtins can
observe it), and — more usefully for WASI binaries — the shell exports
`$COLUMNS`/`$LINES` into the child env, refreshed on resize. uutils `ls`
column layout reads terminal width from these env fallbacks.

---

## 8. Process model & the kernel service (`sdk/system/kernel/internal/`)

> **Retired (§23.16):** the process kernel described in §8 (`kernel.ts`,
> `process.ts`, `stream.ts`, `devfs.ts`) was removed with the JS shell that
> used it. What remains under `sdk/system/kernel/` is the futex bridge
> (`futex.ts`), the WASI host and runners (`internal/wasi/`) and the line
> discipline (`internal/tty/`). ash's spawn bridge calls the runners directly.

### 8.1 Process record

```ts
type Status =
  | { state: "running" }
  | { state: "stopped" }                 // ^Z
  | { state: "exited"; code: number }
  | { state: "signaled"; signal: string };

interface Process {
  pid: number;
  pgid: number;          // process group (job control)
  argv: string[];
  cwd: string;           // VFS path
  env: Record<string,string>;
  fds: Stream[];         // [stdin, stdout, stderr, …]
  status: Status;
  kind: "builtin" | "wasi";
  wait(): Promise<number>;       // resolves with exit code
  signal(sig: string): void;     // SIGINT/SIGTERM/SIGKILL/SIGTSTP/SIGCONT
}
```

### 8.2 Kernel surface

```ts
interface Kernel {
  spawn(spec: SpawnSpec): Process;            // §9
  wait(pid: number): Promise<number>;
  kill(pid: number, sig: string): void;
  killpg(pgid: number, sig: string): void;
  list(): Process[];                          // → Internals
  pipe(): [Stream, Stream];                   // shell pipelines (§9.1)
  openDev(name: string): Stream;              // /dev/null|tty|zero… (§10.5)
  // service plumbing
  isActive(): boolean;                        // any live process?
  quit(): void;                               // signal all, tear down
}
```

The kernel also owns a tiny **devfs** (`/dev/null`, `/dev/stdin|stdout|stderr`,
`/dev/tty`, `/dev/zero`, `/dev/full`) — special fds, not VFS records — so
`2>/dev/null` and friends work (§10.5).

### 8.3 As a service

```js
// sdk/system/kernel/internal/bootstrap.ts
import { registerService, notifyServicesChanged } from "../app-registry.js";
let kernel = null;
export function getKernel() {
  if (!kernel) {
    kernel = createKernel();
    registerService("kernel", {
      label: "Kernel",
      isActive: () => kernel.list().some(p => p.status.state === "running"),
      quit: () => kernel.quit(),
    });
  }
  return kernel;
}
```

The kernel is a process-less background service: it has no window, so it
lives in the services map and Internals shows it with a Stop button exactly
like `sharing` / `web-server`. (Later we can give Internals a real per-process
view fed by `kernel.list()`; not required for v1.)

---

## 9. The process contract & `spawn`

The crux. One shape; two implementations.

### 9.1 `Stream`

A byte stream with EOF and async iteration — the fd primitive:

```ts
interface Stream {
  write(b: Uint8Array): void;
  end(): void;                       // signal EOF to readers
  onData(cb: (b: Uint8Array) => void): () => void;
  read(): Promise<Uint8Array|null>;  // null at EOF
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
  readonly closed: boolean;
}
```

Pipes are just `a.stdout → b.stdin` (one Stream handed to both). Redirection
`> file` wraps a VFS write in a Stream sink; `< file` wraps `vfs.readBlob` in
a Stream source.

### 9.2 `SpawnSpec` and the command function

```ts
interface SpawnSpec {
  argv: string[];
  env?: Record<string,string>;
  cwd?: string;
  stdin?: Stream; stdout?: Stream; stderr?: Stream;
  pgid?: number;            // join an existing job, else new group
  stdinIsTty?: boolean;     // independent of stdout redirection
  terminal?: TerminalIO;    // controlling terminal, independent of stdio
}

// Every JS builtin is exactly this:
type Builtin = (ctx: {
  argv: string[];
  env: Record<string,string>;
  cwd: string;
  stdin: Stream; stdout: Stream; stderr: Stream;
  signal: AbortSignal;      // fires on SIGINT/SIGTERM → cooperative cancel
  kernel: Kernel;           // for `open`, sub-spawns, cwd changes
}) => Promise<number>;      // exit code
```

`spawn` resolves `argv[0]`:
1. a **shell intrinsic** registered in the builtin table (`cd`, `export`,
   `open`, … — §11; the *short* list of things that can't be WASI) → run the
   `Builtin` async fn, wiring its ctx streams;
2. else a path on `$PATH` resolving to a **`.wasm`** under `/bin` → hand to
   the WASI host (§13), which presents the *same* ctx (its stdio Streams
   become WASI fds 0/1/2; its cwd becomes a preopen). This is where all
   coreutils live.

The shell never branches on intrinsic-vs-wasi beyond resolution; pipelines and
redirection operate purely on Streams. Since v1 runs WASI in a worker with a
lazy backing (§13.2 B), pipeline stages run **concurrently** — `a`'s stdout
streams into `b`'s stdin live, real Unix semantics — rather than the
run-to-completion buffering an eager main-thread model would force.

### 9.3 Signals & cancellation

- JS builtins receive an `AbortSignal`; `^C`/`SIGINT` aborts it and a
  well-behaved builtin bails (loops check `signal.aborted`). This is
  cooperative — there is no preemption of a runaway synchronous JS builtin.
- A WASI program runs in a **worker** (§13.2 B), so `^C`/`SIGINT` gets **true
  preemption**: the kernel `worker.terminate()`s it (and respawns the worker for
  the next program). No latching needed — a hung `grep` dies immediately.

---

## 10. The shell

> **Retired (§23.15):** §10–§11 describe the JS shell (`sdk/lib/sh.ts` and
> its parser, expansion, executor and readline). It was removed; BusyBox ash
> (§23) is the only shell. These sections stay as design history.

`createShell({ tty, kernel, cwd })` runs the classic REPL: print prompt, read
a cooked line from the tty slave, parse, expand, build the pipeline, spawn,
`wait`, repeat. The shell *is* a process (session leader on the tty).

### 10.0 Why not a real WASI shell from the start?

The obvious question: skip the JS shell, run a real `dash`/`bash`/`busybox sh`
compiled to wasm. We can't — **WASI preview1 has no process model.** Three
blockers, the last fundamental:

1. **Blocking stdin.** A shell does a synchronous `read(0)` and waits. The
   bjorn3 shim runs synchronously on the main thread, so a blocking read
   freezes the tab unless the program runs in a worker with SAB +
   `Atomics.wait` (§15).
2. **Endless REPL.** It never returns — can't run-to-completion on the main
   thread; needs a worker.
3. **No `fork`/`exec`/`posix_spawn` in WASI preview1.** A shell's defining job
   is to spawn children; preview1 has *no* process-creation syscall. So a
   stock `sh.wasm` cannot launch `ls.wasm` at all, and `ls | grep` (two
   processes) is impossible. busybox NOFORK/NOEXEC tricks don't save it —
   pipelines still need a process per stage.

**Can't we just *provide* fork/exec to a real busybox?** Conceptually ash does
expect the kernel to provide them — and the JS host *is* the kernel here. The
catch is the wiring. On a real OS, libc `fork()` issues a hardware **syscall
trap** into a kernel table that *has* a fork entry. In wasm there's no syscall
trap; the only boundary out of the sandbox is the **import table**, and **WASI
*is* that syscall ABI** — which deliberately has **no process-creation entry**
(fork's address-space-duplication semantics are hostile to wasm; preview2
doesn't add it either). So stock wasi-libc's `fork`/`execve` are absent or
compiled-in `-ENOSYS` stubs: the call never names an import, so there's no wire
for our kernel to answer through. The gap isn't "the kernel doesn't define
fork" — it's "the binary has no way to ask," because a wasm module reaches the
kernel only via imports it was *compiled to name*, and stock wasi-libc was
never built to name a fork syscall. (Bundling doesn't help either: busybox is
one multicall binary, but `ash` still spawns applets as separate processes —
`NOFORK` covers only trivial cases; a pipeline needs two *concurrent*
processes. One binary ≠ no process model.)

Both options below are therefore just *adding the missing syscall wire* so ash
can reach the kernel it already expects — two ways, both heavier than the JS
shell:
- **(A) WASIX** (`@wasmer/sdk`) — a *forked* wasi-libc where `fork()` calls
  new imports (`proc_fork`/`proc_exec`/`thread_spawn`/`sock_*`) plus a runtime
  that implements them (in-browser `proc_fork` = snapshot the whole linear
  memory + asyncified stack and continue two instances). Heavyweight: SAB +
  COOP/COEP from day one, and a sandboxed `sh` still can't call `openApp` for
  `open calc`. Crucially its filesystem is **storage-first, not hook-first**:
  the runtime owns an in-memory `mem_fs` and you either *mount* a pre-filled
  `Directory` into it (snapshot-in/out again) or implement the Rust
  `FileSystem` trait — there's no live per-syscall JS callback into our VFS
  (it's a known gap; see wasmer-js issues #337/#395). You feed its FS rather
  than *being* its FS — backwards for a VFS-centric desktop. Contrast the
  bjorn3 shim (§13.2), which is **hook-first**: every `Fd`/`Directory` is a JS
  object you subclass, so `fd_read`/`path_open` call straight into our VFS as a
  single `SyncVfs` adapter.
- **(B) Patch the shell to call *our* kernel via custom host imports** — take
  busybox `ash` and rewrite its command-execution to declared wasm imports
  (`yore_spawn(argv,fds)→pid`, `cb_wait(pid)`, `cb_pipe`) supplied at
  instantiation, so those calls trap **back into JS land** where the kernel
  instantiates each child `/bin/*.wasm`, wires its Streams as fds, and tracks
  pids (recursively: ash → `yore_spawn` → kernel → a new WASI instance whose own
  preview1 imports are also JS-backed). It's a **`spawn` model, not real
  `fork`** — we never duplicate the address space (the thing WASIX copies
  linear memory to fake), only "start program X with these fds" — and
  `cb_pipe` is just our Stream pair. **But that's the rub:** `spawn` only
  covers `fork`+`exec` (external commands, `$(ls)`). ash *also* forks
  **without** exec — subshells `( … )`, command substitution running shell
  code (`$(cd /x; echo $PWD)`), builtins in a pipeline, backgrounded builtins —
  where the child keeps running **ash's own code on a copy of its memory**. A
  spawn model can't reproduce that; you'd need either real `fork` (asyncify
  linear-memory copy — the hard WASIX thing) or an imperfect "re-spawn
  `ash -c '<body>'`" emulation that loses shell-local vars/functions/traps. So
  a spawn-patched ash is a *usable* shell, not a *faithful* one. The remaining
  hard import is **`cb_wait`** (and blocking `read`): ash expects to block
  until the child exits, impossible on the main thread — so it needs
  **asyncify** or a **worker + SAB + `Atomics.wait`**. Net: real ash grammar
  over our kernel, but you maintain a patched busybox build + asyncify, wrestle
  fork-without-exec, and still wire desktop reach. "The JS shell, but with the
  parser in patched-wasm" — at the cost of a C fork + asyncify + SAB.

**Our own syscall table, not WASIX.** Option (B) is really "define our own
minimal process ABI" — the ~4 imports above (`yore_spawn`/`cb_waitpid`/`cb_pipe`/
`cb_kill`) implemented in JS over the kernel. WASIX's bulk isn't "having a
custom table"; it's *which* calls it implements — real `fork()`
(linear-memory + asyncified-stack duplication), threads, and sockets. Our
table is ~4 functions, not a whole runtime. A **spawn** model (`posix_spawn`,
not `fork`) is enough to *launch external commands* — but, per option (B)
above, **not enough to be a faithful shell**: subshells and command
substitution need fork-*without*-exec, which spawn can't do. And the catch is
orthogonal to WASIX anyway: asyncify/worker+SAB is a **wasm-execution fact** (a
wasm program can't block-and-yield on the main thread), so any *wasm* shell
that blocks in `cb_waitpid` or on the REPL's `read(0)` needs it regardless of
whose syscalls it calls.

**[2026-06-11 UPDATE — decision REVERSED, §23.7]: ash (sh.wasm) is now the
terminal's default shell.** Everything below was true when written, and the
fork-without-exec analysis is why M6 took the forkshell route — but forkshell
(§23.4), job control + traps (M7), heredocs (M8), and the host-command
registry (§23.6) eliminated every *correctness* argument, and §23.7 closed
the UX gap (the JS shell's readline now fronts ash). The JS shell remains
available as the "JS shell" tab kind and still owns the `#!/bin/sh` droplet
seam (§11–12). Original analysis kept for the record:

**Which is why the JS shell wins (decision — since reversed, see above).** The fork-without-exec problem is
*exactly what a JS shell doesn't have*: it holds shell state in JS, runs
subshells / `$()` / control flow as JS, and only ever **spawns the leaf
external commands** (the real coreutils) via the same `yore_spawn`. So it gets
correct subshell + command-substitution semantics **for free, with no `fork`,
no asyncify, no SAB, no COOP/COEP, no patched-busybox build** — *and* native
VFS + first-class `open calc`. A spawn-patched ash buys bit-for-bit ash syntax
at the cost of all of that plus imperfect subshells. So **Phase 1 ships a JS
shell**; a real `sh.wasm` (option B) and WASIX bash (option A) stay documented
fallbacks (§21) if bit-for-bit shell compatibility ever outweighs the cost.
Either way the coreutils are real — this only decides who runs the *grammar*.

And that table already exists: **the kernel's `spawn`/`wait`/`pipe` API *is*
our syscall table.** The only question is who consumes it — from **JS** (our
shell, today: the consumer can `await`, so blocking + the REPL loop are free,
no asyncify, phase-0-ready) or from **wasm** (a patched ash, later: same table
across the import boundary, now paying the asyncify/worker tax). So the JS
shell is **not a placeholder** — it *is* the process supervisor, our own
syscall table consumed in-process. We get the full "our own table, no WASIX"
benefit now; swapping to a wasm ash (§21) just relocates the consumer across
the boundary. The interesting WASI execution lives in the *commands* (real
coreutils), which we run for real either way — but a wasm shell is not phase 0.

### 10.1 Parser (`parser.js`, pure → `bun test`)

**Reuse a parser, don't hand-roll the lexer/grammar** (§22.7). **Decision:
bash-parser** (evaluate the maintained TS fork **`@ein/bash-parser`** first —
it adds *async* expansion resolvers that fit our async VFS). A June-2026 spike
comparing it to shell-quote on representative lines was decisive:
- **Expansions are *marked, not performed*.** `$VAR`/`$(…)`/globs parse to
  nodes that keep the original text (`Word{ expansion:[{parameter:'HOME'}] }`,
  `CommandExpansion{ commandAST }`), so *we* resolve them against our env/VFS,
  deferred + async. shell-quote expands eagerly at parse time and **destroys**
  the info (`cd "$HOME"` → `"cd", ""` — the var is gone).
- **Real executable tree** — `Pipeline`/`Command`/`Redirect`/
  `LogicalExpression`/`Subshell`/`For`/`If`/`CommandExpansion`, incl. nested
  command substitution. shell-quote returns flat operator-soup (`x=$(ls)` is
  mangled; `for`/subshell/`if` come back as bare words).
- **REPL continuation:** incomplete input throws distinguishable errors
  (`Unclosed "`, `Unclosed $(`, `Unexpected 'EOF'`) → the shell knows to prompt
  for the next line.

shell-quote is a *word-splitter*, not a shell parser — rejected. Build caveat
(not a blocker): bash-parser pulls ~30 transitive deps (jison) → **vendor +
bundle** via the repo's bun pipeline and confirm it imports headless under
`bun test`; upstream is quiet, so be ready to patch. (Puter's **Phoenix** is the
same architecture done but **AGPL-3.0** — design reference only, not liftable.)
We write only the *executor*.

v1 grammar — bash-parser gives us the full tree; v1 *executes* a deliberate
subset and grows from there:
- pipelines: `a | b | c`
- redirection: `> >> < 2> &>`
- sequencing: `;`, `&&`, `||`, background `&`
- quoting: `'…'`, `"…"`, `\` escapes; comments: `#`
- command substitution `$(…)`, subshells `( … )` (recurse the AST)
- control flow (`if`/`for`/`while`) as the executor matures

### 10.2 Expansion (`expand.js`, pure → `bun test`)

bash-parser *marks* expansion sites (§10.1); the executor **evaluates** them, in
POSIX order, against our env + async VFS:

1. **brace** `{a,b}`, `{1..5}` — pure string (bash-ism; v1-optional).
2. **tilde** `~`, `~/…`, `~user` → home VFS path.
3. **parameter** `$VAR`, `${VAR}`, plus operators `${V:-def}` `${V:=}` `${V:?}`
   `${V:+}` `${#V}` `${V#p}`/`##`/`%`/`%%` `${V/a/b}` `${V:off:len}`. Specials:
   `$?` `$$` `$!` `$#` `$@` `$*` `$0` `$1…` (positional) `$IFS`.
4. **command substitution** `$(…)` / `` `…` `` — recurse the AST, run it,
   capture stdout (trailing newlines trimmed).
5. **arithmetic** `$(( … ))` — integer math (v1-optional).
6. **word splitting** on `$IFS` — *unquoted* expansions split into words,
   quoted don't. Subtle and **mandatory** — the #1 source of shell bugs.
7. **pathname (glob)** `* ? [..]` resolved against the VFS (`vfs.list`), async
   hook so the matcher core stays pure/testable; nullglob policy.
8. **quote removal.**

v1 must do tilde, `$VAR`/positional/specials, `$()`, word-splitting, glob, and
quote removal. Parameter-expansion operators, brace, and arithmetic grow in.

### 10.3 Job control (`job-control.js`)

Foreground job owns the tty (raw/cooked handed off). `^Z` → SIGTSTP →
job `stopped`; `jobs`/`fg`/`bg`/`kill %1`. v1 can ship without full job
control (foreground-only) and add it once the process model is solid.

### 10.4 Environment & cwd

Shell-owned env map seeded with `HOME`, `PATH=/bin`, `PWD`, `USER`
(from `identity.js`), `TERM=xterm-256color`, `COLUMNS`/`LINES`. `cd` mutates
`cwd`+`PWD` (+`OLDPWD`, `cd -`); `export` mutates env; both flow into every
spawned child. Shell vars (unexported) stay shell-local; only exported ones
reach children.

### 10.5 Redirection, here-docs & device files

The executor builds each command's fd table *before* spawn:
- `> >> <` — sink/source backed by the VFS (`vfs.write` truncate/append,
  `readBlob` source).
- `2>` `&>` `2>&1` `n>&m` `>&-` — **fd duplication & closing** (a per-command
  dup table; `2>&1` ordering is significant).
- here-docs `<<EOF` / `<<-EOF` (tab-strip) and here-strings `<<<` — materialize
  the body as an in-memory Stream on fd 0.
- **device files** — `/dev/null`, `/dev/stdin|stdout|stderr`, `/dev/tty`,
  `/dev/zero`, `/dev/full`. The kernel must expose a tiny **devfs** (special
  fds, not VFS records) so `2>/dev/null`, `cat /dev/null`, `… >/dev/tty` work.
  This is a **kernel responsibility** (§8) — called out here because it's easy
  to forget and `2>/dev/null` is *everywhere*.

### 10.6 Control flow, functions & conditionals

Executing the AST, all driven by **exit status**:
- `if/elif/else`, `for…in`, `while/until`, `case/esac` (and later `select`).
- `break`/`continue` (loops), `return` (functions), `exit [n]`.
- pipeline negation `! cmd`; `&&`/`||` short-circuit on `$?`; `pipefail`.
- **functions** `name() { … }` — stored in shell state, called like commands,
  with their own positional params (`$1…`), `return`, and local scope.
- conditionals: `[[ … ]]` is a **shell keyword** the executor evaluates
  (string/file tests, `=~`); `[` / `test` are real **uutils applets** on
  `/bin` (so `[ -f x ]` just spawns). Don't conflate the two.
- options the executor honors: `set -e` (errexit), `-o pipefail`, `-u`
  (nounset), `-x` (xtrace), `-f` (noglob).
- `trap SIG cmd` — handlers on `INT`/`TERM`/`EXIT`/etc.

### 10.7 Interactive line editing (the readline layer, `readline.js`)

A real interactive shell does its **own** line editing — the cooked
line-discipline (§7.2) is for *programs* that read lines, not the prompt. At
the prompt the shell switches the tty to **raw mode** and runs a readline:
- **history** (↑/↓), **persisted** across reloads (localStorage/VFS),
- **reverse-search** `^R`,
- cursor movement + kill/yank (`^A`/`^E`/`^K`/`^W`/`^U`/`^Y`), `^L` clear,
- **tab completion** — commands (builtins + `/bin` applets) and **paths against
  the VFS** (`vfs.list`); a natural win for a file-centric desktop,
- continuation prompt (`PS2`) when bash-parser reports incomplete input
  (§10.1); `^C` discards the line, `^D` on empty line = EOF/exit.

This is a real component, not free — it's most of the "interactive" in an
interactive shell. The shell hands raw→cooked back when a foreground program
wants canonical input, and reclaims raw on return.

Each readline owns a streaming UTF-8 decoder. Raw input is decoded before
editing or reverse search, retaining partial code points across writes. IME
commits and pasted multibyte text therefore reach the shell unchanged; treating
individual bytes as characters would corrupt them before command execution.

**Prompt timing:** the editor paints the prompt when `read()` begins an
interactive wait — *not* eagerly when Enter submits a line. An eager paint
lands before the submitted command has produced any output (`/Home $ ls` →
`/Home $ Apps Home …`), and snapshots a stale cwd in the prompt when the
command is `cd`. Submitting sets a `_promptPending` flag; the next `read()`
paints (or full-repaints if type-ahead already edited the next line).

### 10.8 Startup, sourcing & scripts

- **startup rc**: a login shell sources `/Home/.profile` (env/aliases/functions
  the user sets); absent ⇒ no-op, created lazily.
- `.` / `source FILE` — run a script in the *current* shell (mutates its state),
  vs. `sh FILE` which spawns a subshell.
- script execution: `sh FILE` or a `#!/bin/sh` shebang from the VFS — sets
  `$0`/`$1…`/`$#`/`$@`; ties into §21 + the cross-app scripting surface.

### 10.9 The "running" surface — v1 / later checklist

So nothing is forgotten. v1 = first genuinely usable interactive terminal.

| Capability | v1 | Later |
|---|---|---|
| spawn external (uutils) + builtins | ✓ | |
| pipelines, `;` / `&&` / `\|\|` | ✓ | |
| redirection `>` `>>` `<` `2>` `&>` | ✓ | |
| fd dup `2>&1`, close `>&-` | ✓ | |
| here-docs `<<` / here-strings `<<<` | | ✓ |
| `/dev/null` + devfs | ✓ (null+std) | rest |
| `$VAR`/positional/specials, `$()`, word-split, glob, quote-removal | ✓ | |
| param-expansion ops `${x:-…}`, brace, `$(( ))` | | ✓ |
| subshells `( )`, command groups `{ }` | ✓ | |
| control flow `if`/`for`/`while`/`case` | ✓ | `select` |
| functions, `return`, local scope | | ✓ |
| `[[ ]]` keyword (`[`/`test` via uutils) | ✓ | |
| `set -e`/`-u`/`-x`/`pipefail` | | ✓ |
| `trap` | | ✓ |
| background `&` + `jobs`/`fg`/`bg`/`wait` | foreground-first | full job control |
| readline: history+persist, completion, `^R` | ✓ | richer completion |
| rc/startup, `source`, scripts + shebang | `source`/scripts | login rc |
| `^C`/`^Z` → fg job, `PS2` continuation | ✓ | |

---

## 11. Shell intrinsics — the only JS commands

We do **not** reimplement coreutils in JS (`ls`/`cat`/`cp`/`mkdir`/`rm`/`wc`/…
all come from the uutils WASM, §13–14). The JS builtin table holds only
commands that **structurally cannot be a sandboxed WASI process**, because
they mutate state that lives outside the process:

| Intrinsic | Why it can't be WASI |
|---|---|
| `cd [dir]` | mutates the *shell's* `cwd` — a child process can't change its parent's directory |
| `export` / `unset` / `env` | mutates the shell's env map |
| `alias` / `unalias` | shell-local name rewriting |
| `jobs` / `fg` / `bg` / `kill %n` | job control over the kernel's process table |
| `type` / `which` / `command` / `builtin` | name resolution introspection |
| `exit` / `:` / `true` / `false` | shell control (trivial, kept local) |
| `clear` | emits `ESC c` to the tty (could be `/bin/clear`, kept trivial) |

`open <app|path>` / `quit <app>` started here but are NOT shell intrinsics
anymore: they touch the desktop, not shell scope, so they moved to the shared
**host-command registry** (`sdk/system/commands.ts`, #106 item 5). They run as
kernel JS builtins — resolved by exec.js's ordinary kernel.spawn miss path in
the JS shell, and by the ash tab's spawn callbacks before the wasm applet map
(§12, §23.6). Same desktop handoff (the registry, never a WASI sandbox),
different seam: they're *commands*, available to any shell backend.

Each is a `Builtin` (§9.2). They're a small, irreducible set — not a coreutils
clone — so they're legitimately JS, not the "boring busywork" we're skipping.
`pwd`, `echo`, `printf`, and the file/text utilities are **not** here: they're
real uutils applets on `/bin`.

The VFS write policy still surfaces honestly, but now through the WASI bridge
(§13): a uutils `mkdir /System/x` hits the `SyncVfs` adapter, which raises the
EROFS the VFS returns, and uutils prints `mkdir: cannot create directory
'/System/x': Read-only file system` and exits non-zero — real tool, real
error, real policy.

---

## 12. App-launch host commands

"Run an app" is just a command, going through the **registry**, never a
cross-app import (per the no-cross-app-imports rule). As built (#106 item 5):
the command table is the pure factory `createHostCommands(desktop)` in
`sdk/system/commands.ts` (entries match the kernel/runner command contract,
`{ argv, env, cwd, stdin, stdout, stderr } → exitCode`); the `desktop`
handoff object (`openApp`/`quitApp` via the app registry) lives in
`js/apps/terminal/desktop.js`:

```js
// js/apps/terminal/desktop.js
import { openApp, quitApp, APPS } from "../../app-registry.js";

export const desktop = {
  async open(target) {
    if (APPS[target]) return openApp(target);
    throw new Error(`${target}: not an app`);
  },
  // … quit(target) likewise
};
```

Both shell backends consume the same table: the JS shell registers it into
the kernel as JS builtins (`installHostCommands(kernel, desktop)` in
session.js — exec.js resolves them through its normal kernel.spawn miss
path), and the ash tab's spawn callbacks check it before the wasm applet map
(sh-session.js), so `open calc` works in the sandboxed shell too — see §23.6.

- `open <app-id>` → `openApp(id)` (focus-or-launch).
- `open <path>` → resolve a file-type handler and hand it the VFS entry
  (same path the Filer double-click uses).
- `calc`, `notes`, … (bare app ids on `$PATH`) can be sugar for
  `open <id>` via auto-generated builtins from `appsByKind('app')`.
- `quit <app-id>` / `kill <app-id>` → `quitApp` / `killApp`.

The registry also carries the **volume verbs** (PR #409 follow-up) — same
contract, same dual-shell reach. The command names NO volume type: it
dispatches over the **mounter catalog** (`sdk/system/files/internal/mounters.ts`, one entry
per mountable volume kind with lazy import thunks — the app-registry
idiom), which also routes the icon menu's Eject. Adding a new volume kind
(zip archives, …) means one catalog entry; the shell's dispatch, usage
text, and eject routing pick it up automatically.

- `mount` → list every mount: `<backend> on <path> (<rw|ro|rw, partial>,
  removable?)` (from `vfs.listMounts()` + `isEjectable`).
- `mount <arg>` → if `arg` names an available device-style mounter, its
  picker runs (today: `mount host` → `showDirectoryPicker`, Chromium-only;
  relies on the Enter keypress's still-live user activation — if the
  browser judges it expired, the command errors and the desktop/Filer menu
  is the fallback). Otherwise `arg` is a VFS path (resolved against the
  shell's cwd) handed to whichever mounter claims the entry (today:
  `*.iso` → disc image mounted at `/<Volume Name>`).
- `umount <volume-path>` → eject a removable volume, whatever its type;
  silent on success, unix-style.

So the terminal can drive the desktop (`open paint`, `quit doom`,
`mount host`) and the "commands (apps)" half of the brief is satisfied with
zero new coupling.

---

## 13. WASI host & the VFS⇄WASI-FS bridge

The single hardest piece, and the gateway to real coreutils. Two impedance
mismatches to reconcile.

### 13.1 The mismatches

1. **Sync vs async.** `@bjorn3/browser_wasi_shim`'s FS is *synchronous*
   (`fd_read`/`path_open` return immediately); the VFS is *async*
   (`await vfs.readBlob`). WASI syscalls can't `await`.
2. **In-memory vs IndexedDB.** The shim models files as in-memory `File`
   (a `Uint8Array`) inside `Directory`/`PreopenDirectory` `Map`s; the VFS is
   the source of truth on disk.

### 13.2 The key abstraction: a `SyncVfs` adapter

Rather than special-casing the shim, the WASI host codes against one
**synchronous VFS interface**, and we provide two backings. This is the
"sync adapter on top of the async VFS" — made explicit as a seam so the hard
part (how the bytes are actually obtained synchronously) is swappable:

```ts
interface SyncVfs {                 // all synchronous — the shim demands it
  stat(path: string): VStat | null;
  list(path: string): VDirent[];
  read(path: string): Uint8Array;        // throws ENOENT
  write(path: string, bytes: Uint8Array): void;
  mkdir(path: string): void;
  remove(path: string): void;
}
```

The shim's `Fd` / `Directory` / `PreopenDirectory` subclasses (`path_open`,
`fd_read`, `fd_readdir`, `path_filestat_get`, …) call straight into a
`SyncVfs`. The host never sees async; only the *backing* differs.

> **Decision: prefetch is rejected.** An eager snapshot-in/diff-out backing is
> *not live* (won't see concurrent VFS changes) and **can't serve an unknown
> working set** — `find /`, `grep -r /`, anything that walks the tree. So v1
> uses a **lazy, live** backing from the start; the two viable ones are (B) and
> (C) below. (A) is documented only as the rejected baseline.

- **(A) Eager-cache backing — REJECTED.** Pre-populate an in-memory cache from
  the cwd subtree + path operands before `wasi.start`, serve reads sync, flush
  writes after. Simple and main-thread, but not live and needs a *known*
  working set — fatal for tree-walking programs. Not used.
- **(B) Worker + SAB futex (the primary).** Run WASI in a Worker;
  `SyncVfs.read(path)` blocks on `Atomics.wait` while the main thread services
  the async `vfs.readBlob` and signals back through a `SharedArrayBuffer`
  (§13.5). A *true* lazy, live view of the VFS — no snapshot, no diff,
  streaming- and interactive-capable, **works on unmodified uutils**. The same
  futex that serves the FS serves **blocking stdin**, so this one mechanism also
  delivers interactive programs + concurrent pipelines (folding in §15). Needs
  cross-origin isolation (COOP/COEP) for SAB (§20). *(Future: mirror a VFS
  subtree into **OPFS** and a worker gets native sync I/O via
  `createSyncAccessHandle` — no SAB round-trip, §21.)*
- **(C) Asyncify (header-free alternative).** Suspend the wasm instead of
  blocking (§13.5 C): main-thread, **no COOP/COEP**, but must **instrument
  every binary** (`uutils.async.wasm` via `wasm-opt --asyncify`, ~2× size +
  overhead) and run on the main thread (heavy commands jank, runaways can't be
  preempted). The header-free choice. *(JSPI would also suspend with no
  instrumentation, but it's **dropped** — Chrome-only in 2026, absent from
  Bun/JSC.)*

Same WASI host, same `Fd` code across (B)/(C). **Decided (§20): route B** —
worker+SAB futex (off-thread, preemptible, unmodified binaries); C-Asyncify
kept only as a documented fallback.

### 13.3 v1 host shape (lazy backing, in a worker)

```ts
// sdk/system/kernel/internal/wasi/host.ts — runs in a Worker; SyncVfs is futex-backed (B)
function runWasi(ctx, wasmModule, syncfs /* LazySyncVfs over SAB */): number {
  const fds = [stdinFd(ctx), stdoutFd(ctx), stderrFd(ctx),
               ...syncfs.preopens()];        // every fd op → live VFS via futex
  const wasi = new WASI(ctx.argv, envPairs(ctx.env), fds);
  const inst = new WebAssembly.Instance(wasmModule,        // sync instantiate
    { wasi_snapshot_preview1: wasi.wasiImport });
  try { wasi.start(inst); return 0; }
  catch (e) { if (e instanceof WASIProcExit) return e.code; throw e; }
  // no prefetch, no flush — reads/writes hit the VFS live, per syscall
}
```

stdout/stderr are custom `Fd`s whose `fd_write` pushes bytes live onto the
process Streams. The worker uses `BlockingStdin` for streaming input; the
synchronous test runner uses `BytesStdin`. Pipe/byte input is not reported as a
terminal, and stream seeks return ESPIPE.

The host intercepts `/dev/tty` in normal path lookup and opens a `TerminalFd`
backed by the process's inherited terminal endpoint. It is a character device,
not a VFS record; opening without an endpoint fails with ENXIO. Its input/output
remain connected to the terminal even when standard streams are redirected.
Reads, writes and polling cross the same worker futex bridge (§23.13).

**cwd is a guest-side fix, not a preopen trick.** WASI has no process cwd;
wasi-libc emulates one (`__wasilibc_cwd`, default `"/"`) and absolutizes every
relative path against it *before* preopen matching — so by the time the host
sees a path, `ls` (→ `.` → `/`) and `ls /` are byte-identical, and no preopen
naming scheme can route them differently (tried; naming the cwd preopen `"."`
just makes it an alias of `"/"` that hijacks absolute paths instead). The fix
lives in the guests: every vendored binary chdir's to `getenv("PWD")` at
startup — `vendor/coreutils/wasi-pwd-chdir.patch` (uutils multicall main),
`vendor/busybox/wasi-compat/wasi-pwd-chdir.patch` (BusyBox `main`, both
binaries), and ash's own `init()` fix in `ash-m3-m4.patch` (M4, §23). The host
side (`runWasi`) defaults `env.PWD` to its `cwd` argument so callers can't
forget, and keeps two preopens (root `/` + the cwd named by its absolute path)
so wasi-libc's longest-prefix matching routes both forms correctly after the
chdir.

### 13.4 The bridge module (`vfs-bridge.js`, partially `bun test`-able)

`LazySyncVfs` splits into a pure part (the `SyncVfs` request/response codec +
fd/handle table + path resolution) and the transport edges (the SAB futex /
servicer). The pure part is unit-testable headless against a fake synchronous
backend; only the transport touches a worker/SAB and the servicer touches
IndexedDB. The `SyncVfs` *interface* is the stable contract the host, both
backings, and the tests target.

Because reads/writes are **live and lazy** (per syscall, no snapshot), there's
no working-set bound and no diff/flush — `find /`, `grep -r`, and concurrent
edits all just work. The cost moves to per-syscall latency (a futex round-trip
each), mitigated by servicing whole `fd_read` chunks per trip and by OPFS sync
handles later (§13.2).

### 13.5 Mechanics: how a *sync* call gets *async* bytes

`SyncVfs.read()` must return synchronously, but `vfs.readBlob` is async, and
**JS cannot block on a Promise on the main thread.** Three ways to bridge —
the `SyncVfs` interface is identical; only the backing differs:

**(A) Eager — REJECTED (§13.2).** Prefetch into a sync `Map` before the run;
no blocking, no mutex — but not live and needs a known working set. Not used.

**(B) Lazy via a futex — the primary backing.** Run the wasm in a **Worker**.
`Atomics.wait(int32, i, expected)` **synchronously blocks the calling thread**
until another thread `Atomics.notify`s that slot — a futex. It **throws on the
main thread** (can't freeze the UI), so the wasm side must be a worker:

```
 WASI worker (sync wasm)            servicer (main thread / VFS worker)
   fd_read(path):
     {path,len} → SAB
     Atomics.store(ctrl,0,REQ)
     postMessage('go') ───────────▶  onmessage:
     Atomics.wait(ctrl,0,REQ)          bytes = await vfs.readBlob(path)  // async
       … blocked (no spin) …           bytes → SAB; store(ctrl,0,DONE)
       wakes ◀───────────────────────  Atomics.notify(ctrl,0)
     read bytes ← SAB; return          // looks synchronous to the wasm
```

A `SharedArrayBuffer` carries a control word (`Int32Array`) + a data region;
big reads chunk through it. Needs **cross-origin isolation** (COOP/COEP) for
SAB (§20). **Don't hand-roll** — `sync-message`/`comsync` and wa-sqlite's OPFS
VFS implement exactly this futex bridge.

**(C) Suspend instead of block — Asyncify (no mutex).** Make the import
*genuinely async* and suspend the wasm via **Asyncify** (Binaryen stack
unwind/rewind — main-thread, no SAB, but instruments the binary). The wasm
yields to the event loop, the import `await`s, the wasm resumes. wasi-fs-access
ships an asyncified uutils doing this. *(JSPI would do the same with no
instrumentation but is dropped — Chrome-only, not in Bun/JSC.)*

**Prefetch (A) is rejected (§13.2), so v1 is lazy from the start: (B) or (C).**
(B) keeps binaries pristine + gives concurrency/interactivity but needs
COOP/COEP; (C) avoids COOP/COEP but needs Asyncify instrumentation +
main-thread. The B-vs-C call is the §20 open decision.

---

## 14. Real coreutils via uutils (Rust → wasm32-wasi)

**Decision:** target [uutils/coreutils][uutils], a Rust reimplementation of
the GNU coreutils, compiled to `wasm32-wasi` as a single **multicall**
binary (`coreutils ls …`, dispatched on `argv`), mounted as `/bin/coreutils`
with applet symlinks (`/bin/ls` → `coreutils ls`).

### 14.0 uutils vs BusyBox

Worth weighing, since BusyBox bundles a shell + `grep`/`sed`/`awk` that uutils
lacks. The tradeoff is **build difficulty vs. coverage**:

| | **uutils** (Rust) | **BusyBox** (C) |
|---|---|---|
| WASI build | `cargo build --target wasm32-wasip1` — the cleanest wasm path; std has real wasi support | autotools + wasi-sdk/clang + wasi-libc; heavy Linux-isms (`fork`/`exec`, `ioctl`, signals, `/proc`, termios, sockets) need patching/pruning to link & run |
| One artifact | multicall coreutils only | multicall **incl. `sh`, `grep`, `sed`, `awk`, `vi`** |
| Maturity on WASI | actively built/tested for wasm | partial, patched community ports |
| License | MIT | GPLv2 |

So BusyBox is **not actually easier to *start* with**: its value (`sh` +
`grep`/`sed`/`awk` in one blob) is exactly the *interactive* surface that
needs the worker+SAB model (§15) — a BusyBox `sh` blocks on stdin — so it
can't accelerate Phases 1–2, and its C/WASI build is the harder one. uutils,
by contrast, gives us the non-interactive file/text utils we want first, on
the easier toolchain.

**Recommendation:** uutils for the coreutils artifact now; revisit BusyBox (or
a dedicated `sh.wasm` + `ripgrep.wasm`/`sed.wasm`) once the interactive worker
model exists and we specifically want a real in-blob shell + grep/sed/awk.
Neither changes Phase 1, whose only JS commands are the shell intrinsics (§11).

### 14.1 Why uutils

- **Cleanest toolchain.** `cargo build --target wasm32-wasip1` is the least
  painful wasm path of the options (vs. autotools+wasi-sdk for GNU/busybox).
- **Multicall = one artifact.** One `.wasm` provides `ls cat cp mv rm mkdir
  wc head tail sort uniq cut tr seq printf echo basename dirname …` —
  loaded once, dispatched by `argv[0]`/first arg, like busybox.
- **MIT-licensed**, actively maintained, good WASI track record.

### 14.2 Coverage & gaps (honest)

WASI preview1 lacks users/groups, real `ioctl`, signals, process spawning,
and (standard) sockets. So:
- **Work well:** the file/text utils we actually want — `ls cat cp mv rm
  mkdir touch wc head tail sort uniq cut tr seq printf echo true false yes
  basename dirname realpath stat`.
- **Degraded/meaningless:** `chmod/chown/id/who` (no uid-gid model — map to
  no-ops or VFS-policy-aware stubs), `date -s`, anything needing tty ioctls
  (use the `$COLUMNS`/`$LINES` env fallback, §7.3).
- **Not in coreutils at all:** `grep`, `sed`, `awk` — separate projects.
  v1 keeps the JS `grep` builtin; later we can vendor `ripgrep`→wasi (for
  grep) and/or a `sed`/`awk` wasm as additional `/bin` programs. Out of scope
  for the coreutils artifact.

### 14.3 Build (`vendor/coreutils/build.sh`) — now on the critical path

Skipping the JS-only phase puts the uutils artifact on the **Phase-1 critical
path**: it's the *first* real command the terminal runs. Good news from prior
art (§22): **this artifact already exists upstream.** uutils ships a
`wasm32-wasip1` multicall build behind the **`feat_wasm`** feature gate (70+
utils), and their own browser **playground** drives it with a minimal JS shell
over `browser_wasi_shim` — i.e. nearly our exact stack. So sourcing is
low-risk; the only blocker is that the Rust toolchain **isn't in the cloud
container** (same constraint as Ghostty). So:
- I'll author `vendor/coreutils/build.sh` + `SOURCE.md` following the
  self-contained-build precedent (`vendor/doom/build.sh`,
  `vendor/wren/build.sh`): pin an upstream commit, `rustup target add
  wasm32-wasip1`, `cargo build --release --features feat_wasm`, emit
  `coreutils.wasm` + provenance. (Or lift the playground's prebuilt artifact.)
- **You run it (or provide the prebuilt `coreutils.wasm`)**, I vendor the
  artifact and wire `/bin`. The committed `.wasm` runs as-is; the toolchain
  is only needed to *rebuild*, exactly like doom/wren today.
- **Developing before the artifact lands:** the WASI host + `SyncVfs` bridge
  (§13) don't need uutils specifically — they need *a* `wasm32-wasi` binary.
  I validate them against a tiny known test binary (e.g. a 20-line Rust/Zig
  `cat`/`ls`, or an off-the-shelf prebuilt wasi test program) seeded into a
  VFS subtree, so steps 1–5 of §19 are fully testable in-session; only the
  final "real uutils on `/bin`" wiring waits on the artifact.

### 14.4 Mounting `/bin`

`/bin` is a VFS listing mount (or a static manifest the kernel reads) of
applet names → `(coreutils.wasm, appletArg)`. `spawn` resolution: builtin
table first (fast JS path), then `/bin` → WASI host with the multicall module
+ `argv` rewritten to `["coreutils", applet, …args]`. Lazy-load the `.wasm`
once on first `/bin` hit; cache the compiled `WebAssembly.Module`.

---

## 15. Interactive WASI programs (folded into the v1 backing)

Because v1 drops prefetch for a **lazy** backing (§13.2), interactivity largely
**comes for free with the same mechanism** — there is no separate "interactive
phase". The same blocking-bridge that serves the live FS serves streaming
stdin, long-running programs, and `^C`:
- **under (B)** the worker's futex that blocks on `fd_read` of the VFS *also*
  blocks on `fd_read` of stdin (fed from the pty), and `^C` = terminate +
  respawn the worker — so a REPL / `vi` / streaming `cat` work with no extra
  machinery;
- **under (C)** the same Asyncify suspend covers stdin reads too.

The two underlying techniques (recorded for the §20 B-vs-C decision and §13.5):

**Route 1 — Asyncify (main thread, no SAB).** Instrument the wasm binary
(Binaryen `--asyncify`) so a host import can suspend the wasm stack, run an
async JS operation (`await vfs.readBlob`, or await the next tty line), and
resume. This is exactly how GoogleChromeLabs' **wasi-fs-access** runs an
asyncified uutils/coreutils against the async File System Access API — *on the
main thread, with no SharedArrayBuffer and no cross-origin isolation*. Cost:
the binary grows and slows (asyncify instrumentation), and uutils would need an
`--asyncify` post-build pass (`uutils.async.wasm` in their repo is precedent).

**Route 2 — Worker + SAB.** Run the WASI instance in a **Web Worker**;
`fd_read` blocks the *worker* on `Atomics.wait` until the main thread posts tty
input / VFS bytes into a `SharedArrayBuffer`. This is how **WebAssembly.sh**
(Wasmer) and OPFS-backed SQLite VFSs work. No binary instrumentation, true
parallelism, and clean `^C` (terminate + respawn the worker) — but needs
cross-origin isolation (COOP/COEP) for SAB.

Either route (the *same* one chosen for the lazy `SyncVfs`, §13.2):
- gives the **live lazy VFS** view (no prefetch),
- **unblocks streaming stdin** → real interactive programs (`vi`, a REPL),
- enables **concurrent pipelines** (under B) and clean `^C`.

**Tradeoff (the §20 B-vs-C decision):** worker+SAB (B) keeps binaries pristine,
runs off-thread, gives real concurrency + preemptible `^C`, but needs site-wide
COOP/COEP; Asyncify (C) avoids the headers but instruments every binary and runs
on the main thread (jank/no-preempt on heavy commands). **Recommendation: (B)**
— it's the genuine substrate and the
FS, stdin, and concurrency all fall out of one mechanism.

Note the **JS shell still drives the prompt REPL** regardless — it's JS, so it
awaits the next tty line natively. The lazy backing is what makes the *WASI
programs* it spawns interactive- and stream-capable from v1, not just filters.

---

## 16. The terminal app


**Scrollback Find (shipped).** Each tab has an independent Find bar, opened by
Cmd+F / Ctrl+Shift+F. Enter/F3 advances, Shift+Enter /
Shift+F3 goes back, and Escape closes the bar and returns focus to the terminal.
Navigation wraps and the bar reports the active match count or “No matches”.
Ctrl+F remains a shell editing key. Queries are literal, case-insensitive, and
normalized to NFC; the selected match is highlighted with the renderer's native
selection. Closing clears that selection but retains the tab's query.

`apps/terminal/find.ts` uses the semantic `TerminalSurface.search` action and
`onSearchChange` event; it has no DOM or vendor access. Both renderers use the
shared `ScrollbackSearch` controller over their parsed cell buffers, including
retained history and the active alternate screen. Soft wraps join into logical
lines; hard newlines stay separate. UTF-16 search offsets map back to physical
cells, preserving wide and combining characters. No raw-output shadow log is
kept, so cursor erasure and escape sequences cannot create phantom matches.

Searches debounce typing/output, yield between small scan batches, and discard
cancelled results. Resize and parsed output invalidate the results. Refreshing
matches does not force the viewport to the active match; explicit navigation
does. Ghostty enables its existing `preserveScrollOnWrite` option. The source
bridge now exposes wrapped history rows/full graphemes and absolute-buffer
programmatic selections; these generic fixes live in `codebutler/ghostty-web`.
The engine commit and WASM are unchanged. Search covers the retained 2,000-row
history, not output already evicted from the terminal. There is no regex mode
or all-match decoration layer in this change.

An **sdk/gui toolkit app** (`apps/terminal/`, all-TypeScript — ported off the
classic template.html/style.css path), factory pattern, shadow-DOM isolated.
The chrome is the toolkit's **`DocumentLayout`** widget (`sdk/gui/internal/
widgets/document-layout.ts`) in `view.ts` over the reactive tab model in
`store.ts`: the widget owns the strips AND the panes it hosts, so the app
answers `onPaneNeeded(id)` with `paneContent(id, screen)` and never parents a
screen itself.
Tabs sit in GROUPS the user can split side by side or stacked (drag a tab to a
pane's edge band, or the tab menu's Split Right / Split Down); each group's
strip ends in the "+" button when it has the focus. The
irreducibly-DOM/WebGL half (renderer screens, WASI sessions, keyboard focus,
the OSC-133 gutter, the visual bell) lives inside those panes, behind the
`TerminalSurface` capability. Tabs, the tab lists and the panes carry real
`tab`/`tablist`/`tabpanel` semantics (each group is a labelled group), which
the pre-toolkit strip did not expose at all. Pure metadata + the defaults parser are the bun-tested
`terminal-model.ts`. Per the app model:

- **Manifest** (`manifest.js`): `{ label: "Terminal", kind: "app", category:
  "system", icon: "px-terminal", keywords: ["shell","cli","bash","console"],
  module: () => import("./index.ts") }`. Registered in `app-registry.js`.
  (`px-terminal` glyph already exists.)
- **Caching:** *no* singleton/instanceKey — each launch opens a **new**
  terminal window (its own tab set), via `mountToolkitWindow`, like Filer's
  new-folder-per-launch. Multiple terminals are independent sessions.
- **Tabs drag within a window, BETWEEN windows, and OFF onto the desktop.**
  Every Terminal window's layout shares the drag key `"terminal"`; the
  toolkit's coordinator (`sdk/gui/internal/document-drag.ts`) finds the
  frontmost window under the pointer (`sdk/platform/window-stack.ts`, installed
  by the shell) and, for a drop in another Terminal window, calls that window's
  `onAdopt({ tab, from })`. The move TRANSFERS THE LIVE TAB, it does not
  re-spawn: `index.ts` finds the driver that owns the tab, `detachTab(id)`
  takes its record (and the heavy session/renderer record) out of that store,
  and `adoptTab()` adds it to the receiving store — while the layouts hand the
  pane itself across (the source parks it for a microtask, the receiver claims
  it), so the shell session and renderer keep running with their scrollback.
  The receiving layout places the tab where it was dropped (a strip position,
  a join, or a new split) and raises its window. A drop on the bare desktop or
  another app's window tears the tab off: the layout's `onTearOff` request opens a
  fresh Terminal window at the drop point with no first tab and adopts the
  dragged one. Emptying the source window closes it, browser-style. Tab ids
  are therefore minted per-store with a window prefix (`w<seq>t<n>`, the
  prefix handed in from the app's `create()` closure) so an adopted tab can't
  collide with its new home's ids. Tab NUMBERS are per-window: on adopt, a
  number the destination already shows is replaced with a fresh one
  (re-labelling the tab if it was still wearing the number as its fallback
  title), otherwise `store.reserveNumber` just stops that number being
  re-issued later. Callbacks that must follow the tab rather than the window
  are bound accordingly — the OSC title writes through the tab record (not a
  store lookup) and the keyboard shortcuts are re-bound to the receiving
  driver — and a tab detached while its shell is still opening finishes wiring
  in its new home instead of being killed by the donor's continuation
  (`rec.closed` distinguishes "left" from "closed"). Ctrl+Tab cycles the
  focused group's strip; closing a tab activates its neighbour in the same
  group (the layout chooses and writes `activeId`).
- **A pane refits from its OWN box settling, not from the well's.** Each tab's
  screen carries an `onResize` that fits that tab's `TerminalSurface`
  (`terminal-window.ts`). This is the only cue that is honest about when a
  measurement is meaningful: `activate()` also fits synchronously, which is
  right for a pane already laid out but a tick early for one that was just
  (re)parented — the cross-window adopt path, where an unrefitted pane keeps
  the 1-cell backing store it measured while detached and renders as a blur.
  The handler skips zero-size reports (a hidden or in-flight pane) and tolerates
  a throw, because a pane mid-move sits between renderer attachments and its
  landing produces the resize that fits it. Its guards are **rec-owned**
  (`rec.closed` / `rec.isActive()`, re-pointed by `bindOwner`) rather than
  driver-owned: an adopted pane outlives the driver that built it, so a
  `disposed` check there would silently kill the refit of a tab whose origin
  window closed behind it. There is deliberately NO well-level resize→fit — it
  fires for the same window resizes but cannot tell a pane that is merely
  between attachments from one that is ready, and an unguarded fit from there
  BSODs the desktop the first time a new tab is opened.
- **`create()`** (in the DOM-free `index.ts`) returns `{ show, hide, isVisible,
  onQuit, openWith }`:
  - `show()` → `mountToolkitWindow({ app:"terminal", width:720, height:440 },
    buildTerminalView)`; the driver opens each tab's renderer over a
    **`TerminalSession`** backend and wires renderer↔session (§6). The driver
    adopts `vendor/xterm/xterm.css` into the shadow root itself (a toolkit
    window adopts only the base sheets) — without it xterm's off-screen
    `.xterm-char-measure-element` renders as visible garbage.
  - `openWith({ shell })` → published intent (the Linux app opens a `linux` tab).
  - `onQuit()` → per-window `driver.teardown()` (`session.kill()` + dispose the
    renderer); the per-close SIGHUP runs on `TOPIC_BEFORE_CLOSE`. **Audio/timers/
    wasm teardown belongs here, not `hide()`.**
- **Renderer *and* backend are both swappable.** The app is backend-agnostic
  plumbing over a byte-duplex `TerminalSession { write, onData, resize, kill }`.
  The V1 backend opens a pty + starts the JS shell (`session` = the pty
  master); the wiring is the ~4 lines in §6 with `session` in place of `pty`.
  This is the seam V2 reuses (§21.1): a linux-wasm console is just another
  `TerminalSession`, so the *same app + renderer + window* front-ends both —
  surfaced as session profiles ("Yore Shell" vs "Linux") or two registry entries.
  Factor the app as `renderer + TerminalSession` from the start so V2 is a
  backend swap, not a rewrite.
- **Resources via `getProc("terminal")`** so kill-path teardown works even if
  `onQuit` is skipped.
- **Shadow-DOM specifics:** query through `root`; freeze nothing global; the
  renderer canvas focus management mirrors doom's (refocus on
  `pointerdown`/`focusin` within the `yore-window`, §doom engine precedent).
  CSS adopted into the shadow via `styles:[importCss(...)]`; colors/cursors
  from tokens — no hand-rolled palette.

---

## 17. Lifecycle & cleanup

- **Kernel** is a long-lived singleton service; `quit()` SIGKILLs all
  processes and is exposed via the Internals Stop button.
- **Each terminal window** owns one pty + one shell process tree. Closing the
  window (`onQuit`) hangs up that session only; other terminals and the
  kernel survive.
- **Each terminal surface** leases a shared session by widget identity. Moving
  between roots/renderers in one commit retains the worker, selection and
  scrollback. The final lease release retires the worker in a microtask;
  renderer disposal also releases image resources, listeners and cursor timers.
  Host shutdown cancels pending delivery and awaits native worker exit.
- **WASI runs** execute in a worker (§13.2 B), one wasm instance per spawn;
  the host disposes it (and may recycle the worker) on exit. Compiled
  `WebAssembly.Module`s (coreutils.wasm) are cached across spawns.
- **All intervals/listeners** go through `getProc(...)` handles so
  `killApp("terminal")` / `kernel.quit()` reclaim everything; closure-local
  state only (no module-level mutable state per the app rules), except the
  intentional kernel singleton (a cross-app service, the sanctioned
  exception).

---

## 18. Testing strategy

Use targeted tests for the touched subsystem. The shared VT and actual WASM
run in Bun; browser verification uses the repository-pinned `agent-browser`.

- `bun test sdk/platform/terminal` covers native VT cells, marks/selection after
  trim and reflow, shared protocols/search, console policy and worker adoption.
- `bun test sdk/platform/renderer/skia-terminal.test.ts` exercises a real worker
  and CanvasKit pixels: ANSI backgrounds, selection, Kitty images and text/IME.
- `scripts/native/terminal-gpu.test.ts` is the opt-in SDL/Metal shell journey,
  requiring a current verified native FFI cache.
- `bun scripts/renderer/measure-terminal.mjs <session> <url>` compares DOM
  keydown-to-marker-draw latency and 10,000-line burst throughput. Run the same
  script against this branch and an origin/main reference server, with no other
  local tests running. It reports medians, p95 and synchronous write blocking.

The broader subsystem test inventory remains:

- **`bun test` (pure, headless, dependency-light):**
  - `sdk/system/kernel/internal/wasi/sh-boot-smoke.test.ts` — sh.wasm's import
    surface and a builtin run, headless.
  - `sdk/system/kernel/internal/tty/line-discipline.test.ts` — cooked-mode editing, control-char →
    signal mapping, echo policy.
  - `sdk/system/kernel/internal/stream.test.ts` — EOF, backpressure, async iteration, pipe
    fan-out.
  - `js/kernel/wasi/vfs-bridge.test.js` — the snapshot/diff tree algorithm
    (pure part), no IDB.
  These modules must import cleanly with no DOM/IDB at module load
  (CLAUDE.md leaf-module rule).
- **Playwright (headless Chromium, `dev-server.py`):**
  - Launch terminal via `openApp("terminal")`; type `ls /Home`, assert
    rendered grid; `mkdir /Home/x && ls /Home` round-trips the VFS;
    `open calc` opens the Calc window; `^C` interrupts a builtin.
  - Screenshot before/after for the app UI (CLAUDE.md visual rule), comparing
    the shared DOM painter with the reference and exercising the Skia host.
- **WASI bridge integration (Phase 1, core):** a tiny known `wasm32-wasi`
  test binary (e.g. a 20-line Rust `cat`) exercised against a seeded VFS
  subtree to validate the lazy `SyncVfs` (live reads/writes + an unknown-
  working-set walk) end to end — this is how we prove the engine before the
  uutils artifact (or Ghostty) exists.
- **The whole *engine* runs headless in Bun — including route B.** Bun (JSC) has
  Workers + `SharedArrayBuffer` + `Atomics.wait` + `WebAssembly` natively, and
  **no COOP/COEP is needed in Bun**, so the worker+SAB futer host *and real
  uutils* run under `bun test`. Back the `vfs.*` interface with an in-memory/`fs`
  adapter (no IDB) and drive the stack through a **fake `TerminalSession`** (feed
  bytes, capture bytes): a full `ls /Home`/`mkdir`+round-trip/`echo|grep`
  integration test runs with zero pixels. So Bun covers streams, pty, parser,
  expand, exec, readline, kernel/spawn, the WASI host + futer + real uutils, and
  devfs. **Only the UI needs a browser** (the yore-window app, xterm/Ghostty
  *rendering*, tray/Internals, and the real IDB-backed VFS) → Playwright. Build
  in Bun first; gate the browser to the end.

---

## 19. Build order / phasing

No JS-only milestone — coreutils are real WASI from the first runnable build.

**Phase 1 — the real substrate (steps 1–5 testable in-session; 6–7 need artifacts):**
1. `vendor/wasi/` — decouple the bjorn3 shim from flite into its own
   subvendor (no new dep; reuse `vendor/package.json`).
2. `sdk/system/kernel/internal/stream.ts` + `sdk/system/kernel/internal/tty/` (pty + line discipline) + `bun` tests.
3. `sdk/system/kernel/internal/` process model + `spawn` (intrinsic **and** WASI paths) +
   `pipe` + **devfs** (`/dev/null`…) + service registration; surface in
   Internals.
4. **`sdk/system/kernel/internal/wasi/` host + lazy live `SyncVfs` bridge** (§13; worker+SAB
   futex — §20 decision: route B) + pure codec/handle-table tests; validate
   end-to-end against a tiny known `wasm32-wasi` test binary that reads/writes a
   live VFS subtree (incl. an unknown-working-set walk like a mini `find`).
   Dev-tested with `dev-server.py` setting COOP/COEP; production COEP waits on
   #72 (vendor CDN deps).
5. `sdk/lib/sh/internal/` — parser (bash-parser wrapper) + expansion pipeline + **exec**
   (pipelines, redirection/fd-dup, control flow, functions, `$()`/subshells) +
   **readline** (history, tab-completion, `^R`, `PS2`) + the JS **shell
   intrinsics** (`cd`/`export`/`alias`/`jobs`/`open`/`quit`, §11–12) + tests.
   Scope per the §10.9 v1 column. No JS coreutils.
6. Vendor **`coreutils.wasm`** (you build/provide, §14.3); mount uutils
   applets on `/bin`. → real `ls`/`cat`/`cp`/… running over the VFS.
7. `apps/terminal/` + renderer (xterm.js dev-harness now, or
   `renderer-ghostty.ts` if the artifact is already in hand); wire
   renderer↔pty↔shell.
   → **A real terminal running real coreutils on a real tty/process service.**

**Phase 2 — real renderer (if not folded into step 7):**
8. Drop in provided `vendor/ghostty/`; `renderer-ghostty.ts` adapter against
   the unchanged `GhosttyTerminal` interface.

(The worker + SAB lazy backing, streaming stdin, true `^C`, and COOP/COEP are
**Phase 1** now — folded into step 4, since prefetch is rejected.)

**Phase 3 — breadth (in progress — the live record is §23):**
9. Additional `/bin` wasm: `grep`/`sed`/`awk` (ripgrep→wasi, etc.); a real
   `sh.wasm` (option B, §10.0) if bit-for-bit shell compat is ever wanted.
   — **Done:** `busybox.wasm` (grep/sed/awk, #94) + `sh.wasm` (`ash`, #102).
10. Full-screen TUI programs (`vi`, buzzs) on the raw-mode + resize path.
    — **Next (#91 item 3).**

Steps 1–5 + the bridge are the genuinely interesting engine and are buildable
in-session; the artifacts (uutils, Ghostty) gate only the final wiring.

---

## 20. Open questions

1. **[DECIDED] Lazy backing: route B (worker + SAB futex).**
   WASI runs in a Worker; every `fd_read`/`path_open`/stdin read blocks on an
   `Atomics.wait` futex while the main thread services the async `vfs.readBlob`
   (§13.5 B). Chosen over C-Asyncify because it runs **unmodified uutils**,
   **off the main thread** (no UI jank on heavy commands), is **preemptible**
   (`worker.terminate()` for a real `^C`), gives concurrent pipelines, and is
   **testable headless under `bun`** (JSC has Workers+SAB+Atomics). Prefetch
   (A) and JSPI are rejected (§13.2).
   - **Cost = cross-origin isolation** (`COOP: same-origin` + `COEP`). The audit
     showed **no app needs cross-origin content** — the only `require-corp`
     casualties are CDN-loaded code/fonts in the shell, vendored away by
     **#72** (Google Fonts, Tone.js, matter-js, @tonejs/midi, js-synthesizer).
     web-llm (CORS) and trystero/WebRTC (WS/RTC) are COEP-exempt. So once #72
     lands, COEP has **zero breakage**.
   - **Prerequisite:** issue #72 (vendor CDN deps) before flipping COEP on in
     production; `dev-server.py` sets the headers locally for in-session dev.
     GitHub Pages can't set headers → use `coi-serviceworker` in prod.
2. **`/bin` representation.** Real VFS listing mount under `/bin` vs. a
   kernel-internal manifest the shell consults? Leaning manifest (no VFS
   write policy questions, no user-visible clutter) unless you want `/bin`
   browsable in Filer.
3. **Bootstrapping before artifacts.** Phase-1 steps 1–5 are validated with a
   tiny throwaway `wasm32-wasi` test binary (§14.3) and the xterm.js renderer.
   Do you want to provide the uutils `coreutils.wasm` (and Ghostty) early so
   step 6–7 wiring isn't blocked, or should I land the engine + tests first
   and wire the real artifacts when they arrive? (Resolution itself is now
   unambiguous — intrinsics like `cd` can't collide with `/bin`, so there's no
   builtin-vs-coreutil precedence question left.)
4. **Per-syscall latency** of the lazy backing (§13.2 B): each `fd_read`/
   `path_open` is a futex round-trip. Fine for interactive use; for big
   sequential reads, service whole chunks per trip (and consider OPFS sync
   handles, §13.2) so throughput stays reasonable. (The old `cp -r` /
   working-set-memory worry is gone with prefetch.)
5. **Persistence of shell state.** History/env/cwd per terminal — persist to
   `localStorage`/VFS across reloads (like document drafts), or ephemeral?
6. **uutils feature trim.** Which applets to compile in (binary size vs.
   coverage)? Proposed: the file/text core in §14.2, drop the
   uid-gid/time/tty-bound ones.

---

## 21. Deferred / future

- **A real `sh.wasm`** replacing the JS shell once the worker model lands —
  via option (B) in §10.0 (busybox `ash` patched to call the kernel's
  `yore_spawn`/`cb_wait`/`cb_pipe` host imports + asyncify for blocking reads),
  giving full POSIX grammar over the same kernel. The JS shell's job is to be
  replaceable. — **Shipped (#102), as an *optional tab* not a replacement:
  BusyBox `ash` over `yore_spawn`/`yore_spawn_pipeline` on the worker+SAB futex (not
  asyncify); the JS shell stays the default. See §23.3.**
- **`grep`/`sed`/`awk`** as additional `/bin` wasm (ripgrep→wasi, etc.). —
  **Shipped (#94): one BusyBox `busybox.wasm` multicall provides all three. See §23.1.**
- **Full-screen TUI programs** (`vi`, `htop`-style) once raw mode + worker +
  resize plumbing are all in. — **Next: #91 item 3 (`vi`); the cooked-mode line
  discipline (§23.3, M2c) is the first piece.**
- **Richer Internals integration** — a real per-process tree fed by
  `kernel.list()`, with per-process Quit/Kill, ps/top parity.
- **Pipes to/from apps** — e.g. `cat note.txt | open -a notes`, or an app
  publishing a stdin sink, bridging the CLI and GUI worlds.
- **Networking** — any networked CLI capability rides **YoreNet**
  (`sdk/system/yorenet.ts` / trystero), never external sockets/relays (pc stays
  self-contained). Well past v1.
- **Remote terminals over the internal network stack** (no SSH, no relay — pc
  stays self-contained on YoreNet). A **`RemoteSession`** `TerminalSession`
  backend (§16) over a **WebRTC data channel** (trystero, `sdk/system/yorenet.ts`) to a
  peer's shell server: your Ed25519 **identity *is* the key**, the Buddies roster
  is known-hosts, DTLS encrypts, and it's consent-gated like an incoming IM. It
  reuses the session seam + identity + network stack, gives you the peer's shell
  with no SSH crypto, and the *same* mechanism front-ends a remote **Linux
  console** in V2. (External/real-SSH-to-the-internet is explicitly **not** a
  goal — remote access is pc↔pc only.)
- **Scripting** — `#!/bin/sh` script files from the VFS, droplet-style, tying
  into the existing cross-app scripting surface (`docs/cross-app-scripting.md`).

### 21.1 V2 — real Linux (linux-wasm), VFS over 9P, Nix on demand

A real Linux kernel ([linux-wasm](https://joelseverin.github.io/linux-wasm/))
as a Yore app, with Yore's VFS mounted into it over **9P** and **Nix** for
compile-on-demand "run anything," **reusing the V1 terminal app** via the
`TerminalSession` seam (§16). Real kernel ⇒ real `fork`/`exec`/`clone` (the WASI
fork wall, §10.0, simply doesn't exist). Shares the VFS and the #72 cross-origin
isolation prerequisite with V1.

→ **Full design: `docs/linux.md`** (and its tracking issue). It covers the
kernel, the cross-compile-to-wasm userspace model, host-instantiated `exec`, the
9P server + transport, control-file desktop handoff, Nix compile-on-demand, the
networking hurdle, phasing, and open questions. V1 ships now and stays as-is.

---

## 22. Prior art & references

A web survey (June 2026) of everyone who's built adjacent things. The headline:
**our exact approach is proven** — the uutils playground is nearly this design,
and the Ghostty web renderer exists with the API we want. The novel parts are
the integration (real pty + our process-service + VFS-backed `SyncVfs` +
desktop handoffs), not the primitives.

### 22.1 The realism spectrum

In-browser "run real commands" projects fall on a spectrum from full machine
emulation to native-WASI. We sit deliberately at the lightweight, integrated
end:

| Tier | Examples | How | Trade |
|---|---|---|---|
| **Full machine emulation** | [v86][v86], [CheerpX / WebVM][webvm], [container2wasm][c2w] | JIT/emulate an x86/RISC-V CPU + Linux syscalls; run *unmodified* Debian + real bash/coreutils | Total fidelity (real bash, fork, everything) but huge images (WebVM ≈ full Debian), slower, and a **sealed VM** with its own FS — no integration with our VFS/registry |
| **WASIX runtime** | [WebAssembly.sh][washsh] / [@wasmer/sdk][wasix] | extended WASI ABI (fork/exec/threads/sockets/TTY); real bash, pipes via Comlink workers | Real POSIX, but a whole runtime + its own FS, needs SAB; sandbox can't reach our desktop. = our **option (A)** (§10.0) |
| **Native-WASI + JS shell** ← us | **[uutils playground][uup]**, [wasi-fs-access][wfa], [jswasi][jsw] | `browser_wasi_shim` + a multicall coreutils `.wasm`, a minimal JS shell wiring pipes per command | Lightest; integrates a real FS; no fork (spawn model). Exactly our plan |
| **Renderer** | **[ghostty-web][gw]**, [xterm.js][xtj] | VT emulator in the page | ghostty-web = Ghostty's Zig parser → wasm, xterm.js-compatible API |

### 22.2 Direct precedent — the uutils playground

The single closest prior art. Per uutils' own writeup: *"a minimal JavaScript
shell parses your input, sets up pipes between stages, and executes each one by
instantiating the WASM binary with the right arguments. A virtual in-memory
filesystem backed by `browser_wasi_shim` provides file I/O. Everything runs
client-side."* And explicitly: *"basic piping and redirection… variable
expansion, globbing, and control flow are… shell features provided by Bash,
Zsh, or similar — not by coreutils."* That is our §9–§11 split verbatim:
**coreutils = the wasm; shell grammar = the (JS) shell.**
- **What they have:** the multicall `wasm32-wasip1` build (`feat_wasm`, 70+
  utils), the shim, the per-command instantiate-with-pipes loop, an in-memory
  FS. Validates §9/§13/§14 and de-risks the artifact.
- **What we add:** a real **pty + line discipline** (they have no tty), the
  **kernel process-service** + Internals visibility, a **VFS-backed `SyncVfs`**
  (theirs is throwaway in-memory), **desktop handoffs** (`open calc`), and the
  **Ghostty** renderer (they use a plain textarea/xterm).

### 22.3 The renderer — source-built libghostty-vt

**Built-in scrollbar suppression:** Yore uses its shared scrollbar and passes
`scrollbar: false` to Ghostty. Every bridge render path must honor that setting,
including synchronous resize and font-change paints. Omitting the opacity
argument on either path restored the renderer's fully visible default; toggling
Find exposed it because the toolbar changes terminal rows.
`scripts/e2e/ghostty-scroll-indicator.js` checks pixels immediately after each
resize/font change, before another animation frame can conceal the flash, and
keeps an explicitly enabled scrollbar as a positive control.

**Selection redraws:** the browser bridge schedules a coalesced animation frame
for every selection invalidation, including drag movement and clearing. It must
not depend on output or cursor blink to repaint. The old no-op invalidation
waited about 540 ms in the measured browser run; the fixed path painted in
11–18 ms. `scripts/e2e/terminal-selection.js` checks real canvas pixels with
blinking both off and on, current drag endpoints, clearing, and event coalescing.
For live diagnosis, set `localStorage["yore.terminal.selectionDebug"]="1"` before
opening Terminal, then inspect `yoreTerminalSelection.dump()`. Its bounded samples
record mouse-to-render delay, event count and visibility, never terminal text;
listeners are removed when the renderer is disposed. The page-level
`yore.canvas.clockDebug` probe distinguishes browser frame stalls from terminal
invalidation delays.


**Maintenance rule: source-only, never npm.** Follow
[vendor/ghostty/README.md](../vendor/ghostty/README.md) to check the true native
upstream, update the codebutler engine fork and bridge submodule, publish exact
source commits, then rebuild and validate both artifacts. Do not reintroduce
the npm dependency, `build.json`, or dist patches. Upstream projects are
read-only; all publishing stays in codebutler-owned repositories.

`vendor/ghostty/build.sh` builds the actual **ghostty-org/ghostty** engine at
`108cacb17ed8990840cd14abfce43d8ed8503ca1` (libghostty-vt 1.0.1, the first
stable C ABI line), with the small freestanding graphics change in
`codebutler/ghostty` at `ae4156359f68d2f3d39fbc55de4bd6e0bc915b70`. It uses
Zig 0.17.0 and Bun;
**no Ghostty npm package or prebuilt upstream WASM is used**. The generated
`ghostty.mjs` loads its neighboring `ghostty-vt.wasm` on the same origin, so
both artifacts remain offline/COEP-safe. Full pins and rebuild instructions:
`vendor/ghostty/SOURCE.md`.

The browser bridge is pinned to `codebutler/ghostty-web` at
`eff0d930eeb42b2ae1c6cab56d29b045d7717986`, based on the native C API work in
`diegosouzapw/ghostty-web`. It retains the xterm-like Terminal/FitAddon API,
but consumes the real upstream constructor, aligned WASM allocator,
render-state/grid APIs, and MODE get/set options. Callback trampolines route
terminal replies back to `onData`, including DA/DSR and graphics queries.
Host URL dispatch is a source-level hook, replacing the old npm dist patch.

**The default Ghostty terminal uses the shared UI scrollbar.** Its platform
wrapper supplies `ScrollbackViewport`, a native scroll container styled by the
same scrollbar sheet as other toolkit controls. A sticky terminal surface and
a virtual history extent map native `scrollTop` to Ghostty's bottom-relative
viewport; output and programmatic navigation synchronize the thumb back to the
engine. The stable gutter is excluded from cell fitting. Canvas CSS dimensions retain
Ghostty's native cell grid; they must not be stretched to `100%` of the host.
Opening Find removes rows, not pixels from each glyph. Any right/bottom remainder
is painted with the engine's resolved background, including OSC 11/111 changes.
History extent and native scroll positions use the same unscaled cell height.
The bridge's fit guard covers only nested resize calls, so successive fits do
not drop a new size during a 50 ms lockout. `scripts/e2e/terminal-cell-sizing.js`
checks Find-sized and sub-cell resizes, stable cell dimensions, scroll mapping,
mouse coordinates and background overrides. No scrollbar colors,
arrow graphics, thumb geometry, or drag behavior are duplicated in the wrapper.
The source bridge's generic `scrollbar: false` option disables its own canvas
bar and hit testing while keeping wheel input and scrolling APIs active.
Mouse reporting listeners attach only to the terminal surface, so native bar
clicks are never sent to applications. Hidden tabs skip fitting until visible,
and rehosting moves the existing scroller and input surface together.

`scripts/e2e/terminal-scrollbars.js` checks the shared skin, range updates,
native/programmatic scroll, wheel and application mouse reporting, alternate
screens, resize, hidden tabs, rehosting, history erase, and Kitty's last column.
For visual/pointer checks launch agent-browser with `--hide-scrollbars false`;
its default hides native scrollbar chrome and invalidates this comparison.

**Kitty graphics now has a complete data path for still images.** Upstream
exposes image bytes and placement geometry, but still gates graphics off on
freestanding targets. The fork enables direct transmissions, rejects file
and shared-memory media before compiling their host-specific code, and uses
Ghostty's existing Wuffs PNG decoder inside WASM. The old timestamp objection
no longer applies to image eviction: current upstream uses generations.
Canvas rendering honors source crops, offsets, z layers and scrollback;
generation-based texture invalidation handles same-ID retransmission.
Image repaint clears underlying pixels before alpha compositing, and removal
retires cached textures. Animation playback is not driven yet.

**Colors also move into the engine.** Native OSC colors and palette overrides
survive desktop theme changes, reset to current defaults, and answer queries
once. This removes the old wrapper color remap that could recolor truecolor
text merely because its RGB matched an initial theme slot.

Regression checks load the actual vendored WASM in
`sdk/platform/vendors/ghostty.test.ts`. For real-browser image/color pixels,
open the app with agent-browser and run:

```sh
bunx agent-browser eval "(async () => (await import('/scripts/e2e/ghostty-graphics.js')).verifyGhosttyGraphics())()"
```

### 22.4 The sync-over-async technique

The core hard problem (sync WASI syscalls ↔ async web I/O) has two proven
solutions, both directly applicable to our `SyncVfs` (§13) and interactivity
(§15):
- **Asyncify** — [GoogleChromeLabs/wasi-fs-access][wfa] (Ingvar Stepanyan) runs
  an **asyncified uutils/coreutils** against the async File System Access API
  *on the main thread, no SAB, no cross-origin isolation*. Their repo even
  ships `uutils.async.wasm` / `coreutils.async.wasm`. This is the precedent
  for our Route 1.
- **Worker + SAB + `Atomics.wait`** — [WebAssembly.sh][washsh] (pipes across
  Comlink workers) and OPFS-backed SQLite VFSs (wa-sqlite). Precedent for our
  Route 2.
- **OPFS `createSyncAccessHandle`** — [native synchronous file I/O][opfs], but
  **dedicated-worker-only**; the "real sync FS" future option in §13.2.

### 22.5 The WASI shim & extensions

*Hook-first vs storage-first / batteries-included* — the axis that decides
whether the embedding app implements the syscalls (and owns the FS/process
model) or the runtime does:

- **[@bjorn3/browser_wasi_shim][shim]** — pure-JS preview1, **hook-first**: we
  already vendor it (via flite). Every `Fd`/`Directory` is a JS object you
  subclass, so the FS *is* whatever you supply. The uutils playground uses this
  exact shim, so coverage is proven adequate. Our substrate.
- **[uwasi][uwasi]** (swiftwasm) — "micro modularized WASI runtime for JS"; the
  hook-first philosophy taken to a modular extreme (plug in each syscall
  implementation). Standard WASI only — no process extensions.
- **[@oligami/browser_wasi_shim-threads][shimt]** — a threads-capable fork of
  the bjorn3 shim; a path to concurrent processes without a full worker rebuild.
- **[WALI — WebAssembly Linux Interface][wali]** (CMU, arXiv 2312.03858) — the
  *purest* expression of "WASIX-but-just-a-bridge": specifies ~150 Linux
  syscalls (incl. process/fork/thread/signal) as **plain wasm host-function
  imports** that *"do not require a custom-built runtime… can be built as an
  extension to any existing runtime."* Exactly the "host implements everything"
  model — but **native-targeted** (passthrough to the real Linux kernel; Rust
  `wasm32-wali-linux-musl`) and 150 syscalls vs. the ~4 we need. No browser/JS
  host of it found, though one is conceivable. Generalizes our option (B).
- **[jswasi][jsw]** (Antmicro) — the closest *browser* instance of a JS-side
  process model: a "kernel" adding process management/signals/char-devices via
  a `wasi_ext_lib` extension, running `wasm32-wasi` executables. But a **full,
  opinionated runtime** with its own FS — you adopt jswasi, you don't implement
  everything against your own VFS. Nearest cousin to our kernel; worth studying
  for its process/fd design.
- **[WASIX][wasix]** — the fork/exec/threads/sockets superset; Wasmer-only,
  **storage-first** runtime (§10.0 A). Confirms why a *stock* real shell needs
  an extended ABI.

**The gap we sit in.** A thin, **hook-first, browser** process-syscall layer
(`yore_spawn`/`cb_wait`/`cb_pipe`) implemented by the *app's own JS* over its
*own VFS* is not a shipped package: WALI generalizes the philosophy (native,
150 syscalls), jswasi instantiates it (but as its own runtime), WASIX does it
batteries-included (storage-first). The reason it's unoccupied is telling —
once you have a JS process orchestrator (which you need anyway), you rarely
expose it *back* to wasm as syscalls; you just drive from JS. That's why the
uutils playground and webassembly.sh never give a wasm program a `spawn`
syscall, and why our Phase-1 JS shell is the pragmatic norm and option (B) the
rarely-trodden path.

### 22.6 Desktop-metaphor peers

- **[daedalOS][dos]** (Dustin Brett) — browser desktop with a terminal; reaches
  "real" commands via **v86 emulation** + xterm.js (the heavy tier), not native
  WASI. Closest product peer; different substrate choice.
- **[Puter][put]** — browser "OS" with a terminal; app-platform focus.

**Net:** no one in the desktop-metaphor space has paired a native-WASI coreutils
shell with a real pty + an OS process model + a Ghostty renderer over an
existing app VFS — but every individual piece has a working precedent, so the
risk is integration, not invention.

### 22.7 Existing JS shells (for the grammar layer)

We don't hand-roll the parser (§10.1). Surveyed:
- **[Phoenix][phx]** (Puter, `src/phoenix`) — a **pure-JS shell** with a
  CST parser, **pipelines built on the Streams API**, and a builtin registry;
  runs in-browser *and* Node. Architecturally **exactly our JS-shell design**,
  already built — strong validation. **But AGPL-3.0**, so a *design reference
  only*, not code we can lift into pc (would force pc to AGPL). Read for ideas.
- **[mvdan/sh][mvsh]** — the gold-standard shell parser **+ interpreter with a
  pluggable `ExecHandler`** (override how commands run); the ideal model, but
  **Go**. Parser-only is shipped as the wasm package **[sh-syntax][shsyn]**
  (permissive); the interpreter isn't packaged for JS.
- **[shell-quote][shq]** (MIT, ~2k dependents) — lightweight tokenizer
  (operators, quoting, env, glob markers). Best pairing with our own executor
  for the minimal v1 grammar.
- **[bash-parser][bp]** (vorpaljs, MIT) — full bash→AST via jison; fuller
  grammar, lightly maintained.
- **[jsash][jsash]** — a one-commit stub ("port ash to JS"); not usable.

**Verdict:** no permissively-licensed turnkey JS shell drops in. Reuse a
*parser* and write only the **executor** (Streams pipelines + builtin registry
+ dispatch to `kernel.spawn`) — which is inherently ours anyway (it talks to
our kernel/VFS/registry: `open calc`, `cd`, pty wiring). Phoenix is the
blueprint; the parser is the off-the-shelf part. **Parser chosen: bash-parser**
(or `@ein/bash-parser`) — a spike (§10.1) showed shell-quote eagerly expands
and flattens (destroying `$VAR`/`$()` and all structure), while bash-parser
yields a real AST with *marked, deferred* expansions + incomplete-input
detection for the REPL.

[v86]: https://github.com/copy/v86
[webvm]: https://github.com/leaningtech/webvm
[c2w]: https://github.com/container2wasm/container2wasm
[washsh]: https://github.com/wasmerio/webassembly.sh
[wasix]: https://wasix.org/
[uup]: https://uutils.github.io/playground/
[wfa]: https://github.com/GoogleChromeLabs/wasi-fs-access
[jsw]: https://antmicro.com/blog/2024/03/introducing-jswasi-a-wasm-runtime-for-browsers/
[gw]: https://github.com/coder/ghostty-web
[xtj]: https://github.com/xtermjs/xterm.js
[shim]: https://github.com/bjorn3/browser_wasi_shim
[shimt]: https://www.npmjs.com/package/@oligami/browser_wasi_shim-threads
[uwasi]: https://github.com/swiftwasm/uwasi
[wali]: https://github.com/arjunr2/WALI
[opfs]: https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createSyncAccessHandle
[phx]: https://github.com/HeyPuter/puter/tree/main/src/phoenix
[mvsh]: https://github.com/mvdan/sh
[shsyn]: https://github.com/un-ts/sh-syntax
[shq]: https://github.com/ljharb/shell-quote
[bp]: https://github.com/vorpaljs/bash-parser
[jsash]: https://github.com/KernelDeimos/jsash
[dos]: https://github.com/DustinBrett/daedalOS
[put]: https://puter.com/

---

## 23. Phase 3 — terminal breadth: grep/sed/awk, the worker COEP fix & real ash (#91)

Issue **#91** ("terminal breadth") grows the V1 substrate (§1–22) outward along
the §19 *Phase 3* axis without disturbing the JS-shell-is-default decision
(§10.0): (1) `grep`/`sed`/`awk` as real wasm, (2) an optional real `sh.wasm`
shell, (3) full-screen TUIs (`vi`). It is **breadth on the V1 engine** — *not*
the real-Linux V2 (`docs/linux.md`, §21.1). This section is the running record;
**update it as work lands.** Status legend: ✅ shipped · 🚧 in progress · ⏭ next ·
⛔ permanently out.

The work spans these PRs off `main`:

| PR / branch | Item | State |
|----|------|-------|
| **#94** | `grep`/`sed`/`awk` → `vendor/busybox/busybox.wasm` (multicall, mounted on `/bin`) | ✅ shipped |
| **#95** | `sdk/platform/make-worker.ts` — module workers that load under `coi-serviceworker` COEP | ✅ shipped |
| **#102** | real BusyBox `ash` (`vendor/busybox/sh.wasm`) via the `yore_spawn` host bridge (= §10.0 option B) | ✅ M2a/M2b/M2c/M3a/M3b/M4/M4c/M5 shipped |
| **#143** | ash `cd` propagates to spawned externals — `yore_spawn` bridge carries ash's cwd (M4c) | ✅ shipped |
| **#167** | concurrent streaming pipelines in the ash tab (M5, #106 item 3) | ✅ shipped |
| **#171** | shared desktop host-command registry — `open`/`quit` in the ash tab (#106 item 5, §23.6) | ✅ shipped |
| M6 | **fork-without-exec via forkshell** — subshells, `$(shell-code)`, `&`, builtins in pipelines (#106 item 1, §23.4) | ✅ shipped |
| M7 | **job control via deferred service** — `$!`/`jobs`/`wait`/`kill`, `^C`, `^Z`/`fg`/`bg`, blocking stdout (#180, §23.4) | ✅ shipped |
| M7b | **live signal/trap delivery** — SAB pending-signal cell → ash's own `signal_handler`/`dotrap` (#180, §23.4) | ✅ shipped |
| M8 | **heredocs** (`yore.here_fd` in-memory fd + op-3 external stdin) + **/dev/null** adapter view (#182 items 1–2) | ✅ shipped |
| M9 | **truthful isatty** for pipeline/capture stages + **real `read -t`** (timed futex poll) + boot smoke + CI rebuild gate (#181, #182 items 3/5) | ✅ shipped |
| M10 | **ash is the DEFAULT shell** — JS-shell readline fronts ash; §10.0 reversed (§23.7) | ✅ shipped |
| M11 | **network utils** — the WASI net bridge + real `curl`, routed through the vnet lwIP stack (§23.10) | ✅ curl + busybox `telnet` shipped; `ssh` is a Go client (`vendor/ssh-client/`); `ping` is a JS command (vnet ICMP + YoreNet echo, §23.10); `ifconfig` is a JS command (read-only interface report, §23.10); busybox `wget`/`nslookup` still open |
| `claude/sh-wasm-m2b` | full-screen `vi` — raw mode + `poll()` shim (§23.5), #91 item 3 | ✅ works in the ash + JS-shell (default) + Ghostty tabs; arrow keys land via `yore.poll_stdin` (#112); resize-mid-edit reflows live via `yore.get_winsize` + NUL wake-up (#119) |
| `add-vim-yore-shell` | real Vim 9.2 TUI (`vendor/vim/vim.wasm`) on the same ABI; BusyBox `vi` stays `vi` (§23.5) | ✅ `vim` applet; `VIMINIT` clears WASI `'readonly'`; no `:!` / `$VIMRUNTIME` yet |

### 23.0 The multicall-*package* seam (`sdk/system/kernel/internal/wasi/coreutils.ts`)

§14 mounts uutils as one multicall binary; Phase 3 needs a *second* toolbox
(BusyBox). So the WASI runner was generalised from "the coreutils module" to a
list of **packages**, each `{ argv0, module, applets, multicall }` with its own
`applets.json` `/bin` list:

- `loadCoreutils()` / `loadBusybox()` / `loadFile()` / `loadCurl()` /
  `loadVim()` / `loadPackage(name, wasmURL, appletsURL, multicall=true)`
  compile-and-cache each module once.
- `makeWorkerBinRunner({ packages, asyncVfs })` resolves an applet name across
  every package's `/bin` list and runs it in the §15 worker+SAB host. For a
  **multicall** package it rewrites `argv` to `[argv0, applet, …]` for that
  package's dispatch; for a **non-multicall** package (`file` / `curl` / `vim`
  — argv0 *is* the program) it passes `ctx.argv` through unchanged
  (`packageArgv()`).

This is the seam that makes "add another wasm toolbox" cheap; the ash backend
(`sh-session.ts`) loads `[coreutils, busybox, file, curl, vim]` through it.

### 23.1 `grep`/`sed`/`awk` via BusyBox wasm — #94

`vendor/busybox/busybox.wasm` (~152 KB): a BusyBox **1.36.1** multicall binary
built to `wasm32-wasi` (wasi-sdk 25 / clang 19), providing exactly
`["awk","grep","sed"]` (`vendor/busybox/applets.json`) — the three text tools
uutils deliberately lacks (§14.2). Mounted on `/bin` *alongside* `coreutils.wasm`,
so they "just work" from both the JS shell and ash and feed
`type`/`which`/completion.

WASI preview1 is not Linux, and BusyBox assumes fork/exec/termios/sockets/users.
The entire port lives under `vendor/busybox/wasi-compat/` (the editable source —
never hand-edit the upstream tree; re-run `build.sh`): shim headers for the ~19
POSIX headers wasi-libc omits, a force-included `wasi_extra.h`, runtime stubs
(`wasi_stubs.c`: `popen`→`ENOSYS`, a real `mkstemp` for `sed -i`),
`-D_WASI_EMULATED_*`, setjmp via `-mllvm -wasm-enable-sjlj` (lowered to the wasm
exception-handling proposal, for awk/ash error recovery), and a hand-rolled final
link (BusyBox's `trylink` is GNU-ld-shaped and emits an empty wasm under
`wasm-ld`). Full, honest coverage/gaps + reproduce steps:
**`vendor/busybox/SOURCE.md`**. Anything that shells out (`awk "cmd" | getline`,
`system()`, `sed s///e`) is out — WASI has no subprocess.

### 23.2 The module-worker COEP fix — #95 (`sdk/platform/make-worker.ts`)

The §15 / §20.1 worker+SAB substrate needs cross-origin isolation. In production
(GitHub Pages can't send headers) that isolation comes from
**`coi-serviceworker.js`**, which re-serves every fetch with COEP. But Chromium
then **blocks the top-level module-worker *script*** fetched through that
reconstructed response with `net::ERR_BLOCKED_BY_RESPONSE` — silently breaking
*every* wasm worker in prod (the entire WASI bridge, Butler's web-llm), leaving
only a detail-less `ErrorEvent`. This was a latent break in the whole terminal on
Pages, surfaced while testing #95.

Fix: **`createModuleWorker(url)`**. When a service worker controls the page, boot
the worker from a tiny **Blob shim** (`import "<abs-url>"`) — the shim's `import`s
are ordinary subresources the SW serves fine, and a Blob worker bypasses the SW
while still inheriting isolation (so `SharedArrayBuffer` + `Atomics` work). Off
the SW path (dev-server sends real headers; `bun test` has no SW) it stays a plain
`new Worker(url, { type:"module" })` — no behaviour change. Wired into the bin
runner (`coreutils.js`), the ash session (`sh-session.js`), and `butler/llm.js`.
The worker `onerror` handlers were also made non-silent (log the raw event +
nested error, write a useful stderr line) in the same pass.

### 23.3 Real `ash` (`sh.wasm`) via `yore_spawn` — #102 (= §10.0 option B)

`vendor/busybox/sh.wasm` (~158 KB): the same BusyBox tree built with the `ash`
applet kept in (the `busybox.wasm` variant patches it out). **This is option B of
§10.0, realized.** §10.0 concluded the JS shell *wins as the default* (it gets
subshells / `$()` / control-flow for free, with no `fork`); ash ships as an
**optional tab** for bit-for-bit POSIX grammar, *not* a replacement. It's offered
in the terminal "+" menu as **"New Tab (ash / sh.wasm)"** (`kind:"ash"` →
`openShSession()` in `index.js`); the JS shell stays the default tab.

ash runs as a real WASI process in its own worker (`sh-worker.js`) over the §13
futex VFS bridge. Its REPL, builtins (`echo`/`test`/`printf`/`read`/`cd`/`export`/
`local`/…), `$(())`, `for`/`while`/`if`/`case`, functions, and parameter
expansion all run **in-process**. External commands are the hard part — WASI has
no fork/exec (§10.0) — so the port supplies the **`yore_spawn` host bridge** (option
B's "~4-import syscall table," here distilled to two imports):

- **The ash patch** (`vendor/busybox/wasi-compat/ash-yore-spawn.patch` +
  `yore_spawn.c`): ash's `CMDUNKNOWN` path (a command that's not a builtin/function)
  calls the imported `yore_spawn(argv)`; an all-external **pipeline** (ash's
  `evalpipe` detects every stage is a bare `NCMD` with no redirections) calls
  `yore_spawn_pipeline(stages)`. Args are expanded by ash's own
  `expandarg(EXP_FULL|EXP_TILDE)` *before* marshalling, so quotes, `$VARS`, globs,
  and `~` all work. `sh.wasm` therefore imports a `cb` module in addition to
  `wasi_snapshot_preview1` (`build.sh`'s import check allows this for `sh.wasm`
  only).
- **The wire** (`sdk/system/kernel/futex.ts`): two new futex ops, `OP.SPAWN` (9) and
  `OP.SPAWN_PIPELINE` (10), with pure codecs + servicer branches.
- **The servicer** (`js/apps/terminal/sh-session.js`): `spawnApplet` /
  `spawnPipeline` run the applet(s) through the *same* `makeWorkerBinRunner` the
  JS shell uses (§23.0) — exactly the "our own syscall table, consumed from wasm
  instead of from JS" relocation §10.0 predicted. Pipelines run all stages
  concurrently, joined by async pipe queues (M5; serial-with-a-buffer in M2b).

Milestones (all on #102):

- **M2a** ✅ — a single foreground external command (`ls`, `grep`, `cat`, …).
- **M2b** ✅ — all-external pipelines with full arg expansion
  (`seq 1 20 | grep '[0-9][0-9]'`, `ls *.txt | wc -l`, `echo "$HOME" | grep Home`).
  A pipeline containing a *builtin* stage falls back to ash's native `evalpipe`,
  which errors (no real pipes) — those stay unsupported.
- **M2c** ✅ — **live stdin** to the foreground applet. A stack-style "current
  sink" routes cooked terminal lines to the running applet (pipeline stage 0 reads
  live; later stages read the previous stage's buffer); `^D` / `^C` EOF only the
  applet, and ash resumes afterward. Because ash has no `FEATURE_EDITING` it never
  echoes, so the session wires the §7.2 cooked-mode **`LineDiscipline`**
  (`sdk/system/kernel/internal/tty/`) for echo + Backspace/`^U`/`^W` + whole-line delivery.
- **M3a** ✅ — **file redirections** for external commands and builtins: `>`
  (truncate write), `>>` (append), `<` (stdin read), `2>` (stderr). `dup2` is
  implemented via WASI `fd_renumber` (patched to copy-not-move semantics and
  to support empty target slots). The WASI shim's `path_open` allocator now
  scans for free fd slots instead of appending, preventing sparse-array
  collisions with the dup slot range (500-519). `>&N` fd-dup and here-docs
  fall back to plain spawn.
- **M3b** ✅ — **`$(external_cmd)` command substitution**. A fast path in
  `evalbackcmd` (ash's `ash-m3-m4.patch`) detects simple external NCMD and
  dispatches via `yore_spawn_capture` → `OP.SPAWN_CAPTURE`. The host captures
  stdout in the SAB data region and copies it back into wasm linear memory.
  `$(basename /path/to/name)`, `X=$(ls /)`, etc. all work. Builtin `$()`
  falls back to the pipe path (fails, same as before).
- **M4** ✅ — **`pwd` returns `/Home`**. ash's `init()` was patched to trust
  the `PWD` env var when it looks absolute (the WASI preopened-fd stat check
  always fails under our shim), and to call `chdir(p)` so wasi-libc's
  `__wasilibc_cwd` stays in sync with ash's `curdir`.
- **M4b** ✅ — **the same chdir-from-PWD fix, generalized to every vendored
  binary** (the JS shell's externals were still resolving every relative path
  — including bare `ls`'s implicit `.` — against `/`, regardless of the
  shell's cwd; §13.3 explains why no host-side preopen scheme can fix this).
  `vendor/coreutils/wasi-pwd-chdir.patch` patches uutils' multicall `main`,
  `vendor/busybox/wasi-compat/wasi-pwd-chdir.patch` patches BusyBox's `main`
  (covers grep/sed/awk/vi in `busybox.wasm`; a harmless duplicate of the M4
  fix in `sh.wasm`), and `runWasi` defaults `env.PWD` to its `cwd` argument.
- **M4c** ✅ — **`cd` propagates to spawned externals (#143)**. Previously the
  ash backend spawned applets with a hardcoded `cwd`/`PWD` of `/Home`
  (`sh-session.js`), so after `cd /Home/Documents` a bare `ls` (and any relative
  path) still resolved against `/Home`. The fix carries ash's live cwd through
  the `yore_spawn` bridge: `yore_spawn.c` prepends ash's `getcwd()` as a leading
  NUL-terminated field on **every** spawn buffer (`yore_spawn` / `_pipeline` /
  `_redirect` / `_capture`) — wasi-libc's emulated cwd is kept in sync with
  ash's `curdir` by the `cd` builtin's own `chdir()`, so `getcwd()` is
  authoritative. The futex codecs (`decodeSpawn*` in `futex.js`) decode the cwd
  and the servicer passes it to the spawn callbacks, which set `ctx.cwd` /
  `env.PWD` (the guest then `chdir`s to `PWD` at startup, M4b). `spawnRedirect`
  also resolves relative redirect targets (`> out.txt`) against the cwd before
  opening them on the VFS. `sh.wasm` was rebuilt; `busybox.wasm` is unaffected
  (it doesn't link `yore_spawn.o`) and stays byte-identical.
- **M5** ✅ — **concurrent (streaming) pipelines (#106 item 3)**. `spawnPipeline`
  in `sh-session.js` no longer runs stages serially with an in-memory buffer —
  all stages now start CONCURRENTLY, each in its own applet worker, joined by
  async pipe queues (the same single-waiter FIFO as the stdin sinks). Stage 0
  still reads the live terminal (M2c); stage N's stdout pushes into stage N+1's
  stdin queue, delivered chunk-by-chunk over the futex stdin path as the
  consumer reads. EOF propagates downstream (a stage's exit EOFs the next
  stage's stdin), and a downstream exit aborts every stage BEFORE it
  (SIGPIPE-ish — abort = `worker.terminate()` via `ctx.signal`, the same path
  as `^C`), so `yes | head -n 3` prints three lines and returns to the prompt
  instead of hanging. Pipeline exit code is the last stage's (POSIX, no
  pipefail). Host-side only — `sh.wasm`/`busybox.wasm` untouched. Known limit:
  applet stdout arrives via non-blocking `postMessage`, so there's no real
  backpressure — a producer can outrun its consumer and grow the pipe queue
  until a downstream exit tears it down (fine for `yes | head`; pathological
  only for an infinite producer feeding a slow consumer that never exits —
  real blocking stdout would need an OP.WRITE futex hop).

### 23.4 Fork-without-exec — the forkshell port (M6, #106 item 1)

The §10.0 "fork wall" — `$(shell-code)`, `(subshells)`, builtins *inside* a
pipeline, backgrounded compounds — is **down**. The trick is not cloning the
wasm instance (still impossible) but **not needing to**: busybox-w32 has run
ash on Windows (which also has no `fork()`) for years with **forkshell** —
serialize the state a child shell needs and re-enter a fresh process with it.
`vendor/busybox/wasi-compat/ash-forkshell.patch` ports that machinery to the
WASI build:

- **Parent**: at each fork-without-exec site, `forkshell_prepare()` packs the
  shell state — variables (`vartab`), functions + hashed commands
  (`cmdtable`), aliases (`atab`), `globals_misc`/`globals_var`, the
  parse-tree **node to run** (via ash's own `copynode`/`calcsize`) — into one
  flat malloc'd block with a trailing **relocation bitmap** (one bit per
  pointer slot, recorded by `SAVE_PTR` during the copy, busybox-w32 style).
- **Bridge**: three new blocking `cb` imports — `yore.fork_run(block, bg)`
  (subshells; bg=1 returns immediately for `&`), `yore.fork_capture(block,
  outbuf, &status)` (`$(shell-code)` — stdout comes back as a buffer into
  ash's `backcmd.buf`, **no pipe at all**), and `yore.fork_pipeline(blocks)`
  (M6b: one serialized block per non-external pipeline stage, joined by the
  M5 pipe queues). Serviced as futex OPs 15–17 (`sdk/system/kernel/futex.ts`).
- **Child**: the host boots a **fresh sh.wasm worker** with `argv ["sh",
  "--fs"]`; `forkshell_init()` fetches the block via `yore.fork_block`,
  **relocates** every marked pointer by the base delta, installs the state
  (`ASSIGN_CONST_PTR` of the two globals, cmdtable/atab, builtin-index →
  pointer fixup, `reinitvar()` re-linking the `varinit` fixed vars),
  `chdir()`s to the serialized `curdir` (M4 parity), clears traps (POSIX),
  and evaluates the node. Child stdio is wired by the host: terminal for
  subshells, the capture buffer for `$()`, pipe queues for pipeline stages.
- **Host** (`js/apps/terminal/sh-session.js`): `makeSpawnEnv(emit, stdinRead)`
  builds the spawn/fork servicer callbacks for ONE shell process, and
  `runForkChild` boots children with their own SAB + servicer from the same
  factory — so externals, pipelines, `$()` and **further forks inside the
  child all work recursively**. `withForeground` now restores the *previous*
  sink so nested foregrounds unwind correctly.
- **`read` builtin fix** (rode along): ash's `read` polls fd 0 before every
  byte; sh.wasm had no `poll()` at all, so `read` bailed instantly —
  everywhere, root shell included. `yore_spawn.c` now ships a report-ready
  `poll()` (sh.wasm only; vi's truthful probe in busybox.wasm is untouched)
  and the blocking `read()` does the waiting.

Verified in the real ash tab: `(cd /x; pwd)` isolation, `echo "[$(cd /;
pwd)]"`, `x=1; (x=2)` isolation, functions/aliases across the fork, nested
`$( $( ) )`, `(exit 7); echo $?`, `seq 3 | while read l`, `echo hi | read x`
(subshell semantics), compound pipeline stages, `&`.

**Job control (M7, #180) — suspension is deferred service.** Fork children
block on `Atomics.wait` for every syscall, and (since M7) write stdout
through the futex too (`OP.WRITE_STDOUT` — which also gives pipelines the
real backpressure M5 lacked). So the host job layer (`sh-session.js`)
controls when a child *runs* simply by deciding when to service it:
- **`^Z`** marks the foreground job stopped; its servicer wake-ups are queued
  instead of run, so every worker in the job parks at its next syscall or
  write — zero CPU, full state. ash gets **148** back and returns to the
  prompt. **`fg`/`bg`** flush the queue (fg re-attaches the terminal stdin
  queue and waits again).
- **`^C`** terminates the foreground job's worker tree (the M5 SIGPIPE
  teardown) and returns 130.
- **`$!`** works: `yore.fork_run`/`yore.fork_pipeline` return a host pid for bg
  jobs and the forkshell patch stores it in `backgndpid`. **`jobs` / `fg` /
  `bg` / `kill`** are session host-commands (resolved by the runner ahead of
  the desktop registry); **`wait`** is ash's builtin `waitcmd` delegated to
  the host through `yore_spawn` (ash's own jobtab is always empty here).

**Signal/trap delivery (M7b, #180 part 3).** The SAB header carries a
pending-signal cell (`I_SIGNAL`): the host `Atomics.store`s a signo into it
at ANY time (`raiseSignal` — the one slot written outside the turn-taking
protocol), and ash polls it with a non-blocking `yore.poll_signal` import (a
plain shared-memory read, no futex round) at `evaltree` entry and in the
`cmdloop`, feeding its OWN `signal_handler` → `dotrap()` machinery. So:
- `^C` with no foreground job delivers SIGINT to the root shell itself — a
  `trap '…' INT` handler runs, and an untrapped `^C` `raise_interrupt`s the
  in-flight command — **`^C` breaks a busy loop running inside ash**.
- `kill -INT %n` (and `-HUP`/`-USR1`/…) delivers to a job's shells via their
  SAB cells; the job keeps running and its trap handlers fire. `-KILL`/`-TERM`
  terminate the worker tree (no in-guest default-action machinery);
  `-CONT` resumes a stopped job.
- The `read` builtin's `poll()` shim peeks the cell (consume=0) and aborts
  EINTR-style so a blocked `read` yields to the dispatcher.

**What still stays out** (the honest residue):
- ⛔ **Preempting a zero-syscall, zero-write loop in a CHILD worker**: the
  root shell now takes ^C anywhere (evaltree polls every node), but a fork
  child that neither syscalls nor writes is only reachable by `kill`.
- `^C` to a foreground fork job terminates it rather than delivering SIGINT
  to its traps (use `kill -INT %n` for delivery); signals queue one-deep
  (the cell holds one signo — a second raise before the poll overwrites).
- A `fg`'d job that was *started* in the background keeps its EOF stdin
  (there's no terminal queue to re-attach).
- **Heredocs work (M8, #182 item 1)** — stock `openhere()` called `pipe()`
  unconditionally, which WEDGED the shell on any heredoc. Now: for in-shell
  consumers (builtins, compounds), `openhere` hands the expanded body to
  `yore.here_fd`, and the worker inserts an in-memory byte Fd straight into the
  live WASI fd table (no pipe, no temp file, any size) — ash `dup2`s it onto
  the target fd as usual. For EXTERNAL commands, the M3a redirect collection
  ships the body as an op-3 spec and the host feeds it to the applet's stdin
  directly. `$(cat <<E …)` nests fine (the capture child does the same).
- **`/dev/null` works (M8, #182 item 2)** — the terminal's VFS adapter
  models a minimal devfs view (reads EOF, writes vanish, `stat`/`ls /dev`
  answer), so `2>/dev/null` and friends behave in both shells without each
  path special-casing it.
- **`read -t N` works (M9, #182 item 3)** — the `poll()` shim routes a
  timed single-fd stdin poll through `yore.poll_stdin_ms` → `OP.POLL_STDIN_MS`,
  a futex round the servicer answers by racing the stdin queue's
  non-consuming `waitReadable(ms)` against the timeout.
- **Truthful `isatty(1)` (M9, #182 item 5)** — pipeline middle stages,
  `$()` captures, and file-redirected stdout report `FILETYPE_UNKNOWN`
  (`ctx.tty` threaded host→worker→`SinkStdout`/`BlockingStdout`), so
  `ls | grep x` sees a pipe and lists one-per-line while a direct `ls`
  keeps its tty columns.
- Process substitution (`<(…)`) — **not planned**: it's a bash extension
  that `BASH_PROCESS_SUBST` (off in our allnoconfig ash) never compiled in;
  in the ash tab it's a clean syntax error, not a hang.
- **Semantics note**: a forkshell child *replays serialized state in a fresh
  instance* rather than copying memory — shell-private fd state and
  in-flight parse positions don't cross; `$RANDOM` is reseeded (deliberate,
  as in busybox-w32).

The §10.0 default-shell decision is now a *preference* question (desktop
reach, maintenance weight) rather than a correctness wall.

### 23.7 ash as the default shell (M10) — §10.0 reversed

> **Superseded for the prompt by §23.14:** ash now edits its own command line
> (BusyBox `FEATURE_EDITING`); the readline described below was removed from
> the ash session. The rest of this section still applies.

With forkshell (§23.4), job control + signal delivery (M7), heredocs (M8),
and desktop reach via the host-command registry (§23.6), the JS shell's
remaining advantage was the *prompt UX*: its readline (history, ^R, Tab
completion, kill/yank, PS2 multi-line — §10.7). M10 reuses that exact
readline in front of ash:

- `sh-session.js` constructs the same `createReadline` the JS shell uses.
  ash's own PS1 is silenced (`env PS1=""` — note ash then flushes
  zero-length prompt writes; both `emitData` and the ghostty renderer guard
  len-0, whose ring buffer faults on them). The prompt is **armed when ash
  blocks on stdin** (the OP.READ_STDIN servicer callback), so it paints
  after command output, never mid-run.
- Multi-line continuation uses the JS parser's `tryParse` completeness check
  (close enough to ash's grammar; ash re-parses the submitted text anyway).
- Tab completion has two modes, matching the JS shell (§10.7): a bare first
  word (no `/`) completes a **command name** (applets + host commands + job
  commands + a static ash-builtin list); anything else — an argument, or a
  first word containing `/` — completes a **file/folder path** via `vfs.list`,
  resolved against ash's live cwd. The cwd is the last one the `yore_spawn`
  bridge reported (#143; tracked in `lastCwd`, refreshed by every spawn op);
  a `cd` with no following external command leaves it momentarily stale.
  Directory candidates carry a trailing `/`, so `Readline._tab` skips the
  word-ending space and the next Tab descends. `complete` is now **async**
  (the VFS list is async); `Readline._tab` awaits it only when the completer
  returns a thenable — the sync command-name path stays synchronous — and
  discards a resolved result if the line moved while awaiting.
- Input routing: raw mode (vi) and foreground applets/jobs keep the
  line-discipline path; at the prompt readline owns the bytes — `^C` is also
  delivered to ash's signal cell (traps, M7b) and `^Z` is dropped (no
  foreground job). The `read` builtin at top level reads through the same
  readline (cosmetic quirk: a `$ ` prompt paints before the answer line).
- `apps/terminal/index.ts`: the "+" defaults menu now persists only the
  shell (`yore.term.defaults`). Backend selection moved below the application
  boundary in #1517's first slice (see §5). `openShSession` honors `cwd`
  (Filer's "open terminal here"). The `#!/bin/sh` droplet and cross-app
  scripting seam (§11–12) still use the JS shell executor.

### 23.8 Session providers — Terminal owns ALL terminal windows (✅ shipped)

The tab "shell" axis (§23.7) is generalized to a **session provider** table in
`apps/terminal/index.ts` (`PROVIDERS`): `ash` (`openShSession`, labeled
**Yore Shell**), `js` (`openSession`, "JS shell (legacy)"), and `linux` — each
`{ id, label, menu, cwd, open(opts) }`. The "Default Shell" radio group, tab
tooltips, and cwd inheritance (`cwd` is passed only when `provider.cwd`) all
derive from the table. **Left-clicking "+" opens a new-tab menu** listing the
`menu: true` providers (Yore Shell / Linux — the legacy JS shell stays a
right-click default only); **⌘T is the instant path**, inheriting the **active
tab's** provider (a tab next to a Linux tab is another Linux console). The
persisted default applies to fresh windows.

The `linux` provider is the network-service auto-connect pattern: `open()` does
`loadAppModule("linux").openConsole()` — first use launches the Linux app (tray
icon) and boots the kernel on demand; later tabs share it. Consequently the
old `openWith({ sessionFactory, title, app })` intent is now just
`openWith({ shell })`, and **every terminal window is `app:"terminal"`** — the
Linux app owns the kernel service + tray but no windows (docs/linux.md §13.1).
Kernel Shut Down hangs up still-attached tabs ("[Linux has shut down]" via
`makeConsoleSession.hangup()`); the windows stay open like a dropped ssh
session. Console exhaustion surfaces as the provider `open()` throwing — the
tab renders the error, one path for "+" and fresh launches alike.

### 23.5 Full-screen TUIs — `vi` and raw mode (#91 item 3)

The third #91 item: a full-screen, raw-mode TUI. **BusyBox `vi` works in the ash
tab** — it enters the alternate screen, edits, and `:wq` writes back through the
§13 VFS bridge; xterm.js renders it. Three pieces had to come together — the
binary, the tty switching to raw, and a `poll()` shim — and the third is the only
non-obvious one.

**The binary** (`vendor/busybox/build.sh`). `vi` is compiled into
**`busybox.wasm`** (not `sh.wasm` — it's a text-tool applet alongside
grep/sed/awk), enabling `FEATURE_VI_COLON` / `SEARCH` / `YANKMARK` / `DOT_CMD`
(the `:`-commands, `/`-search, yank-put, and `.`-repeat that make it a usable
editor) plus `FEATURE_VI_WIN_RESIZE` (#119 — the live re-query path; see
"Resize-mid-edit" below). `FEATURE_VI_USE_SIGNALS` stays **off** — WASI has no
signals, and vi doesn't need them for reflow (refresh() handles the no-SIGWINCH
case itself). One
build wrinkle: turning `vi` on pulls in new kconfig sub-symbols, and BusyBox's
`silentoldconfig` *prompts* for those — which dies on the build's redirected
stdin. The fix is a two-pass `yes "" | make oldconfig` (each pass in a
`set +o pipefail` subshell so `yes`'s `SIGPIPE` doesn't fail the build), which
takes each new symbol's default non-interactively; a `grep -q '^CONFIG_VI=y'`
guard then asserts vi actually landed. `applets.json` now lists `vi`.

**Raw mode** (`js/apps/terminal/sh-session.js`). A module-level
`FULLSCREEN = new Set(["vi"])` marks applets that take over the screen. When
`spawnApplet` runs one it flips the §7.2 `LineDiscipline` to **raw** mode
(`ld.setMode("raw")` inside a `try` / `finally ld.setMode("canonical")`), so
keystrokes reach vi byte-for-byte with no echo or line-cooking, and the cooked
prompt + line editing come back on exit. The discipline grew an **`onRaw`**
callback that routes those raw bytes to the same M2c "current sink" the cooked
path uses (`onRaw: (b) => currentSink.push(b)`). The child env gains `TERM=xterm`
but deliberately **without** `COLUMNS`/`LINES` — BusyBox's
`get_terminal_width_height` prefers the env over a *successful* ioctl
(`wh_helper`'s documented env-override), so passing them would pin vi to the
launch-time size; vi reads its size live via the `yore.get_winsize` bridge instead
("Resize-mid-edit" below, #119). Ordinary spawns keep `COLUMNS`/`LINES` (§7.3 —
they're `ls`'s only width source under WASI).

**The `poll()` shim** (`vendor/busybox/wasi-compat/wasi_vi_stubs.c`) is the subtle
part. vi doesn't simply `read()` stdin — it reads one byte at a time and gates
every read on `poll()`, two ways: a **long / infinite** timeout means "block until
a key arrives," and a **short** (50 ms) timeout is its ESC-vs-escape-sequence
lookahead — after an ESC it polls briefly for a following `[`-sequence byte
(`libbb/read_key.c`). WASI preview1's `poll_oneoff` isn't wired into our
`@bjorn3/browser_wasi_shim` host, so libc `poll()` returns `ENOSYS` — which vi
spams to the screen and which breaks its input loop. The shim serves both modes:

```c
__attribute__((import_module("cb"), import_name("poll_stdin")))
extern int yore_poll_stdin(void);   // host: "is a byte buffered right now?" (1/0)

int poll(struct pollfd *fds, nfds_t nfds, int timeout) {
    int ready = (timeout < 0 || timeout > 100) ? 1 : yore_poll_stdin();
    for (nfds_t i = 0; i < nfds; i++) fds[i].revents = ready ? (fds[i].events & POLLIN) : 0;
    return ready ? (int)nfds : 0;
}
```

- **long timeout → report the fd readable.** vi then does a genuine *blocking*
  `read()`, and the host's raw line discipline hands it the live keystroke. (The
  read blocks in the worker over the §13 futex bridge — the same M2c stdin path
  external commands use.)
- **short timeout → ask the host what's *actually* buffered** via the
  `yore.poll_stdin` import (futex `OP.POLL_STDIN`; the servicer answers from its
  stdin leftover buffer without consuming). This is the **#112 arrow-key fix**:
  the `LineDiscipline` now delivers a whole raw write as **one chunk** (an atomic
  escape sequence), so the moment vi reads the `ESC` the rest of `ESC [ A` is
  already sitting in the servicer's `stdinBuf` — `yore_poll_stdin()` reports
  readable and vi reads the `[` and `A`, decoding the arrow. A *lone* ESC leaves
  nothing buffered → not readable → taken as ESC. (The old shim guessed "not
  readable" from the short timeout alone, which degraded every arrow to its
  component keys.) Arrow keys now navigate in vi; `hjkl` of course still works.

**Byte-identical discipline.** `wasi_vi_stubs.c` is linked into **`busybox.wasm`
only** — `sh.wasm` and `coreutils.wasm` are untouched, so ash stays byte-for-byte
identical. (An earlier attempt that added `poll()` to the *shared*
`wasi_sh_stubs.c` moved `sh.wasm` by ~1 KB, because ash also calls `poll()`;
isolating the shim to a busybox-only translation unit is what preserves the
no-needless-rebuild discipline §23 keeps for the vendored binaries.) busybox.wasm
now imports **`yore.poll_stdin`** in addition to `wasi_snapshot_preview1`;
`build.sh`'s import sanity check allows exactly that one `cb` import for
busybox.wasm (and still asserts `sh.wasm`'s `yore.spawn*` set). The host provides
`yore.poll_stdin` for every applet worker (`wasi-worker.js` →
`client.pollStdin()`); the other multicall binaries simply don't import it.

**The JS-shell default tab** (retired, §23.15; `sdk/lib/sh.ts` + `sdk/lib/sh/internal/exec.ts`). vi works
in the **default** tab too, not just the ash tab. That tab drives input through
its own readline (§10.7), not the `LineDiscipline`, so it gets its own raw path:
`exec`'s external-command spawn calls `ctx.tty.enterForeground(argv)`; the shell
owns a `FULLSCREEN = new Set(["vi"])` and, for a match, flips the foreground input
router to **raw passthrough** — the whole input event goes straight to the
command's stdin in one `write` (escape sequences intact), and `^C`/`^D` are *not*
intercepted (vi handles them). `COLUMNS`/`LINES`/`TERM` already ride the exported
env (refreshed by the session's `resize`). On exit the router reverts and the
cooked prompt returns. Renderer-agnostic: verified in the xterm.js, Ghostty, and
ash tabs.

**Resize-mid-edit** (#119, the former follow-up — ✅ shipped). Resizing the
window while vi is open now reflows live, with **no signals**. The trick is that
BusyBox vi already has an explicit no-`SIGWINCH` path: with
`FEATURE_VI_WIN_RESIZE` on, `refresh()` re-queries the size on **every repaint**
(`vi.c` — "update screen memory since SIGWINCH won't have done it" — does
`new_screen()` + full-screen redraw when it changed), so all the substrate has to
provide is (a) a truthful `ioctl(TIOCGWINSZ)` and (b) a reason for vi to repaint.
Two pieces:

- **`ioctl(TIOCGWINSZ)` → `yore.get_winsize`** (`wasi_vi_stubs.c`, busybox.wasm
  only). wasi-libc's `ioctl` fails `ENOTTY` for everything (WASI has no ioctl
  syscall); the shim defines a strong `ioctl` that answers `TIOCGWINSZ` from a
  new host import, serviced over the futex SAB as **`OP.GET_WINSIZE`** (packed
  `(cols<<16)|rows`; 0 = host has no winsize → `ENOTTY` → env fallback, the
  pre-#119 behavior). The live size getter rides `ctx.winsize` — a
  `() => ({cols, rows})` the session passes through `makeWorkerBinRunner` to
  `createServicer` (ash tab: `winCols`/`winRows` in `sh-session.js`; JS-shell
  tab: the shell's `COLUMNS`/`LINES` scope vars via `kernel.spawn`'s
  `spec.winsize`). **Gotcha:** the `COLUMNS`/`LINES` env must NOT be passed to a
  full-screen spawn — `wh_helper` (libbb) prefers the env over a successful
  ioctl, which silently pins the launch-time size; both shells strip them for
  `FULLSCREEN` argv (the JS shell via `tty.isFullscreen` in `exec.js`).
- **NUL wake-up.** Between keystrokes vi is parked in a blocking stdin read
  (futex `OP.READ_STDIN`), so a resize alone wouldn't repaint until the next
  key. Both backends' `resize(cols, rows)` therefore inject a **NUL byte** into
  the foreground TUI's stdin (ash tab: `currentSink.push` when
  `fullscreenForeground`; JS-shell tab: `shell.resize` → `cmdStdin.write` when
  `rawForeground`). NUL is a no-op key in every vi mode (command mode:
  `case 0x00: ignore`; insert/replace: the `1 <= c || Isprint(c)` gate drops
  it), so vi wakes, ignores the key, and its post-key `refresh()` re-queries →
  immediate reflow of wrapping, `~` column, and status line.

One vi source patch rides the busybox.wasm build
(`wasi-compat/vi-win-resize.patch`): the no-SIGWINCH resize branch resets
`last_status_cksum` so the status line is re-emitted at the new bottom row —
upstream only forces that from the SIGWINCH handler (`redraw(TRUE)`), which a
signal-less host never runs, leaving the bottom row blank after a reflow.

`sh.wasm` + `coreutils.wasm` stay byte-identical; only `busybox.wasm` changed
(it now imports `yore.get_winsize` alongside `yore.poll_stdin` — `build.sh`'s import
sanity check allows exactly those two). Working notes: `docs/terminal-vi-plan.md`.

Provenance + reproduce steps live in `vendor/busybox/SOURCE.md` (both BusyBox
binaries, incl. the `vi` poll shim) and `vendor/coreutils/SOURCE.md` (uutils); the
milestone working notes are `docs/terminal-sh-m2-plan.md`,
`terminal-sh-m2b-plan.md`, `terminal-sh-finish-plan.md`, and
`terminal-vi-plan.md`.

**Real Vim 9.2** (`vendor/vim/vim.wasm`, ~3.2 MB) is a second `/bin` applet on
the same TUI ABI — not a replacement for BusyBox `vi`. `vi` stays the BusyBox
applet; `vim` is Vim 9.2 `--with-features=normal` (`+eval`, `+syntax`,
`+vim9script`, `++builtin_terms`; `-channel`, `-terminal`). Same
`yore.poll_stdin` / `yore.get_winsize` imports, same `FULLSCREEN = {vi, vim}`
raw-mode + alt-screen path in both shells. Builtin xterm termcap is
interpolated by the guest `tgoto` (a stub that returns the `%i%d;%dH`
format unchanged paints those letters on the screen). Honest gaps: no
`:!` / jobs (fork/exec/system return `ENOSYS`), and no `$VIMRUNTIME` so
`:syntax` / `:help` / colorschemes do nothing until a runtime is mounted. WASI filestat has no
write bit, so `--wrap=stat` ORs 0222 onto `st_mode` and the host
directory preopens advertise inheriting `FD_WRITE` so `access(W_OK)`
succeeds. The runner still injects `VIMINIT` (`noswapfile` only).
Headless coverage is `sdk/system/kernel/internal/wasi/vim-wasi.test.ts`. Full provenance:
`vendor/vim/SOURCE.md`.

### 23.6 Desktop reach for ash — the host-command registry (#106 item 5)

ash is a sandbox; its only host escape is the `cb` import table, so #106
flagged desktop verbs (`open`, `quit`) as a per-verb-bridge problem. The
solution dissolves it: desktop verbs are **commands, not shell builtins** —
ash already routes every non-builtin argv through `yore_spawn` to the host with
full arg expansion, so the host just resolves them BEFORE the wasm applet
map. No new bridge ops, no `sh.wasm` change.

- `sdk/system/commands.ts` — `createHostCommands(desktop)`, a pure factory over
  an injected `desktop` (headless under `bun test` with a fake), entries in
  the runner command contract.
- `js/apps/terminal/desktop.js` — the `desktop` handoff (registry
  `openApp`/`quitApp`; hoisted out of session.js, shared by both backends).
- ash tab: `sh-session.js` wraps its runner — host command hit → run the JS
  entry; miss → the wasm applet path. Because they're spawn-path commands,
  they also work *inside pipelines and `$()`* in ash, which a builtin never
  could (§23.4).

What this does NOT cover (stays JS-shell-only by design): ash's own builtins
(`cd`, `read`, …) remain vanilla BusyBox — VFS-policy-aware builtin behavior
and the `#!/bin/sh` droplet seam (§11–12) are wired to the JS shell's
executor. Item 5 shrinks from "ash can't reach the desktop" to "ash's
builtins are vanilla".

### 23.9 `file` via real libmagic wasm — the embedded magic database

`file` is the real `file`/libmagic **5.45** cross-compiled to `wasm32-wasi`
(`vendor/file/`, built by `vendor/file/build.sh` with wasi-sdk 25), so its
output matches a real Linux `file` byte-for-byte. It is **not** a BusyBox
applet — mainline BusyBox has no `file` — and uutils doesn't ship one either,
so neither existing toolbox covered it.

It's the first **non-multicall** package on the §23.0 seam: `loadFile()`
returns `{ argv0: "file", applets: ["file"], multicall: false }`, and
`packageArgv()` passes `ctx.argv` through unchanged (a multicall package would
get `[argv0, applet, …]`). Both backends load it (`[coreutils, busybox, file]`),
so `file` works in the JS-shell tab and the ash tab, including inside pipelines
and `$()`.

The interesting part is the **magic database**. libmagic reloads the entire
~8.5 MB compiled magic db (`magic.mgc`) at startup, and every `file` invocation
is a fresh wasm instance (no state persists between terminal commands).
Streaming 8.5 MB over the §15 VFS futex bridge on every call would be slow, and
the guest has no `/usr/share/misc/magic`. So the db is **baked into the
binary**: `build.sh` compiles `magic/Magdir` → `magic.mgc` with a throwaway
*native* `file -C` (deterministic), `.incbin`s it (`file_magic_blob.S`), and a
one-hunk patch (`wasi-compat/file-embedded-magic.patch`) makes `load()` call
`magic_load_buffers()` on that in-memory blob when no `-m` is given. `file -m
<path>` still reads a magic file from the VFS. WASI has no fork, so libmagic's
"recurse into a compressed file" path is compiled out (`HAVE_FORK=0`); the dead
helpers that still reference `pipe`/`dup2`/`mktemp` are satisfied by loud stubs
in `wasi-compat/file_wasi_shim.c` and dropped by `--gc-sections`. That shim also
carries the `chdir(getenv("PWD"))` startup constructor (the same trick as
coreutils/busybox's `wasi-pwd-chdir.patch`) so `file relative/path` resolves
against the shell cwd. Full provenance + the WASI gotchas: `vendor/file/SOURCE.md`.
Headless coverage: `sdk/system/kernel/internal/wasi/file-magic.test.ts` runs the real `file.wasm`
over a MemVfs and checks PNG/GIF/PDF/shell/JSON identification.

### 23.10 Network utils — the WASI net bridge + real `curl` (M11)

WASI preview1 has **no sockets**, so a network program (curl, and later busybox
`wget`/`nslookup`) can't reach the internet on its own. M11 adds a **net bridge**
that carries BSD-socket calls out of the wasm, over the futex SAB, to the
main-thread **vnet lwIP stack** (`sdk/system/vnet/internal/`). It is NOT a private uplink: every
socket is originated via `vnet.hostConnect` — the SAME seam Wine/Executor use —
so lwIP does the routing. A LAN destination switches across the bridge to a
running Machines guest (`curl http://10.0.2.100/` reaches a VM); an off-LAN one
is forwarded out the wan0 TUN and re-originated by the slirp terminator as a
Wisp stream (`sdk/system/vnet/internal/wan/`). One network, one router, one uplink WebSocket — the
same the Internet control panel and every guest use. The TLS handshake happens
*inside* the wasm (mbedTLS), so the relay only ever sees ciphertext.

**The futex ops** (`sdk/system/kernel/futex.ts`, alongside the §15 VFS ops and the
§23.3 spawn ops): `OP.SOCK_CONNECT`/`SEND`/`RECV`/`CLOSE`/`POLL` + `OP.RESOLVE`.
Blocking `recv`/`poll` **await** on the servicer while the worker parks in
`Atomics.wait` — exactly like `OP.SPAWN` and `OP.READ_STDIN` (the terminal
worker has no freeze watchdog, so an unbounded park is fine). The servicer's
socket-table state machine is a headless module, `sdk/system/kernel/internal/wasi/net-bridge.ts`
(`createNetBridge`) — a per-worker `fd → stream` map with optimistic connect
(Wisp has no connect-ack, so an unreachable host surfaces as a reset on first
recv — the same model as the Wine winsock bridge), nonblocking recv, and a
blocking-with-timeout poll for curl's event loop. It's driven by an injected
async `NetBackend`; the live one (`sdk/system/kernel/internal/wasi/net-backend.ts`) holds NO
socket of its own — it delegates `connect`→`vnet.hostConnect` and
`resolve`→`vnet.hostResolve` (bringing the stack up on first use), so name
resolution rides the gateway resolver and the on-demand "Connect to the
Internet?" consent + uplink dial are the same ones `hostConnect`/`hostResolve`
already drive for every guest. The worker exposes the ops as `yore.sock_*`
imports; `makeWorkerBinRunner` wires a fresh `NetBridge` per spawn (torn down
with the worker).

**`curl`** is real curl 8.11.1 + mbedTLS 3.6.6 compiled to `wasm32-wasi`
(`vendor/curl-wasi/`, built by `vendor/curl-wasi/build.sh`), its BSD-sockets
layer redirected to the bridge at link time via `-Wl,--wrap=<fn>` for every
socket call — the wrappers live in `wasi-compat/yore_net.c` and marshal into the
`yore.sock_*` imports. Socket fds are chosen C-side in a high range (`≥ 500`, and
`< FD_SETSIZE`) so they never collide with the WASI file-fd table;
`close`/`poll`/`fcntl`/`ioctl` route socket-range fds to the bridge and delegate
everything else to the real libc call. It's a non-multicall package (like
`file`), loaded by both backends so `curl` works in the JS-shell and ash tabs.
HTTPS verifies against the vendored Mozilla CA bundle, mounted read-only in the
worker at `/etc/ssl/cert.pem` (curl's compiled `CURL_CA_BUNDLE`) via a new
`extraPreopens` in-memory `/etc` — no desktop-VFS mutation. Full provenance +
the port gotchas (the `POLLPRI`/`POLLOUT` constant collision that made every
connect "fail", the `--wrap` socket namespace): `vendor/curl-wasi/SOURCE.md`.
Headless coverage: `scripts/e2e/curl-wasi-mock.mjs` runs the committed
`curl.wasm` under Node's WASI against a mock `yore.sock_*` network, proving the
whole `getaddrinfo → connect → send → poll → recv → close` path end-to-end
without a live relay.

**Busybox `telnet`:** same bridge, rebuilt into `busybox.wasm` with
`CONFIG_TELNET` (+ TTYPE/AUTOLOGIN/WIDTH). Headless coverage:
`scripts/e2e/busybox-telnet-mock.mjs`. Reaches shell-server's vnet `:23`
telnetd (`telnet <gateway>`).

**`ssh` client:** BusyBox has no SSH applet. The shell's `ssh` command is a
Go `x/crypto/ssh` client compiled to `GOOS=js` (`vendor/ssh-client/`), dialed
via `vnet.hostConnect` — companion to shell-server's `:22` sshd. Registered as
a host command in both ash and the JS shell (`sdk/net/ssh.ts`).

**`ping`:** a JS command registered in both shells (`sdk/lib/sh/internal/commands/ping-command.ts`, the
same seam as `ssh`), because no single transport covers its targets. An IPv4
literal or DNS name (`ping 10.0.2.100`, `ping gateway.internal`) is a **real
ICMP echo** through the vnet lwIP stack (`vnet.pingEcho` — the tcpip.js ping
session, which reports the round-trip time). A **keyId** (the 64-hex system
identity key), a `/Neighbors` peer hostname, or a **yore6 IPv6** literal (the
`fdcb:0:0:9::` identity `/128` or an `fdcb:a…` keyed-LAN address) is a **real
ICMPv6 echo** over the binary `nfs6` YoreNet packet overlay. It has normal ping
output (`64 bytes … icmp_seq … time …`), not an application-level echo label.
A keyed-LAN gateway (`<prefix>::1`) is the owning node; prefix resolution is
fail-closed on 40-bit collisions. Our own node reply is local ICMPv6, so it
also works without a peer transport. Flags: `-c count` (default 4), `-i
interval`, `-W timeout`; ^C (where the ctx carries an abort signal) stops the
loop and prints the stats. Pure argv parse + target resolution are bun-tested
leaves (`sdk/lib/sh/internal/commands/ping-command.test.ts`); packet framing, ownership, and firewall
policy are covered under `sdk/system/vnet/internal/overlay/*.test.ts`.

**`ifconfig`:** a JS command registered in both shells
(`sdk/lib/sh/internal/commands/ifconfig-command.ts`, the same seam as `ssh`/`ping`). A **read-only**
BSD-style report of the pc's real network state — it never brings anything
up. Interfaces: `lo0` (loopback — honest, since classifyDest rewrites
loopback to the gateway); `lan0` (the vnet gateway: IPv4 gateway + netmask
from the configured CIDR, IPv6 gateway under the LAN /64, attached-port +
DHCP-lease counts; DOWN when the virtual network is off); `wan0` (the opt-in
Wisp uplink TUN: its ULA `<prefix>::2`, the endpoint, connect state + flow
counts; only shown while the vnet is up, DOWN with "no uplink configured" —
or the `wanError` reason when a configured uplink failed to come up); `yore0` (the YoreNet bridge identity: the yore6 sink /128, the
keyed-LAN /64 gateway address, net-fs hostname + machine key, live peer
count; RUNNING while the net-fs lobby is up — no MTU line, the bridge
carries TCP streams, not packets). `ifconfig <iface>` filters to one
interface; `-a` is accepted (all interfaces are always shown). The snapshot →
text renderer is a pure bun-tested leaf (`sdk/lib/sh/internal/commands/ifconfig-command.test.ts`); the
runner dynamic-imports `vnet.getStatus()` + the net-fs identity/lobby.

**Next — busybox `wget`/`nslookup`:** the bridge is tool-agnostic, so these need
only `WGET`/`NSLOOKUP` in the busybox config and a rebuilt `busybox.wasm`.

### 23.11 The `remote` provider's server picker + lobby tracing (✅ shipped)

The `remote` provider (§23.8's table) opens a peer's `ash` over YoreNet:
`sdk/system/shell-server/internal/lobby.ts` joins the `yore-shell` Trystero room and keeps a
roster of peers announcing `{hostname, pubkey, serving}`; `p2p-client.ts`'s
`openRemoteSession({pubkey})` offers a session to one of them, and the host
side consent-gates it (`p2p-host.ts` — "Allow … to open a shell on this computer?",
rejected outright with `EDISABLED` when Settings ▸ Sharing ▸ "Allow remote
shell" is off).

Choosing the peer is `apps/terminal/remote-picker.ts` — a `customDialog`
listing the live roster (a `SelectList`, refreshed off `TOPIC_ROSTER_CHANGED`
while open) plus a manual 64-hex field, with **Connect disabled until the
chosen key is valid**. It never auto-connects: the lobby is ONE global room
with no pairing, so "exactly one peer is announcing" does not mean "that peer
is mine" — the previous behavior dialed `roster[0]` unattended, which both
opened a shell request to a stranger and made a bad roster entry undebuggable
(the failure surfaced as `remote: pubkey must be 64 hex characters` for a key
the user never typed).

Two guards came out of that bug. `handleHello` now **shape-checks the
announced pubkey** (64 lowercase hex) before it reaches the roster, since any
other shape can only ever produce a failed connection. And
`localStorage["yore.shellServer.lobbyDebug"] = "1"` turns on `[shell-lobby]`
tracing (`sdk/system/shell-server/internal/debug.ts`) across the whole path — every hello
accepted or rejected (with the reason), roster add/remove, and the exact
pubkey string handed to the validator, quoted with its length and validity, so
a malformed key is identifiable from a log line instead of a guess. The roster
sweeps stale entries after 45s, which is precisely why after-the-fact
inspection could not explain the original report.

### 23.12 Images in the shell — `viu` (✅ shipped)

Both ash and the JavaScript shell mount the real **viu 1.6.1** command at
`/bin/viu`. Its Rust WASI binary lives in `vendor/viu/`, built from exact
`codebutler/viu` and `codebutler/viuer` source commits. No npm package, GLib,
ImageMagick, JavaScript image decoder, or custom image-viewer command is used.

```sh
viu /Home/Documents/photo.jpg
viu -w 32 /Home/Documents/photo.png
cat /Home/Documents/photo.webp | viu -
viu -b -w 32 /Home/Documents/photo.png
viu -s /Home/Documents/animation.gif
```

`-w` and `-h` set dimensions in terminal cells; omit them to fit the current
terminal size. `-b` forces block-character output. `-s` selects one GIF frame.
PNG, JPEG, GIF, WebP, BMP, ICO, PNM, TGA, TIFF, and QOI decoders are compiled in;
SVG, AVIF, OpenEXR, and HDR are not. Static images are verified; GIF playback
is outside this integration's guarantees.

The Terminal app supplies `TERM_PROGRAM=Yore`, `COLORTERM=truecolor`, and
`TERM=xterm-kitty` when the surface advertises the Kitty image protocol,
otherwise `TERM=xterm-256color`. Both shell backends pass that environment and
current `COLUMNS`/`LINES` to spawned commands. Existing full-screen TUIs retain
their live winsize bridge instead of receiving fixed dimensions. The generic
WASI viuer port recognizes `xterm-kitty` without a vendor-name dependency:
capable surfaces receive direct Kitty transfers (`t=d`), others colored blocks.
No file/shared-memory transport or terminal probing is needed. Small images
correctly end their first and only transfer chunk with `m=0`; `q=2` suppresses
unsolicited acknowledgments. These fixes live in the reusable viuer fork.

The CLI runs in the existing WASI worker, reads the normal VFS or stdin, and
honors `PWD` for relative paths. It adds no app-specific host imports. Rebuild
and update instructions, exact pins, and licenses are in
[`vendor/viu/README.md`](../vendor/viu/README.md) and generated `SOURCE.md`.
Runtime coverage lives in `viu-wasi.test.ts`; the browser fixture
`scripts/e2e/terminal-images.js` checks both shells, actual rendered pixels,
pipes, fallback, resized dimensions, and errors through real WASI workers.

### 23.13 BusyBox applets enabled by default (✅ shipped)

The applet build now starts with upstream defaults, enables every applet found
in upstream's generated table, and removes only explicit entries in
`vendor/busybox/exclusions.json`. Every exclusion records the missing capability
or observed runtime failure. `configure.py` validates the resolved Kconfig
against that policy; `busybox.config` records the result. `applets.json` is
generated from the compiled table. The separate ash build retains its existing
shell-only configuration and process bridge.

The approximately 651 KB applet binary provides 160 applets plus `busybox`,
adding 96 names beyond the previous BusyBox/uutils inventory. Examples include
`find`, `diff`, `cmp`, `tar`, gzip/bzip2/lzop tools, XZ/LZMA decoders, `unzip`,
`less`, `more`, `tree`, `stat`, `du`, `bc`, and `dc`. The latest audit also enables
`volname`, `blkid`, read-only `fdisk`, `mkfs.vfat`/`mkdosfs`, `mkfs.ext2`/`mke2fs`,
`mkfs.minix`, `fsck.minix`, `tune2fs`, `readprofile`, `reformime`, `sync`,
`dpkg-deb`, and `rpm2cpio`. uutils retains precedence
for overlapping commands. `busybox --list` shows the compiled inventory.

Tests must check real behavior, not compilation alone. Buffered/file stdin now
reports a non-terminal descriptor; the worker receives `stdinIsTty` separately
from stdout's `tty` flag. Both ash and the JS shell preserve this distinction
through pipelines and redirects, allowing decompressors to consume piped data.
Stream seeks report ESPIPE so archive readers can fall back to sequential reads.
Pagers, `hexedit`, and interactive calculators join vi/vim's raw-input handling.
The process context carries a separate inherited `TerminalIO` endpoint. The WASI
host opens `/dev/tty` as a character device with read/write rights and ESPIPE for
seeks; no fake VFS file is created. A process without a controlling terminal
gets ENXIO. `READ_TTY`, `WRITE_TTY`, and `POLL_TTY` futex operations carry its I/O
independently of stdin/stdout; terminal stdin shares read-ahead with `/dev/tty`.
Both shells preserve the endpoint through pipelines, redirects and child
commands, and route shell `/dev/tty` redirects to the same endpoint. BusyBox's
`yore.poll_fd` bridge checks opened terminal descriptors. Unmodified pagers now
work with filenames, `cat file | less`, and `less < file`. This is terminal I/O
support, not a complete POSIX termios/session/process-group implementation.
`ed` uses the symbolic `O_RDONLY` flag. Vectored writes share the socket bridge,
so stdio-buffered network requests are transmitted correctly.

Sequential child execution uses a generic `yore.run_command` import. It receives
argv/environment pointer vectors and cwd, resolves the packaged `/bin` command
through PATH, and runs a fresh WASM instance in the same worker. The child gets
a copied descriptor table referencing the same open streams/files, so redirection,
read offsets and `/dev/tty` work without draining or copying stdin. The parent
resumes on child exit; terminating the worker cancels the entire execution stack.
BusyBox's common `spawn_and_wait` is adapted at link time and `execvp` uses the
same operation followed by `_Exit`; xargs/find/env sources remain unmodified.
Launch failures use negative WASI errno values, distinct from child exit codes.
This enables sequential `xargs`, both forms of `find -exec`, and `env` command
execution. `YORE_DEBUG_COMMANDS=1` traces command/descriptor and syscall activity.

`envdir` uses the same runner after loading environment variables from files.
Its directory restoration uses generic `fchdir()` compatibility: the host's
`yore.fd_path(fd, buffer, capacity)` returns an open directory's UTF-8 path with
a terminating NUL (return value excludes the NUL), or negative WASI errno for
invalid descriptors, non-directories, invalid memory or insufficient capacity.
The C adapter grows its buffer as needed and calls libc's `chdir()` to update
cwd. These descriptors remain path-backed across rename/removal. `cryptpw`
uses upstream's built-in hashing algorithms with argument/stdin input; specify
`-m sha512` to override its upstream DES default. `mkpasswd` remains excluded
because hidden password prompting needs termios echo control and alarm support.
Neither applet needs source changes or fork.

The archive decoder boundary is also adapted at link time. `wasi_archive.c`
runs the upstream decoder synchronously into at most 64 MiB, checks errors,
then calls `yore.fd_replace(fd, bytes, length)` to replace the input with a
copied, non-seekable byte stream. Preserving ESPIPE matters: an ar reader must
not seek into decoded tar bytes using offsets from the compressed container.
This supports tar gzip/bzip2/XZ/LZMA reading and Debian/RPM extraction without
fork or temporary VFS files. Larger inputs can use separate streaming decoders;
compressed tar creation and external filtering still require separate pipelines.

Image commands use ordinary files and truthful failed device probes. `fdisk`
is built read-only because its write path requires a kernel partition reread.
The C compatibility layer parses mount-table files and moves a preopen to a
spare descriptor when `dup2` would overwrite it, registering the new capability
with libc so absolute paths keep working. `mkfs.minix -c` fails explicitly at
the unsupported alarm call; ordinary formatting, file-based bad-block lists,
and noninteractive checking/repair work. `reformime -x` extracts MIME content;
its subprocess-filter mode remains unavailable. `readprofile` requires a supplied
profile file. These do not create Linux devices or connect the shell to Linux.

The VFS adapter now preserves real `modifiedAt` values through the stat wire
format. The host writes a correct Preview 1 filestat (timestamp offsets
40/48/56), enabling `find -mtime`, `-mmin`, `-newer`, and meaningful modification
dates in `stat`/`ls`. Backings without timestamps retain zero; access/change times
and explicit timestamp setters remain unsupported. `SYNC` (futex operation 31)
awaits the backing's pending commits. `yore.sync`, WASI `fd_sync`/`fd_datasync`,
`sync`, and `fsync` use it. The live adapter tracks its pending VFS
transactions, and in-memory writes commit immediately. Missing sync support
fails explicitly rather than reporting a completed flush. The optional
`sync -d/-f` group is disabled because upstream ignores `syncfs` errors;
`fsync -d FILE` remains available. Range reads slice the backing Blob before
materializing bytes; writes/truncates compose Blob slices instead of copying
the entire file into JavaScript memory for each small operation. This keeps
large-file range access avoid whole-buffer copies. Each write still commits
a VFS record, so sector-by-sector FAT formatting can take minutes on IndexedDB.

Standard WASI `path_rename` now reaches `SyncVfs.move` through the existing MOVE
futex operation and shell VFS adapter. Both uutils and BusyBox `mv` work, as does
patch's temporary-file replacement. The adapter checks destination type, empty
directories, parent existence and directory cycles before the VFS's move; the
backing preserves its file identity and performs the namespace update. Rename
across different preopen backings reports EXDEV. File descriptors still use paths
for regular-file access; full POSIX open-inode lifetime across replacement/unlink
is not implemented by this host.

Remaining gaps: no fork, asynchronous child process API, `xargs -P`, arbitrary
executable files or nested `sh -c` through the new command import. The interactive
shell retains its separate shell/process bridge. Linux kernel, device, account
and process-administration interfaces do not exist. VFS metadata has useful
sizes/types/modification times, but not POSIX ownership/permissions, access/change
times or allocation counts: use `du -b`; unsupported find predicates remain off.
Creating compressed tar files still uses separate pipeline stages. `wget`
handles HTTP/FTP; use curl for verified HTTPS.

See `vendor/busybox/README.md` and `SOURCE.md` for source-only rebuild/update
instructions. Regression coverage is in `busybox-applets.test.ts` and the real
browser fixture `scripts/e2e/terminal-busybox.js`.

### 23.14 ash edits its own command line (✅ shipped)

§23.7 put the JS shell's readline in front of ash. Its Tab completion split
words on whitespace and inserted names verbatim, so `cat My\ Fi<Tab>`
completed `Fi`, `cat "My<Tab>` matched nothing, and a completed
`My File.txt` reached ash as two words. Rather than teach a second shell's
editor ash's quoting, the readline is gone from the ash session and ash uses
BusyBox's own line editor (`libbb/lineedit.c`). It handles quoting and
escaping on completion, history, `^R`, PS1/PS2 and cursor editing as on any
BusyBox system.

- **The build** (`vendor/busybox/build.sh`, sh.wasm only). `FEATURE_EDITING`
  with `TAB_COMPLETION`, `REVERSE_SEARCH` and `EDITING_FANCY_PROMPT`.
  `UNICODE_SUPPORT` (with wide and combining characters) makes it move, erase
  and wrap by character rather than by byte; without it Backspace left half a
  UTF-8 sequence. `EDITING_SAVEHISTORY` is off: a saved `$HOME/.ash_history` would appear in
  the user's Home folder, so history lasts as long as the tab, as it did
  before. `USERNAME_COMPLETION` and `EDITING_WINCH` are off (one user; no
  SIGWINCH reaches a WASI process).
- **termios** (`wasi-compat/yore_spawn.c`). The line editor uses itself only
  when `tcgetattr` reports a cooked tty (`ICANON|ECHO`), so sh.wasm keeps a real
  termios with standard defaults (`VINTR` ^C, `VEOF` ^D) and strong
  `tcgetattr`/`tcsetattr`/`cfmakeraw` replace the shared cooked no-ops of
  `wasi_sh_stubs.c`, which are now weak. `busybox.wasm` keeps the no-ops.
  `tcsetattr` reports the new `c_lflag` to the host through the
  `yore.tty_mode` import (futex `OP.TTY_MODE`); the session applies it with
  `LineDiscipline.setLocalModes` (ICANON → cooked, ECHO, ISIG). A typed-ahead
  partial line is handed to the program when canonical mode ends, as a real
  tty does. So the tty is raw exactly while ash edits a line and cooked while
  `read`, a here-document typed at the terminal or an applet reads it.
- **Width.** The editor reads the width with `ioctl(TIOCGWINSZ)` before every
  prompt. sh.wasm answers it from `yore.get_winsize` (`OP.GET_WINSIZE`), the
  same op as vi's shim in busybox.wasm.
- **^C at the prompt.** With ISIG off, ^C reaches the editor as a byte, it
  returns 0, and ash calls `raise(SIGINT)`. A WASI process has no signals and
  `sigaction` is a stub, so `raise` would take SIGINT's default action and end
  the shell. `wasi-compat/ash-lineedit.patch` calls ash's `signal_handler`
  instead, like the #180 bridge: untrapped, it returns to the prompt with
  status 130; trapped, the trap runs. A ^C while ash runs something is still
  the line discipline's SIGINT (§23.7, #180); it pushes a newline to ash only
  when ash itself is blocked reading stdin.
- **Completion** is BusyBox's, with two changes. Paths go through
  `opendir`/`readdir` on the WASI host. External commands are not files in a
  `$PATH` directory (`/bin` is the spawn bridge's namespace, not a VFS folder,
  and making it one would turn every command into a `CMDNORMAL` that ash
  tries to `execve`). The session therefore passes its command list to the
  worker at start (applets, host commands, job commands, `ssh`/`ping`/
  `ifconfig`), and `ash-lineedit.patch` makes ash's completion hook
  (`get_builtin_name`) list them after the builtins through
  `yore.command_names`, served in the worker without a futex round. A name
  with spaces is completed as `My\ File.txt`. Upstream 1.36 backslash-escapes
  inside an open quote too (`"My\ File.txt`, where the backslash is literal).
  `lineedit-quoted-completion.patch` writes the name in the open quote's own
  syntax and closes the quote on a finished name: `"My File.txt" `,
  `'My File.txt' `. A directory keeps the quote open.
- **Builtin `sleep`** sleeps in WASI `poll_oneoff`, not the signal-aware
  `poll()`, so a ^C during it takes effect when it ends. This predates the
  line editor. Lines typed while a command runs reach the next prompt, as on
  a tty. They are not flushed by ^C, unlike a tty's default.
- **Prompt.** The session sets `PS1="$ "` unless the caller's environment
  gives one; `\w` and the other prompt escapes work.


The same change fixed file sizes in the shell. Seeded `file:`-backed records
(`documents/manifest.json`) and inline `body:` notes carry no `size`, and the
VFS adapter reported 0. As a result, `ls -l` showed 0 bytes and `file` said
"empty". `sdk/lib/sh/internal/ash/vfs-adapter.ts` now reads the size from the
bytes once per record version.

### 23.15 The JS shell is retired (✅ shipped)

Once ash edited its own line (§23.14), nothing used the JS shell's parser,
expansion, executor, intrinsics or readline (§10–§11) except the shell itself.
The only way to reach it was the "JS shell (legacy)" entry in the Terminal's
defaults menu. It is gone: `sdk/lib/sh.ts`, `sdk/lib/sh/internal/{parser,
expand,exec,intrinsics,readline}.ts`, `apps/terminal/session.ts`, the `js`
provider, `installHostCommands`, the VFS adapter's whole-file `execHook`, and
the kernel's `bootstrap.ts` singleton (the "Kernel" service row in Internals),
and `vendor/tree-sitter` (web-tree-sitter and the bash grammar, which only the
JS shell's parser loaded).
A saved `{"shell":"js"}` default falls back to ash. The e2e fixtures
(`terminal-busybox.js`, `terminal-images.js`) run against ash only.

The process kernel stayed for one more change; see §23.16.

### 23.16 The process kernel is retired (✅ shipped)

With the JS shell gone (§23.15), no desktop code created a process kernel
(§8). Its only callers were four WASI test files (`host`, `worker`,
`commands`, `terminal-device`), which used `createKernel().spawn` to run an
applet with piped stdio and `kill(pid, "SIGINT")` for ^C. Those tests now call
the runners directly through `sdk/system/kernel/internal/wasi/applet-run.fixture.ts`:
a `Pipe`, and `spawn`/`run` that build the same context ash's spawn bridge
does (argv, env, cwd, stdin/stdout/stderr, an abort signal for ^C).
`kernel.ts`, `process.ts`, `stream.ts`, `devfs.ts`, the `Pty` (`tty/pty.ts`,
`tty/index.ts`) and their tests are deleted. `/dev/null` is still modelled by
the VFS adapter (§23.14's `vfs-adapter.ts`), and `/dev/tty` by the WASI host.
