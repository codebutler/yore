# wine-assembly — x86 PE interpreter in WebAssembly

Runs unmodified Windows 98 (Win32 PE) executables in the browser: an x86
interpreter + Win32 API layer hand-written in WebAssembly Text (WAT), with a
JS host that renders GDI to a canvas and services filesystem / registry /
audio / threading imports.

- **Source of record: the `codebutler/wine-assembly` fork** (MIT) —
  https://github.com/codebutler/wine-assembly. `fetch.sh` clones the fork; pc
  does not contact the original author's demo host. Generic emulator fixes pc
  develops are pushed **up to the fork**, not kept as pc-local hacks.
- Vendored snapshot: fork `SOURCE_VERSION = '169'` (see `host.js`) + the
  `patches/` below. v169 is a selective bring-up on top of v168 for mIRC 6.35
  (QueryDosDeviceA/W, LoadLibraryExA/W, IsMenu, ImageList_ReplaceIcon,
  TVM_GET/SETIMAGELIST, GetClassNameA/W, GetMenuStringA/W, GetFileTime,
  TranslateMDISysAccel, minimal DDE) — not a full `fetch.sh` re-vendor (see
  parity caveat in `fetch.sh`). Fork commit `f38b45b` is ready on the local
  clone; this agent token cannot push to `codebutler/wine-assembly` (403) —
  re-push that commit to fork `main` before the next full `fetch.sh`.

### Comic Chat generic Win32 fixes (2026-08-04, issue #804)

Second attempt at Microsoft Comic Chat 1.0-pre (an MFC 4.0 OLE doc/view app).
The gaps below were re-triaged on the current fork with its headless runner
(`node test/run.js --exe=chat.exe`) and each closed **generically** — pushed
UP to the fork's `main`, then applied here as a targeted partial vendor (NOT a
full `fetch.sh`, which would still drop pc's v169 mIRC bring-up — see the parity
note above). Fork commits `1dab4a7` + `8ddb265`. Generic fixes, verified
regression-free against the PuTTY config-dialog canary and an mIRC 6.35 boot:

- `IsBadReadPtr` / `IsBadStringPtrA`/`W`: validity ceiling raised to the full
  128 MB guest space (guest stack sits at ~0x074FFxxx; the old 32 MB ceiling
  made MFC's `AfxIsValidAddress` assert on stack buffers). The two
  `IsBadStringPtr` entries were fail-fast stubs; now real.
- `WSAStartup`: negotiate `wVersion = min(requested, 2.2)` like real winsock —
  Winsock 1.1 apps check `wsaData.wVersion == requested` and bail otherwise
  ("Windows sockets initialization failed").
- CBT hook (`HCBT_CREATEWND`) now fires for **native-class** windows too
  (child controls like `SysListView32`, native-class top-levels like
  `tooltips_class32`). Real USER fires it for every window; MFC attaches
  `m_hWnd` in the hook and `CWnd::CreateEx` asserts `hWnd == m_hWnd` without it.
  The CACA0002/0026/0027 continuations dispatch a still-native marker proc
  synchronously instead of jumping to a marker address.
- `GWL_WNDPROC` returns the `WNDPROC_BUILTIN` sentinel (non-null) instead of 0
  for default-proc windows — a live window's wndproc is never NULL, and MFC's
  `CWnd::SubclassWindow` asserts on a NULL previous proc (`wincore.cpp:507`).
- GDI mapping modes: per-DC map mode + window/viewport extents host-side;
  `SetMapMode`/`GetMapMode`/`LPtoDP`/`DPtoLP`/`Set{Window,Viewport}ExtEx`/
  `Get{Window,Viewport}ExtEx` implemented (fixed-scale modes at 96 dpi with y
  inversion, `MM_ISOTROPIC`/`MM_ANISOTROPIC` via app extents). Previously
  fail-fast stubs.
- `msctls_statusbar32` implemented as WAT-native control class 21
  (`SB_SETTEXT`/`SB_GETTEXT`/`SB_SETPARTS`/`SB_GETPARTS`/`SB_GETBORDERS`/
  `SB_SETMINHEIGHT`/`SB_SIMPLE` + `WM_PAINT`). MFC's `CStatusBar` asserts on
  `SB_GETBORDERS` returning FALSE (`barstat.cpp:233`).
- `AddFontResourceA`/`RemoveFontResourceA`: registered (host font fallback
  renders by face name).
- host runner only: DLLs beside the exe always load as real PEs (Win32
  app-local load order), so Comic Chat's `lhwrap.dll` TTS stub loads.

With these, Comic Chat boots cleanly through **all** of MFC's init asserts and
into its message loop, where it hit a wall: **OLE structured storage**.
`StgCreateDocfile` (the temp compound file MFC's `COleDocument` creates for a
new document) gates the whole UI. Rather than stop there, `IStorage`/`IStream`
were implemented **generically** as an in-memory compound store on the existing
DX COM machinery (`src/09a8b-handlers-ole.wat`, DX types 40/41) — no on-disk
docfile format, just working COM objects, which is all an in-process
compound-document app needs. That, plus a real `IsChild` ancestor-chain walk
(`winfrm.cpp:1249`) and `UnionRect`, took Comic Chat all the way to its full UI
(main frame, menu bar, status bar, Enter-Nickname dialog). Its own IRC JOIN
still needs OLE monikers (`CreateFileMoniker`, the `.ccr` open path) and a live
relay, so JOIN is the honest remaining gap.

### OLE handler hardening (2026-08-04, issue #804, fork commit `9008709`)

Robustness pass over `09a8b-handlers-ole.wat` after review (Cursor Bugbot),
still generic:

- IStorage element names copy into a dedicated 64-byte `OLE_NAME_SCRATCH`
  (`01-header.wat`, in the 0x00010F00 free block) instead of the 16-byte
  `PAINT_SCRATCH` RECT — a 35-char name + NUL is 36 bytes and overflowed into
  `MENU_DATA_TABLE`.
- `OpenStream`/`OpenStorage` verify the element type (stream vs storage) so a
  caller can't receive the wrong COM interface (mismatch → `STG_E_FILENOTFOUND`).
- `CreateStream`/`CreateStorage` check `ole_dir_put`: a full storage (24
  children) fails with `STG_E_INSUFFICIENTMEMORY` instead of returning `S_OK`
  with an unregistered object.
- `IStream::Write`/`SetSize` guard `heap_realloc` failure — keep the old
  buffer, never deref/advance through NULL, return `STG_E_MEDIUMFULL`.
- `ole_stream_new`/`ole_storage_new`/`IStream::Clone` guard `heap_alloc` OOM
  (fork commit `d66109f`): the mint helpers previously `zero_memory`'d through
  a NULL state pointer and returned an object with no state; now they release
  the object and return 0 (the OOM contract every caller already handles), and
  Clone leaves the copy empty rather than `memcpy` through NULL.
- `IStream::Clone` fails cleanly on mint OOM (fork commit `fe6608c`): nulls
  `*ppstm` and returns `E_OUTOFMEMORY` instead of `S_OK` with an unset out
  pointer, matching `CreateStream`.
- Two flagged leaks (Release/DestroyElement not freeing per-object state) are
  **deliberately declined**: OLE objects ride `da_release`/`dx_free`, which the
  whole DX COM layer intentionally never truly reclaims (to stay safe against
  untracked guest AddRefs); the storage tree is a bounded temp docfile freed
  wholesale at process teardown. Forcing frees would reintroduce use-after-free.
  Documented in the module header comment.

The fixes above are generic and benefit every MFC/comctl32/OLE app.

### The v167 re-vendor, and the one thing that actually broke (2026-07-29)

pc moved off the original upstream `v101` + a ~21-patch stack onto the fork's
`v167`. Most of pc's former patches were already solved in the fork's lineage;
four generic fixes were pushed **up to the fork** in this pass — the host
clipboard bridge (`get_clipboard_ptr` / `set_clipboard`), focus-aware captions
(`is_window_active`), the SAB-safe `draw_text` copy, and separating
`cbWndExtra` from `GWL_USERDATA` (`SetWindowLong` positive indices).

**The regression that cost the most time was pc-side, not the fork's.** On the
first swap PuTTY's config dialog lost its Category TreeView, both radio groups,
every push button and all three group-box frames, while labels, edits and the
listbox rendered fine. The fork's own headless runner rendered the same EXE
perfectly, which localized it: `v167` gives Button / TreeView / ListView their
**own per-control surfaces** (see `_usesOwnWindowSurface` in `lib/renderer.js`)
and blits them from `_repaintOnce` via `_compositeChildSurfaces()`. pc replaces
`_repaintOnce` wholesale with its own managed compositor (`compose()` in
`js/apps/wine/worker/guest-main.ts` — it fans each guest top-level out to its
own pc window canvas), and that compositor did not blit those child surfaces.
One `_compositeChildSurfaces` call with a guest-screen → view transform fixes
it. **If a future re-vendor loses a whole class of control, check that seam
first** — a control missing from screen while its `CreateWindowEx` shows up in
`--trace-api` means it painted somewhere pc never composited.

Diagnosis note for next time: the patch triage that started this was done by
grepping the fork for marker strings, which twice reported a fix as "already
upstream" when it was not (it missed ~18 `ws2_32` APIs, then a batch of Win32
fixes). Grep the *behaviour*, or better, run the app.

## Layout

- `host.js` — the `WineAssembly` class (global, classic script): compile/boot,
  `loadExe` / `loadDlls` / `loadFiles`, the sliced `run()` loop.
- `lib/*.js` — classic scripts the host depends on (renderer, host imports,
  DLL loader, virtual FS, registry storage, thread manager, WAT compiler,
  icon/DIB/HLP parsers, vendored webaudio-tinysynth).
- `src/*.wat` + `src/api_table.json` — the interpreter source. There is NO
  prebuilt `.wasm`: `lib/compile-wat.js` (a pure-JS WAT→wasm compiler)
  compiles `src/*.wat` at runtime (pc runs it in a Worker — see
  `js/apps/wine/wat-worker.js`). `WAT_FILES` in `compile-wat.js` is the
  authoritative file list.

Upstream's `index.html` page shell (desktop icons, debug toolbar, its own
input wiring) and `lib/recorder.js` (debug session recorder) are NOT vendored
— pc's `js/apps/wine/` owns the window, canvas input, and lifecycle.

## pc-local patches (`patches/`)

`fetch.sh` copies the fork's tree, then reapplies every `patches/*.patch` on
top (`git apply`). There is NO separate wasm build — `lib/compile-wat.js`
compiles the patched `src/*.wat` at runtime — so a patch takes effect on the
next launch with no rebuild.

**After the v167 move, `patches/` holds exactly one patch: `winsock.patch`.**
It is pc's winsock integration — the `sock_*` / `sock_api` host imports, the
socket handler bridge, the `ws2_32` resolver/format soft-stub surface hung off
`$handle_fallback`, and `WSAGetLastError` reading the host's last-error. This
one is genuinely pc-specific (the WAT routes into pc's SharedArrayBuffer → Wisp
JS under `js/apps/wine/worker/`), so it stays here rather than going upstream.
It is gated green by the `wine-ws2` e2e (the whole `ws2_32` surface, issue
\#798). No app detection, no window-title matching.

**`patches/` (active, applied by `fetch.sh`):** `winsock.patch` (pc-specific
Wisp bridge), plus two watchdog patches restored after the v167 re-vendor
dropped the old ~21-patch stack — without them a heavy guest init (mIRC 6.35)
pins one `run(100000)` for ~12s and trips the shell's freeze dialog before the
first window:

- `z-run-slice-budget.patch` — wall-clock chunk `host.js` `run()` (≤100ms /
  500-step sub-slices) and pulse `onSliceHeartbeat`.
- `z-yield-after-paint.patch` — `GetMessageA`/`W` set `$yield_flag` after
  posted messages and each `WM_PAINT` (same as `WM_TIMER`).

**`patches/pending-v167/`** still holds the Notepad Edit-menu enable (not yet
re-established against v167). Parked out of the `patches/*.patch` glob; not
gated by CI. Everything else from the old ~21-patch stack either already
existed in the fork's lineage or was pushed up to it; the per-patch notes
below are kept as history.

- **`nc-active-focus.patch`** (pc Wine host-focus captions) — replaces the
  hard-coded active caption flag in `$defwndproc_do_ncpaint`
  (`flags = 1 ;; active (TODO: focus-aware)`) with a new host import
  `is_window_active(hwnd)`. The default JS implementation (in
  `lib/host-imports.js`) returns 1 only for the frontmost visible top-level
  by `zOrder`; pc's worker overrides it to also gate on host-app focus so
  opening Calc (or another Wine instance) greys every Wine titlebar. Touches
  `src/{01-header,09c4-defwndproc}.wat` + `lib/host-imports.js`. Additive;
  re-add by hand from the diff if it ever fails to apply after an upstream
  change. JS side: `js/apps/wine/worker/{guest-main,protocol}.ts` +
  `wine-worker-shell.ts` (`host-focus` message on `.tk-window.active` group
  edges).

- **`clipboard-exports.patch`** (pc issue #659 follow-up) — adds three exports
  to `src/13-exports.wat` (`get_clipboard_ptr`, `get_clipboard_len`,
  `set_clipboard`) that expose the system EDIT control's single in-guest
  plaintext clipboard buffer (`$clipboard_ptr`/`$clipboard_len`, shared by
  Ctrl+C/X/V and the WM_COPY/WM_CUT/WM_PASTE the Edit menu sends). pc's
  `js/apps/wine/wine-worker-shell.ts` polls these to mirror the buffer to/from pc's
  clipboard (`js/clipboard.ts`), so copy/paste crosses to pc apps and the
  browser. Upstream leaves the Win32 clipboard API (`OpenClipboard` /
  `GetClipboardData` / `SetClipboardData`) stubbed, so syncing this internal
  buffer — not the API — is what covers every editor app (notepad, wordpad,
  write, calc, …). Purely additive (three new exports); if the patch ever
  fails to apply after an upstream change, the accessors are trivial to
  re-add by hand — see the diff.

- **`drive-hop.patch`** (pc #660 — live Z: host drive) — extends the WAT
  Open/Save common dialog (`src/09c3-controls.wat`) so the user can point-and-
  click between drives. `$opendlg_populate_listbox` adds a sibling-drive entry
  at a drive root ("[Z:]" at C:\, "[C:]" at Z:\); `$opendlg_try_navigate` routes
  those to the drive root; and the IDOK handler now prefixes the current
  directory to a relative filename so a Save names the right drive (without it a
  Save on Z: resolved against the guest CWD, c:\). The Z: drive itself (pc's
  /Home, live) is served app-side by `js/apps/wine/live-fs.ts`'s findFirstFile
  hydration — this patch is only the dialog UI. Additive; re-add by hand from
  the diff if it ever fails to apply after an upstream change.
- **`edit-menu-enable.patch`** (pc issue #659 follow-up) — makes the standard
  Edit menu commands (Cut/Copy/Paste/Delete/Select All) actually work in a
  plain `CreateWindow("EDIT")` host like Notepad, where upstream left them
  permanently greyed and inert. Two upstream gaps: (1) no WM_INITMENUPOPUP
  enable-state pass, so the items kept whatever grayed flag the template built;
  (2) `edit_command_target` located the target edit via a WND_RECORDS class
  scan (`ctrl_table_get_class == 2`) that only finds dialog-registered controls
  — Notepad's edit isn't one, so menu commands resolved to nothing (Ctrl+C
  worked only because it routes through `$focus_hwnd` directly). The patch:
  tracks the last edit to hold focus (`$last_focus_edit`, set in the edit
  WM_SETFOCUS handler — it survives the focus loss opening the menu bar
  causes); adds `$resolve_edit_target` (focused edit → last-focused edit →
  scan) used by both dispatch and a new `$menu_refresh_edit_enable` that
  reflects live selection/clipboard state onto the grayed bits each time a menu
  opens (`$menu_blob_set_gray`, the bit1 analog of the existing
  `$menu_blob_set_check`). Touches `src/{01-header,09c3-controls,09c5-menu,
  10-helpers}.wat`; disjoint from `clipboard-exports.patch`. NB: an hwnd is not
  a 0/1 boolean, so guard it with a plain `if`, never `(i32.and hwnd cond)` —
  an even handle (0x10002 & 1 == 0) silently drops out of a bitwise-and.

- **`winsock-wisp.patch`** (pc Wisp internet bridge — Wine usermode socket
  egress) — turns the hard-stubbed ws2_32 handlers in `src/09a-handlers.wat`
  (`socket`/`connect`/`send`/`recv`/`closesocket`/`gethostbyname`/`inet_addr`/
  `select`/`setsockopt`/`ioctlsocket`, all of which upstream fabricates a failure
  for) into real calls to ten new `(import "host" "sock_*")` functions declared
  in `src/01-header.wat`. The JS side (`js/apps/wine/worker/{guest-main,winsock}.ts`)
  blocks the interpreter worker on a SharedArrayBuffer + Atomics round to the
  main thread, where a Wisp client (`js/vnet/wan/wisp-client.ts`) relays each
  TCP stream to a third-party gateway — so a Win32 program's blocking sockets
  reach the internet. `gethostbyname` returns a pointer into a lazily
  `$heap_alloc`'d static `hostent` (new `$winsock_hostent` global) that JS fills
  with a synthetic address; `connect` maps that address back to the hostname so
  the gateway does the real DNS. A `$g2w_or0` helper NULL-guards select's
  optional fd_set pointers. Additive except the rewritten handler bodies; the
  bridge is always wired at Wine launch (`netSab` in `wine-worker-shell.ts`):
  `hostConnect` routes LAN/loopback (shell-server) without the Internet uplink,
  and WAN destinations use the control-panel Wisp path. Re-add by hand from the
  diff if it ever fails to apply after an upstream change.

- **`z-menu-bar-switch.patch`** (pc Wine menubar tracking) — while a dropdown
  is open, sliding onto another top-level bar item switches the open menu
  (Win32 menubar tracking; no click needed). Upstream `$menu_hover_from_point`
  only hit-tested inside the current dropdown; the click path already switched
  via `$menu_hittest_bar` + `$menu_open`. Hover now does the same when the
  pointed-to bar item has children. Also folds menu hover into
  `handleMouseMove` itself (menu mode owns moves, mirroring the mousedown
  early-return) and repaints when `menu_open_top` changes. Touches
  `src/09c5-menu.wat` + `lib/renderer-input.js`. Named `z-*` so it applies
  after the other menu patches. Additive; re-add by hand from the diff if it
  ever fails to apply after an upstream change.

- **`map-dialog-rect.patch`** (PuTTY / dialog-heavy Win32 apps) — implements
  `MapDialogRect`, which upstream left as `crash_unimplemented`. Converts a
  dialog-unit `RECT` in-place to pixels with the same 6×13 base units
  `GetDialogBaseUnits` already returns (`x' = x*6/4`, `y' = y*13/8`). PuTTY's
  config dialog calls this during `WM_INITDIALOG` and died before painting
  without it. Touches `src/09a-handlers.wat` only. Additive; re-add by hand
  from the diff if it ever fails to apply after an upstream change.

- **`create-dialog-ws-visible.patch`** (PuTTY / CreateDialog apps) — fixes so
  CreateDialog-based UIs actually appear and paint their children:
  1. `lib/renderer.js` `createDialog` honours template `WS_VISIBLE` (was
     hard-coded `visible: false`);
  2. `CreateDialogParamA` calls `host_show_window(SW_SHOW)` when the bit is
     set;
  3. After `WM_INITDIALOG` returns (`CACA0001`), auto-show top-level dialogs
     whose template omitted `WS_VISIBLE` (PuTTY 0.60's `SaneDialogBox` never
     calls `ShowWindow`). The auto-show ORs `WS_VISIBLE` into GWL_STYLE,
     drains the dialog's pending erase/ncpaint from `dlg_fill_bkgnd`, then
     flushes WAT-native child paints — without the style bit,
     `paint_drain_native_control_paints` cleared child paint flags as "not
     effectively visible", leaving a solid grey client.
  Also: `DestroyWindow` of a throwaway dialog clears `main_hwnd` instead of
  quitting; stubs `IsProcessorFeaturePresent` (FALSE) for newer CRT startups;
  system-class `CreateWindowEx` children get a real `CREATESTRUCT` (with
  `lpszName`) on synchronous `WM_CREATE` so BUTTON/STATIC labels aren't empty.
  Touches `lib/renderer.js`, `src/09a5-handlers-window.wat`,
  `src/09b-dispatch.wat`, `src/09a-handlers.wat`.

- **`treeview-putty.patch`** (PuTTY config category tree) — makes the
  WAT-native `SysTreeView32` usable for PuTTY's Session panel:
  1. Moves `TV_TABLE` from `0x9000` → `0x11400` (was overlapping
     `CONTROL_TABLE` and silently corrupting items);
  2. Normalises `TVI_ROOT`, stores `TVIF_PARAM`/`TVIF_TEXT`, implements
     `TVM_SELECTITEM` / `TVGN_CARET` / `TVM_GETITEMA` text copy-out;
  3. Posts `TVN_SELCHANGEDA` (never synchronous `SendMessage`) so PuTTY
     0.60's `WM_INITDIALOG` → `TreeView_SelectItem` can finish and the
     dialog auto-show before `create_controls` runs for `"Session"`;
  4. Paints item text + selection; `WM_LBUTTONDOWN` hit-tests rows for
     category switches.
  Touches `src/01-header.wat`, `src/09c2-treeview.wat`.

- **`sab-text-decoder.patch`** — `TextDecoder` rejects SharedArrayBuffer-
  backed views; `host.js` `h.log` and `lib/host-imports.js` `draw_text`
  `.slice()` first (same pattern as winsock cstr). Without this, TreeView
  `TextOut` during paint throws and leaves blank labels.

- **`caret-stubs.patch`** (PuTTY terminal window) — soft-stubs USER32 caret
  + IMM32 APIs that aren't in `api_table.json` yet (`CreateCaret` /
  `DestroyCaret` / `ShowCaret` / `HideCaret` / `SetCaretPos` /
  `GetCaretBlinkTime` / `ImmSetCompositionWindow` /
  `ImmSetCompositionFontA` / `ImmGetCompositionString*` / `ImmNotifyIME` /
  `TranslateCharsetInfo` / `GetDoubleClickTime` via `handle_fallback`
  name-hash match) and implements `GetCaretPos` (was `crash_unimplemented`).
  PuTTY's telnet/SSH session window calls these on open. Touches
  `src/09a-handlers.wat`, `src/09a6-handlers-crt.wat`.

- **`zz-set-keyboard-state.patch`** — soft-stub `SetKeyboardState` (not in
  `api_table.json`) so PuTTY's first keystroke doesn't `crash_unimplemented`
  and tear down the telnet session. Sorted after `z-winsock-async-select`
  (same `handle_fallback` site). Touches `src/09a6-handlers-crt.wat`.

- **`zz-putty-keyboard.patch`** — stop tripling PuTTY keystrokes: (1) real
  `TranslateMessage` posts `WM_CHAR` (shell no longer synthesizes it — see
  `wine-worker-shell.ts`); (2) `ToAsciiEx` returns 0 on key-up scan bit;
  (3) key `lParam` carries `KF_UP` / repeat so PuTTY's `TranslateKey` doesn't
  treat KEYUP as another KEYDOWN. Touches `src/09a-handlers.wat`,
  `src/09a5-handlers-window.wat`, `lib/renderer-input.js`.

- **`zzz-putty-config-panels.patch`** (PuTTY config dialog polish) — panel
  switches left ghosted labels because `InvalidateRect(..., TRUE)` erased with
  child exclusion and BS_GROUPBOX interiors are transparent; sync erase now
  uses a full-client fill (`brush|0x80000000`) then reseeds child paints.
  Also: TreeView `TVM_INSERTITEMA` copies `TVIF_TEXT` into owned heap (PuTTY
  reuses a scratch buffer); dialog edits get `WM_CHAR` only when focus is an
  EDIT (terminal stays single-char via ToAsciiEx). Touches
  `src/09a-handlers.wat`, `src/09c2-treeview.wat`, `lib/host-imports.js`,
  `lib/renderer-input.js`.

- **`zzzz-putty-open-dialog.patch`** (PuTTY Open + Category tree) — three
  gaps that left the config box looking broken and Open inert:
  1. `Set/GetWindowLong` positive indices must be real `cbWndExtra` storage,
     not aliases of `GWL_USERDATA`. PuTTY's `SaneDialogBox` zeroes
     `BOXFLAGS`/`BOXRESULT` at `DLGWINDOWEXTRA+0/+4` after `CreateDialog`,
     which wiped the dialog-ready userdata flag (`== 1`) so `WM_COMMAND`
     ignored Open/Cancel; also posts `WM_NULL` when `DF_END` is set so the
     stale `flags` local in the GetMessage loop wakes.
  2. WAT EDIT never sent `EN_CHANGE` on user edits — typed Host Name painted
     but never reached `cfg->host`, so Open only beeped (`cfg_launchable`).
     Notify on WM_CHAR / cut / paste / delete only — **not** `WM_SETTEXT`
     (Win32 omits it; firing during PuTTY `dlg_refresh` reenters layout and
     blanks the Session panel).
  3. TreeView: nested-if for `TVIF_TEXT` (aligned `psz` pointers are even —
     `(i32.and psz …)` dropped parent labels / GETITEM copy-out); expand
     glyph is a plain `[-]` via `frame_rect` instead of `draw_edge` (which
     looked like `"F"`).
  Touches `src/{01-header,09a-handlers,09a7-handlers-dispatch,09c-help,
  09c2-treeview,09c3-controls}.wat`.

- **`get-window-rect-reentrancy.patch`** — `get_window_rect` for `WS_CHILD`
  called `wnd_window_screen_*`, which calls back into `get_window_rect` for
  top-levels; a child with `parent=0` (or any re-entrant walk) recursed
  forever and wedged the guest (PuTTY Session panel dies on the Saved
  Sessions listbox `SetWindowPos`). Guard with `ctx._inGetWindowRect` and
  fall through to the JS window record. Touches `lib/host-imports.js`.

- **`z-run-slice-budget.patch`** — `host.js` `run()` executes the
  interpreter in ≤100ms wall-clock chunks (500-step sub-slices) and invokes
  optional `onSliceHeartbeat` between them, so a single heavy `WM_PAINT` can't
  pin the worker past the shell's 4s freeze watchdog. Touches `host.js`.

- **`z-putty-terminal-gdi.patch`** — PuTTY terminal half-width paint: (1)
  `CreateFontA` was reading weight/italic/face from the wrong stack slots
  (`face` @ `esp+52` was `iPitchAndFamily` / `FIXED_PITCH=1`), so Courier
  never loaded and cells used proportional `sans-serif` spaces (~half width);
  (2) `ExtTextOutA/W` ignored `ETO_OPAQUE` / `lpDx`, so backgrounds only
  filled `measureText` width. Fixes offsets + new `host.gdi_ext_text_out`.
  Touches `src/{01-header,09a-handlers,09a4-handlers-gdi}.wat`,
  `lib/host-imports.js`.

- **`z-yield-after-paint.patch`** — `GetMessageA` sets `$yield_flag` after
  delivering a posted message or `WM_PAINT` (same as `WM_TIMER`), so a heavy
  painter like PuTTY's terminal can't burn one `run()` slice past the shell's
  4s freeze watchdog under software GL. Touches `src/09a5-handlers-window.wat`.

- **`z-winsock-async-select.patch`** (PuTTY telnet dial) — makes a real
  winsock dial work for apps that `LoadLibrary`/`GetProcAddress` ws2_32
  (PuTTY 0.60) instead of linking the import table Wine already covers:
  1. `GetProcAddress` allowlists missing names (`htonl`/`ntohl`/`ntohs`/
     `inet_ntoa`/`bind`/`WSAAsyncSelect`/…) and returns a soft-stub thunk
     (`api_id=0xFFFF`) instead of NULL — without this, `try_connect` never
     reaches `socket`/`connect`;
  2. `$winsock_soft_stub` in `handle_fallback` implements those APIs
     (byte-swap helpers, static `inet_ntoa` buffer, no-op `bind`, and a
     real `WSAAsyncSelect` via new `host.sock_async_select`);
  3. Successful `connect` posts `FD_CONNECT` + `FD_WRITE` through
     `host.sock_post_event` (PuTTY only marks the session connected from
     `WM_NETEVENT`);
  4. `WSAGetLastError` reads `host_sock_last_error`; `DeleteMenu` returns
     FALSE so PuTTY's `while (DeleteMenu(m, 0, MF_BYPOSITION));` can't
     infinite-loop before `start_backend`.
  Touches `src/{01-header,09a-handlers,09a6-handlers-crt}.wat`. Named
  `z-*` so it applies after `winsock-wisp.patch` + `caret-stubs.patch`.
  JS side: `js/apps/wine/worker/{guest-main,winsock,protocol}.ts` +
  `wine-worker-shell.ts` (async-select registry, `sock-notify` for
  `FD_*`, `sock-connect-async` so WSAAsyncSelect `connect` returns
  `WSAEWOULDBLOCK` instead of parking the interpreter on ash spawn,
  non-blocking mode forced by `WSAAsyncSelect`).

- **`zz-winsock-surface.patch`** (pc issue #798 — the rest of ws2_32) — an
  entry point that is in neither `src/api_table.json` nor
  `$winsock_soft_stub` doesn't fail, it TRAPS: the runtime prints
  `UNIMPLEMENTED API: <name>` and hits `unreachable`, killing the guest. A real
  winsock EXE found that with `inet_ntoa` — the line right after
  `gethostbyname` in every period example — so this patch fills in the rest of
  the classic Winsock 1.1 surface: `gethostname`, `getsockopt`,
  `__WSAFDIsSet` (what `FD_ISSET` expands to — every `select()` caller needs
  it), `getservbyname`/`getservbyport`, `getprotobyname`/`getprotobynumber`,
  `gethostbyaddr`, `getaddrinfo`/`freeaddrinfo`, `inet_ntop`/`inet_pton`,
  `sendto`/`recvfrom`, `WSASetLastError`, the `WSAHtons`-family byte-order
  helpers, `WSASocketA/W`, and the blocking-hook family.
  Structure: a second chain, `$winsock_soft_stub2` (tried BEFORE
  `$winsock_soft_stub`, so its real `getservbyname` wins over that one's
  "return NULL"), plus `$winsock_hash_is_soft2` folded into
  `$winsock_gpa_allow` for the GetProcAddress path. Each entry only reads the
  stdcall args, `$g2w`-converts pointers and cleans the guest stack — the work
  goes to ONE new host import, `host.sock_api(op, …)`. Three more lazily
  allocated static buffers (`$winsock_servent`/`$winsock_protoent`/
  `$winsock_addrinfo`) back the pointer-returning calls, matching winsock's
  per-thread-static contract (so `freeaddrinfo` is legitimately a no-op).
  Touches `src/{01-header,09a6-handlers-crt}.wat`. Named `zz-*` so it applies
  after `z-winsock-async-select.patch` (same `handle_fallback` site).
  JS side: `js/apps/wine/worker/ws2-api.ts` (op codes + every struct layout,
  unit-tested in `ws2-api.test.ts`) wired in `guest-main.ts`; the guest's
  `gethostname` answers with pc's net-fs machine name, passed in `BootMessage`.
  Guarded end-to-end by `scripts/e2e/wine-ws2-surface.mjs` +
  `scripts/e2e/fixtures/ws2probe.c`. Still unimplemented ON PURPOSE (they trap,
  and #797 now turns that into a dialog): overlapped I/O (`WSASend`/`WSARecv`),
  the Winsock 2 event objects, the `WSAAsyncGetXByY` resolvers, and service
  registration.

## Refresh

Run `bash fetch.sh` (re-downloads every file above from the live demo site).
Then re-check: `host.js`'s `SOURCE_VERSION`, the `WAT_FILES` list in
`lib/compile-wat.js` (fetch.sh reads the live list — a new `.wat` file is
picked up automatically), and the integration points pc relies on
(documented in `js/apps/wine/worker/guest-main.ts`): `WineAssembly.getWasmModule`
(overridden), `apiTable` preload, `loadExe`'s fetch (bytes variant
reimplemented app-side), `_extraArgs` / `set_winver` hooks.

Do not hand-edit the fetched files here — re-run `fetch.sh`. Intentional local
changes go through `patches/` (reapplied by `fetch.sh`), never as a raw edit to
a fetched file, which the next fetch would silently clobber.
