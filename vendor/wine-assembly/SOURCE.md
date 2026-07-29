# wine-assembly — x86 PE interpreter in WebAssembly

Runs unmodified Windows 98 (Win32 PE) executables in the browser: an x86
interpreter + Win32 API layer hand-written in WebAssembly Text (WAT), with a
JS host that renders GDI to a canvas and services filesystem / registry /
audio / threading imports.

- Upstream: https://github.com/vgrichina/wine-assembly (MIT)
- Live demo (the artifact source): https://wine-assembly.berrry.app/
- Vendored version: upstream `SOURCE_VERSION = '101'` (see `host.js`),
  fetched 2026-07-14 by `fetch.sh`.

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

`fetch.sh` curls pristine upstream, then reapplies every `patches/*.patch` on
top (`git apply`). There is NO separate wasm build — `lib/compile-wat.js`
compiles the patched `src/*.wat` at runtime — so a patch takes effect on the
next launch with no rebuild.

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

- **`is-bad-string-ptr.patch`** (Comic Chat) — implements `IsBadStringPtrA` /
  `IsBadStringPtrW` (were `crash_unimplemented`). Classic `chat.exe` probes
  string args during MFC/OLE init; NULL → bad, otherwise walk until NUL /
  `ucchMax` against the same 32 MiB guest ceiling as `IsBadReadPtr`. Touches
  `src/09a-handlers.wat`.

- **`msgbox-auto-ignore-debug-assert.patch`** (Comic Chat) — `MessageBoxA`
  auto-returns `IDIGNORE` for VC++ CRT `Debug Assertion Failed!` dialogs
  (`MB_ABORTRETRYIGNORE`). The vendored 1.0-pre `chat.exe` is a debug build;
  those ASSERTs are no-ops in Release and Ignore is the keep-going choice.
  Still logs via `host_message_box`. Touches `src/09a5-handlers-window.wat`.

- **`wsastartup-negotiate-11.patch`** (Comic Chat) — `WSAStartup` negotiates
  the requested version instead of always writing 2.2. MFC `AfxSocketInit`
  asks for MAKEWORD(1,1) and rejects any other `wVersion`; Comic Chat's
  `CommunicationInits` failed with "Windows sockets initialization failed."
  Also fills `iMaxSockets`/`iMaxUdpDg`. Touches `src/09a-handlers.wat`.

- **`zzzz-add-font-resource-stub.patch`** (Comic Chat) — soft-stub
  `AddFontResourceA` / `RemoveFontResourceA` / `CoGetMalloc` in
  `handle_fallback` (not in `api_table.json`). InitInstance loads
  `COMIC.TTF` (report success; `CreateFont("Comic Sans MS")` falls back)
  and OLE probes `CoGetMalloc` (E_NOTIMPL + NULL until a real IMalloc
  lands). Touches `src/09a6-handlers-crt.wat`.

- **`zzzzz-stg-create-docfile-stub.patch`** (Comic Chat) — initial soft-stub
  of `StgCreateDocfile` (superseded by `zzzzzz-istorage-*` which returns a
  real minimal `IStorage`). Kept so `fetch.sh` reapplies cleanly in order.
  Touches `src/09a6-handlers-crt.wat`.

- **`zzzzzz-istorage-minimal.patch`** / **`zzzzzz-istorage-dispatch.patch`**
  (Comic Chat) — `StgCreateDocfile` returns an in-memory `IStorage` with
  working `QueryInterface`/`AddRef`/`Release` (other methods `E_NOTIMPL`).
  MFC `COleDocument::OnNewDocument` (`EnableCompoundFile`) requires `S_OK` +
  non-NULL storage or `ProcessShellCommand(FileNew)` aborts. COM methods
  dispatch via marker `0xCACA0030` + method index. Touches
  `src/09a6-handlers-crt.wat`, `src/09b-dispatch.wat`.

- **`zzzzzzz-postquit-noop.patch`** (Comic Chat) — `PostQuitMessage` is a
  soft no-op. MFC posts WM_QUIT when splitter `CreateView` fails during
  Comic Chat FileNew; that raced the first paint. Exit still works via
  `WM_CLOSE` (see next patch). Touches `src/09a5-handlers-window.wat`.

- **`zzzzzzzz-destroy-main-postshow.patch`** (Comic Chat) — after the guest
  has activated its primary window, `DestroyWindow(main_hwnd)` is ignored
  unless `DefWindowProc(WM_CLOSE)` armed `user_close_requested`. MFC's
  failed-frame teardown still called `DestroyWindow` after ShowWindow
  (which set `quit_flag` and killed the session a beat after first paint).
  Titlebar × / File→Exit go through `WM_CLOSE` and still quit. Touches
  `src/01-header.wat`, `src/09a-handlers.wat`, `src/09a5-handlers-window.wat`.

- **`zzzzzzzzz-exit-park-after-show.patch`** (Comic Chat) — clear/swallow
  premature `quit_flag` once shown; soft-ignore `ExitProcess` after show
  (MFC `InitInstance` returns FALSE → CRT exits) by parking on `CACA0029`
  (yield loop that still honors titlebar `WM_CLOSE`). Touches
  `src/01-header.wat`, `src/08-pe-loader.wat`, `src/09a-handlers.wat`,
  `src/09a5-handlers-window.wat`, `src/09b-dispatch.wat`.

- **`zzzzzzzzzz-soft-hold-eip0.patch`** (Comic Chat) — when the guest run
  loop sees `eip==0` but a top-level window is still visible, park on
  `CACA0029` instead of treating WinMain's return as process exit. Also
  sets `show_window_activated` on any top-level `ShowWindow` (not only
  `main_hwnd`). Touches `host.js`, `src/13-exports.wat`,
  `src/09a5-handlers-window.wat`, `src/09a-handlers.wat`.


- **`zzzzzzzzzzz-printdlg-soft-cancel.patch`** (Comic Chat) — `PrintDlgA`
  soft-returns FALSE (cancel) instead of showing the placeholder
  "Not implemented" stub dialog. MFC print prep during Comic Chat bring-up
  was popping that dialog over the just-adopted frame. Touches
  `src/09a-handlers.wat`.

- **`zzzzzzzzzzzz-getdlgitem-null.patch`** (Comic Chat) — `GetDlgItem`
  returns NULL when the child is missing (no more `0x20000|id` fakes), and
  `IsWindow` consults the real WND table. MFC `CSplitterWnd::CreateView`
  asserts `GetDlgItem(paneId) == NULL` before creating the pane; the old
  synthetic HWND made every empty splitter look occupied, so Comic Chat's
  nested comic/member/say panes never mounted. Touches
  `src/09a-handlers.wat`.

- **`zzzzzzzzzzzzz-gdi-mapmode-soft.patch`** (Comic Chat) — soft
  `SetMapMode` / `GetMapMode` / `Set*ExtEx` / `Get*ExtEx` / `LP↔DP` /
  `Scale*ExtEx` as MM_TEXT identity so Comic Chat's view paint doesn't
  `crash_unimplemented`. Touches `src/{01-header,09a-handlers,09a4-handlers-gdi}.wat`.

- **`zzzzzzzzzzzzzz-exitprocess-alive-park.patch`** (Comic Chat) — park
  `ExitProcess` when `main_hwnd` is `WS_VISIBLE` (not only
  `show_window_activated`), and set the activation flag on any non-hide
  `ShowWindow`. Nested child ShowWindows left the flag at 0 so CRT
  `ExitProcess(0)` called `host_exit` immediately after paint. Touches
  `src/{09a-handlers,09a5-handlers-window}.wat`.

- **`zzzzzzzzzzzzzzz-child-wm-size.patch`** (Comic Chat) — `MoveWindow` /
  `SetWindowPos` queue `WM_SIZE` with raw child cx/cy (no top-level chrome
  subtraction), and the ExitProcess park thunk (`CACA0029`) drains the
  post queue so splitter `RecalcLayout` runs without AfxWinMain's pump.
  Touches `src/{09a-handlers,09b-dispatch}.wat`.

- **`zzzzzzzzzzzzzzzz-unionrect.patch`** (Comic Chat) — implement
  `UnionRect` (bounding-box of two RECTs). MFC splitter RecalcLayout hits
  it while the ExitProcess park drains queued `WM_SIZE`s; the old
  `crash_unimplemented` tore down the WASM module mid-layout. Touches
  `src/09a-handlers.wat`.

- **`zzzzzzzzzzzzzzzzz-nested-child-create.patch`** (Comic Chat) — nestable
  child `CREATESTRUCT` / CBT slots (`image_base+0x100+depth*0x50` + WASM
  bookkeeping). MFC nested `CreateView` was smashing the outer
  `CCreateContext*` in the single scratch CREATESTRUCT. Touches
  `src/{01-header,10-helpers,09a5-handlers-window,09b-dispatch}.wat`.

- **`zzzzzzzzzzzzzzzzzz-scrollwindow-soft.patch`** (Comic Chat) — soft
  `ScrollWindow` / `ScrollWindowEx` (invalidate + success). Comic Chat's
  post-CreateView layout called ScrollWindow and `crash_unimplemented`
  tore the session down. Touches `src/09a-handlers.wat`.

- **`zzzzzzzzzzzzzzzzzzz-park-paint-drain.patch`** (Comic Chat) — ExitProcess
  park drains guest `WM_PAINT` after the post queue (native control paints +
  one dirty hwnd via `$wnd_send_message`). Soft-hold without AfxWinMain's
  pump left panes unpainted. Touches `src/09b-dispatch.wat`. Companion
  soft-hold resize seed lives in `host.js` (not patched — vendored runtime).

- **`zzzzzzzzzzzzzzzzzzzz-charupperbuff-soft.patch`** (Comic Chat) — soft
  `CharUpperBuffA` / `CharLowerBuffA` in `handle_fallback` (not in
  `api_table.json`). ChatInitialize uppercases nick/server buffers and
  previously `crash_unimplemented`. Touches `src/09a6-handlers-crt.wat`.
  Companion: soft-hold posts `WM_LOGINDLG` (`WM_USER+1`) to AfxFrameOrView
  children so first-login Connect runs without `OnActivateView` (`host.js`).

- **`zzzzzzzzzzzzzzzzzzzzz-modal-from-park.patch`** (Comic Chat) — when
  soft-hold's park drains `WM_LOGINDLG` via `$wnd_send_message`, Comic
  Chat's `DoModal` (DialogBoxParamA) starts inside that nested `$run`.
  Restoring the park EIP/ESP after the nested yield orphaned the Connect
  dialog: OK/`EndDialog` set flags but CACA0004 never ran, so the dialog
  never dismissed and IRC connect never started. Leave guest regs alone
  when a modal pump is live, hand CACA0029 off to `$dlg_loop_thunk`, and
  set `$handler_set_eip` on park re-entry. Touches
  `src/{09b-dispatch,09c3-controls}.wat`. Companion: post `WM_LOGINDLG`
  to every AfxFrameOrView child; DialogBoxParamA purges duplicates (`host.js`).

- **`zzzzzzzzzzzzzzzzzzzzzz-purge-logindlg.patch`** (Comic Chat) — when
  `DialogBoxParamA` starts, purge queued `WM_LOGINDLG` (`0x401`) so soft-hold
  posting to every AfxFrameOrView doesn't open a second Connect after the
  first modal returns. Adds `$post_queue_purge_msg`. Touches
  `src/09a-handlers.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzz-getnextdlggroupitem.patch`** (Comic Chat) —
  implement `GetNextDlgGroupItem` (WS_GROUP sibling walk). MFC `DDX_Radio` /
  Connect `OnOK` hit the old `crash_unimplemented` stub. Companion: host
  forces Connect `IDC_PORTNUM` to `6667` after dialog load when DDX left it
  at 0 (`host.js`). Touches `src/09a-handlers.wat`, `host.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzz-ctrl-find-by-id-export.patch`** (Comic Chat) —
  export `ctrl_find_by_id` so host.js can WM_SETTEXT Connect's port edit
  (controls aren't mirrored into `renderer.windows`). Touches
  `src/13-exports.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzz-park-enddialog-handoff.patch`** (Comic Chat) —
  ExitProcess park must enter `$dlg_loop_thunk` whenever `$dlg_pump_hwnd` is
  set — including after `EndDialog` from a nested `send_message`. Otherwise
  Connect OK sets `dlg_ended` but never tears down. Touches `src/09b-dispatch.wat`.
  Companion: host auto-Enter on Connect after forcing port (`host.js`).

- **`zzzzzzzzzzzzzzzzzzzzzzzzzz-enddialog-steer-loop.patch`** (Comic Chat) —
  after nested `send_message` hits `EndDialog`, steer EIP to `$dlg_loop_thunk`
  (sync-msg ret leaves EIP=0). Keep EIP only when nested DoModal redirected
  to `dlg_proc`/`dlg_loop` — ordinary mid-modal sends (Connect port
  `WM_SETTEXT`) must restore the pump EIP. Log `0xE2170114` from `EndDialog`.
  Touches `src/{09c3-controls,09a-handlers}.wat`. Host posts `WM_COMMAND IDOK`
  after forcing the port (`host.js`).

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzz-getwindowtext-controls.patch`** (Comic Chat) —
  `GetWindowTextA` / `GetWindowTextLengthA` read WAT control text via
  `WM_GETTEXT` / `WM_GETTEXTLENGTH` (mirrors `SetWindowTextA` /
  `GetDlgItemTextA`). Host `_windowText` only has top-level captions, so MFC
  `DDX_Text` saw empty/0 for Connect's port after `WM_SETTEXT` and DDV blocked
  OK/`EndDialog`. Touches `src/09a-handlers.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzz-mfc-domodal-handoff.patch`** (Comic Chat) —
  MFC `CDialog::DoModal` uses `CreateDialogIndirect` + `RunModalLoop`, not
  `DialogBoxParamA`. Soft-hold park drained `WM_LOGINDLG` via nested
  `$wnd_send_message`, then restored ExitProcess-park EIP after GetMessage
  yielded — abandoning DoModal so Connect never reached OnOK/IRC. Keep
  non-zero guest EIP after nested send; park must not re-pin CACA0029;
  `CreateDialogParamA` purges duplicate `WM_LOGINDLG` (0x401). Also route
  class-5 ComboBox messages through the WAT combo proc so MFC subclassing
  cannot swallow `WM_SETTEXT`/`CB_*` (empty nickname blocked OnOK). Touches
  `src/09c3-controls.wat`, `src/09b-dispatch.wat`, `src/09a5-handlers-window.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-wsock-ordinal-iat.patch`** (Comic Chat) —
  Comic Chat imports `WSOCK32` entirely by ordinal. Missing `#101`
  (`WSAAsyncSelect`) / `#52` (`gethostbyname`) / `#7` (`getsockopt`) /
  `#57` (`gethostname`) / `#20`/`#17` (`sendto`/`recvfrom`) / `#112`
  (`WSASetLastError`) made Connect's post-OK dial crash as
  `UNIMPLEMENTED API: <ord>`. Map those ordinals; return `0xFFFF` for
  soft-stub-only names; `$process_dll_imports` resolves ordinals via host;
  `$win32_dispatch` routes `0xFFFF`+ordinal (and ORD-marker last-chance)
  through `$winsock_soft_hash_for_ordinal` → `$winsock_soft_stub`. Touches
  `lib/host-imports.js`, `src/08b-dll-loader.wat`, `src/09b-dispatch.wat`,
  `src/09a6-handlers-crt.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-wsock-ordinal-softarm.patch`** (Comic Chat) —
  Soft-stub IAT ordinals whenever the thunk is ordinal-tagged (high bit),
  not only when `api_id == 0xFFFF`. A stale/bad api_id otherwise fell through
  to `handle_fallback("<ord>")` and crashed post-Connect. Touches
  `src/09b-dispatch.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-listview-items.patch`** (Comic Chat) —
  Real minimal `SysListView32`: `LVM_INSERTITEMA` / `GETITEMCOUNT` /
  `DELETEALLITEMS` / `SETITEMSTATE` / `GETNEXTITEM` / `GETITEMTEXTA` plus
  paint + click/dblclick `WM_NOTIFY`. Comic Chat's Chat Room List was a paint
  stub, so IRC `322` rooms never appeared and Join had nothing to select.
  Touches `src/09c3-controls.wat`. Host.js selects `#lobby` and posts Join.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-listview-sendmessage.patch`** (Comic Chat) —
  Guest `SendMessageA(LVM_*)` for class-18 controls bypasses MFC AfxWndProc
  (same pattern as TreeView’s `0x1100` intercept). Without this, only host.js
  `ex.send_message` reached WAT ListView — Comic Chat’s own IRC 322 inserts
  never did. Touches `src/09a5-handlers-window.wat`.
- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-mm-twips-bitblt.patch`** (Comic Chat) —
  real `MM_TWIPS` mapping (`SetMapMode` / `LP↔DP` / extents on the host DC) and
  `BitBlt`/`StretchBlt` acceptance of negative logical height. Comic Chat's
  page panels blit with `height=-unitHeight` under Y-up twips; the old
  `bh <= 0` guard dropped every panel, leaving blank white panes after Go To.
  Also `GetClipBox` DPtoLPs the RECT (PageView bails when clip.bottom stays device-Y-down). After Go To, host fills 0×0 PageView/MemberList into sized splitter panes (parent-relative), syncs `DeferWindowPos`→`CONTROL_GEOM`, and `CreateWindowEx` calls `host_set_parent`. Touches `lib/host-imports.js`, `host.js`, `src/{01-header,09a-handlers,09a5-handlers-window,13-exports,09a4-handlers-gdi}.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-listview-keep-lparam.patch`** (Comic Chat) —
  Do not rewrite InsertItem `lParam` from a missed `LVN_GETDISPINFO` reflect —
  Comic Chat stores `roomIndex` there, not a text pointer. Touches
  `src/09c3-controls.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-msgbox-idignore.patch`** (Comic Chat) —
  host `message_box` returns IDIGNORE (5) for VC++ debug assert dialogs /
  MB_ABORTRETRYIGNORE. Returning IDOK aborted Join/Say into ExitProcess
  park so HostBot never loaded `anna.avb`. Touches `lib/host-imports.js`
  (+ matching override in `host.js`).

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-imagelist-add.patch`** (Comic Chat) —
  soft-stub `ImageList_Add` in `$handle_fallback` (count bump like
  `ImageList_AddMasked`). Channel JOIN's `AddToImageList` was
  `crash_unimplemented` → WASM `unreachable`, dropping the IRC session
  before any HostBot panels. Touches `src/09a6-handlers-crt.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-imagelist-draw.patch`** (Comic Chat) —
  soft-stub `ImageList_GetImageCount` / `ImageList_Draw` / related ImageList
  draw helpers in `$handle_fallback` so MemberList / avatar list paint does
  not `crash_unimplemented` under soft-hold. Touches `src/09a6-handlers-crt.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-stosd-oob-guard.patch`** (Comic Chat) —
  DF=0-only guard on `$th_rep_stosd`: skip forward `REP STOSD` fills that
  would trap `memory.fill` (corrupt ECX/EDI from empty-buffer `FD_READ` →
  OnReceive). Logs `0xE2175705` + eip/edi/ecx/bytes. Does not clamp DF=1
  (that corrupts CRT memsets). Touches `src/05b-string-ops.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-comic-say-submit.patch`** (Comic Chat) —
  After Go To, host SETTEXTs the Say EDIT and sync-sends `WM_COMMAND`
  `ID_ACTIONS_SAY` on the Say parent / main frame (WAT class-2 EDIT swallows
  WM_CHAR CR so `CSayCtrl::OnChar` never runs). Rebinds guest memory after
  each `send_message` (growth detaches views). Touches `host.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-blt-scale-twips.patch`** (Comic Chat) —
  When `BitBlt` sees twip-sized extents on an MM_TEXT DC (mapMode 0), scale
  ÷15 (96 DPI MM_TWIPS) instead of skipping — skip left PageView blank.
  Touches `lib/host-imports.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-isbadreadptr-stack.patch`** (Comic Chat) —
  `IsBadReadPtr` used a 32 MiB guest VA ceiling, but the soft-hold stack lives
  at ~`0x04000000` and the heap above it. Every MFC `ASSERT_VALID` on a stack
  `CDC`/`CObject` (FillSolidRect wingdix:215, list_p:47, array_p, …) failed and
  poisoned ProcessSay/OnDraw before mode-6 BitBlt. Align with `IsBadWritePtr`
  (NULL-only bad) and raise `IsBadStringPtrA/W` ceiling to 256 MiB. Touches
  `src/09a-handlers.wat`.


- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-chatroomlist-goto-retry.patch`** (Comic Chat) —
  Chat Room List Go To automation retried on empty dialog title (SetWindowText
  races) and polls/`destroy_window` until the dialog closes so pane-fill +
  PageView paint actually run. Also widen mode-0 twips BitBlt scale for narrow
  unitWidth. Touches `host.js`, `lib/host-imports.js`.


- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-blt-present-phaseb-dc.patch`** (Comic Chat) —
  Treat Phase-B `alloc_window_dc` handles (`0x300001+`) as window DCs in
  BitBlt/StretchBlt (`_isWindowDcAny`), and sync-`repaint()` on the SRCCOPY
  early-return path so MM_TWIPS panel blits composite to the wine view
  (previous present sat after SRCCOPY `return 1` and gated on legacy
  `_isWindowDC`, so panels stayed blank white). Touches `lib/host-imports.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-mm-twips-primitives.patch`** (Comic Chat) —
  Apply the same LP→DP (+ `_unbakeOrg`) path BitBlt already uses to
  `FillRect` / `Rectangle` / `Ellipse` / `Polygon` / `LineTo` / `Arc` /
  `IntersectClipRect`. PageView OnDraw paints the retained panel under
  `MM_TWIPS` (Y-up twip extents); without mapping, fills landed off the
  154² DIB (solid black SRCCOPY) while BitBlt still presented the empty
  panel. Touches `lib/host-imports.js` (cache bump `pc-comic-chat-170`).

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-comic-chat-lobby-relayout.patch`** (Comic Chat) —
  The pane blanket-fill left every lobby pane stacked full-size at (0,0), so
  the title panel painted into a window-sized page view (giant stacked title
  text). Post a real `WM_SIZE` to the main frame once panes fill — MFC's
  RecalcLayout runs fine now (the old "re-enters and hangs" note predates the
  soft-DE/SEH + IDIV0 fixes) — then refit `SysListView32`/`EDIT`/toolbar
  content into their now-sized panes and re-select page views at paint time.
  Also raise the `CW_USEDEFAULT` fallback 400×300 → 560×420 (renderer +
  CreateWindowExA) so `SetPanelsWide` computes real Comic Chat panel
  proportions. Touches `host.js`, `lib/renderer.js`,
  `src/09a5-handlers-window.wat`, `lib/host-imports.js` (cache bump
  `pc-comic-chat-179`).

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-soft-de-seh-cap.patch`** (Comic Chat) —
  All `#DE` paths soft-DIV0 (mem/8/16/overflow too) so UpdateBars cannot
  `raise_exception` mid-OnDraw; SEH frame/scope walk caps (`0xE21700E2`/
  `00E3`) so corrupt soft-hold chains cannot wedge `$run` after RealizePalette.
  Touches `src/05-alu.wat`, `src/11-seh.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-dib-defer-canvas.patch`** (Comic Chat) —
  Defer OffscreenCanvas in `CreateDIBSection` (lazy via `_getDrawTarget`) so
  nested `send_message` OnDraw cannot wedge on SwiftShader canvas alloc; log
  post-DIB IAT names + paint-chunk EIPs; always surface `0xE217****` markers.
  Touches `lib/host-imports.js`, `host.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-ondraw-unwedge.patch`** (Comic Chat) —
  Unwedge PageView OnDraw after CreateRetainedPanel: soft-DIV0 (UpdateBars
  IDIV0 under soft-hold), strlen/wcslen 4096 cap, decode_block insn+prefix
  caps (`$th_block_end`), SelectPalette non-zero prev so RealizePalette runs,
  GetDeviceCaps default 96 DPI + CreateDIBSection min 160². Touches
  `src/05-alu.wat`, `07-decoder.wat`, `09a-handlers.wat`, `10-helpers.wat`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-dib-min-retained.patch`** (Comic Chat) —
  Default `GetDeviceCaps` to 96 DPI (unset EAX made LOGPIXELS read as 0) and
  bump tiny `CreateDIBSection` extents to 160² so CreateRetainedPanel cannot
  allocate a 1×1 DIB. Touches `src/09a-handlers.wat`.


- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-pageview-ondraw.patch`** (Comic Chat) —
  Soft-stub GDI path APIs (`BeginPath`/`EndPath`/`StrokePath`/`CloseFigure`/…)
  so `CUnitPanel::DrawBorder` does not `crash_unimplemented`; restore
  `GetClipBox`→DPtoLP so PageView OnDraw enters; drop host `#lobby`
  placeholder and post real PageView `WM_PAINT`. Touches
  `src/09a6-handlers-crt.wat`, `src/09a-handlers.wat`, `host.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-syslistview-createwindow.patch`** (Comic Chat) —
  `CreateWindowEx("SysListView32")` maps to WAT class 18 (MemberList is
  `CListCtrl::Create`, not a dialog template — previously stayed Afx so
  `LVM_INSERTITEM` never filled WAT state and the member pane stayed blank).
  Export `ctrl_adopt_listview`; after Go To host adopts/seeds ComicGuest +
  HostBot and host-paints a `#lobby` PageView placeholder (guest OnDraw still
  hangs park under MM_TWIPS). Touches `src/09a5-handlers-window.wat`,
  `src/13-exports.wat`, `host.js`.

- **`zzzzzzzzzzzzzzzzzzzzzzzzzzzz-force-end-dialog.patch`** (Comic Chat) —
  export `force_end_dialog` so host can finish Connect when synthetic
  `WM_COMMAND(IDOK)` returns 0 from the MFC dlgproc under soft-hold.
  Registry-seeded members are already valid; DoModal(IDOK) proceeds to IRC.
  Touches `src/13-exports.wat`. Companion: `host.js` fallback after auto-OK.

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
- **`zzzz…zz-comic-chat-lobby-render.patch`** (Comic Chat) — the fixes that
  make an MFC frame lay out and paint at all. Chrome polish (member list +
  say row):
  - **Member list is framed.** Report-style `SysListView32` (the member list,
    the Chat Room List) now paints a sunken 3D client edge unconditionally and
    insets its rows/selection off it — the frame the control painter already
    knew how to draw never appeared because the member list is a
    `CListCtrl::Create` whose `WS_EX_CLIENTEDGE` our `CreateWindowEx` path
    never recorded. `CreateWindowEx` now also records `dwExStyle` for detected
    controls (so client-edge edits/statics created that way frame too).
  - **Member list is flush to the top of its pane.** An earlier `host.js`
    `fixMemberListPane` reserved a hard-coded 40px "header" band above the
    `SysListView32` (to avoid a "header sibling" covering row 0) — but no such
    sibling exists in the guest window tree, so it only produced an empty gap
    and force-fit the list into the wrong parent/size, fighting the guest's
    own MFC layout (which correctly seats the list at `0,0` inside its
    `AfxFrameOrView` host). `header = 0` + a `w.y === 0` skip-guard lets that
    native layout stand; the automation now only intervenes when the list is
    genuinely mislaid, and the member list sits flush at the top like the
    reference.
  - **The say-row input box is visible.** host.js's pane-fill + `refitContent`
    used to size the say-row `ToolbarWindow32` (gesture buttons) to the FULL
    row width, covering the say EDIT that shares the row — the input box
    vanished. The toolbar is now a narrow left strip (≤148px) so the EDIT
    shows to its right.
  Still flat (app-window, not control, client edges — a deeper
  `DefWindowProc` NCCALCSIZE/NCPAINT change): the avatar self-preview and the
  emotion-wheel panes; and the member rows have no per-member icon yet
  (needs a real `LVSIL_SMALL` ImageList).
  - **`msctls_statusbar32` is a real control class (19)** with
    `SB_GETBORDERS` / `SETTEXT` / `GETTEXT` / `SETPARTS` / `GETPARTS` /
    `GETRECT` / `SETMINHEIGHT` / `SIMPLE` + paint, plus SB_* intercepts in
    `SendMessageA` and `DefWindowProcA` so MFC's subclass can't swallow them.
    `CStatusBar::CalcFixedLayout` derives the frame's whole layout from an
    UNINITIALISED stack array filled by `DefWindowProc(SB_GETBORDERS)`; with
    no status-bar class that call was a no-op, the bar claimed the entire
    client area, and every splitter pane collapsed to 0×0 (blank window).
  - **`SetFocus` on the already-focused window sends nothing** (Win32
    contract). Re-dispatching `WM_SETFOCUS` looped forever with any control
    that notifies its parent on focus — Comic Chat's Connect combo span
    ~18k `WM_COMMAND`/s.
  - **Read-back canvases are `willReadFrequently`** (memory DCs, back
    canvases). Every `SRCCOPY`/ROP blit reads pixels with `getImageData`; on a
    GPU-backed context one 100×93 blit took 11 s. The leftover pixel-probe
    instrumentation that forced further read-backs is removed.
  - **Chat Room List presses the real Go To** instead of destroying the dialog
    and hand-filling panes, and the soft-hold `WM_LOGINDLG` is skipped once a
    Connect dialog has been seen (a second forced login re-ran
    `ChatInitialize` on a live session).
  - Debug (`cb.wine.treeDebug=1`): window-tree + geometry dumps, send/post/
    SetFocus/paint tallies, and a slow-host-call log. Touches `host.js`,
    `lib/{host-imports,renderer}.js`,
    `src/{01-header,09a-handlers,09a5-handlers-window,09b-dispatch,09c3-controls,10-helpers,13-exports}.wat`.
  - **Round 1 additions** (four merged lanes, gaps A/B/C/D):
    - **Real-JOIN plumbing (still blocked)**: the `AddToMembersList` PE patch
      (VA 0x421BFE) is reverted to pristine bytes; `comicFakeJoin`/
      `sockDebug` now correctly read from `BootMessage` instead of a
      dedicated Worker's nonexistent `localStorage` (were always falling back
      to their default regardless of the setting); a rolling host-import-name
      ring buffer (`self._apiRing` → `[wine-assert-ring]`) logs the last ~60
      real API calls before a VC++ debug assert fires, throttled per assert
      site. The guest still never issues a real IRC `JOIN` — a reentrant
      `CreateWindowExA`/CBT-hook assert loop (`winocc.cpp:290` →
      `wincore.cpp:967` ×2) fires during the SDI room-switch churn right
      after the real "Go To" click, before `ChatJoinChannel()` runs.
      `comicFakeJoin` stays on by default; `host.js`'s member-list seeding is
      unchanged. `scripts/e2e/comic-chat-lobby.mjs` gained a `REAL_JOIN=1` env
      toggle to exercise this path directly.
    - **StretchDIBits ROP dispatch** (`gdi_stretch_dib_bits`, avatar preview):
      previously always behaved as `SRCCOPY` regardless of the `rop`
      argument, which broke Comic Chat's AND/PAINT masked-sprite avatar
      compositing (`StretchDIBits(SRCAND)` then `StretchDIBits(SRCPAINT)`).
      Added full ROP dispatch mirroring `gdi_bitblt`'s (source-less ROPs
      short-circuit, `SRCCOPY` keeps the fast path, a new complex-ROP path
      handles `SRCAND`/`SRCPAINT`/`SRCINVERT`/`NOTSRCCOPY`/`DSna`/`SDna`/
      `NOTSRCERASE`/`MERGEPAINT` via `_drawWithClip`/`_clippedPut`), reusing
      `gdi_bitblt`'s size-keyed canvas cache (a naive per-call allocation hit
      the frozen-app watchdog at 23s/blit). `CreateDIBSection` now also flags
      1bpp bitmaps as mono, matching `CreateBitmap`/`CreateDIBitmap`. Fixed
      the emotion wheel end-to-end (was hidden behind a watchdog dialog); the
      avatar figure itself is still black because the guest issues only the
      `SRCAND` mask blit and never a follow-up `SRCPAINT` for the color art —
      an upstream guest-execution-path gap, not a masking bug.
    - **Avatar-preview mask no longer renders solid black**: a memory-DC
      bitmap's backing `OffscreenCanvas` started fully transparent; GDI has no
      alpha channel, so `getImageData` read that back as opaque black, and
      `dr0 & sr` (the `SRCAND` mask combine) is always `0` when `dr0` starts
      `0` — producing a solid black rectangle wherever the character
      silhouette should be, regardless of the mask content. `_ensureBitmapCanvas`
      (shared by both `_getDrawTarget` paths) now white-fills a freshly-created
      memory-DC bitmap instead — matching this app's black-on-white comic-page
      convention; any bitmap that gets real content overwrites every pixel
      right after (`_syncDibSection`/`LoadBitmap`/`CreateDIBitmap`), so this
      only changes behavior for scratch/compositing bitmaps never explicitly
      filled. The character silhouette itself still doesn't render — traced
      (via `[wine-sdb-hist]`/`[wine-sdb-rawhist]`, gated on `_ccWineDbg`) to
      the guest's own 1bpp mask-bitmap buffer reading back all-zero at
      `StretchDIBits` time and the guest never issuing the expected
      follow-up `SRCPAINT` call at all — a separate avatar-art-loading bug
      upstream of GDI ROP/mask handling. Also fixed the complex-ROP `catch`
      block's dead logging (was gated on Node's `process.env`, always
      undefined in-browser; now also logs under `_ccWineDbg` as
      `[wine-sdb-err]`).
    - **Multi-panel comic-strip layout unstuck**: three of the four
      `SplitHeight` guard-cave exit jumps (added across `f03f68e`..`9bb0164`,
      see "Local PE patches" in `vendor/wine-demos/comic-chat/README.md`)
      landed inside the *tail* of the instruction their `jmp` had partially
      clobbered, so guest execution parked at the same EIP forever and the
      panel-layout retry never terminated — every run showed exactly one
      oversized title panel no matter how many chat lines arrived. Three tiny
      fixup stubs at `0x535320`/`0x535330`/`0x535340` re-execute the clobbered
      instruction before jumping to the real resume point; verified the guest
      now BitBlts into distinct grid slots (`0,0` / `163,0` / `0,163`) instead
      of repainting one slot forever. Also implemented `PolyBezier`/
      `PolyBezierTo`/`PolylineTo` (`09a-handlers.wat`) — Comic Chat's balloon-
      outline code calls `PolyBezierTo` via `DrawArc2`, and these were hard
      `crash_unimplemented` stubs that trapped the guest on any panel with a
      balloon outline; balloon splines and text now render. Fixed a
      `StretchDIBits` bug where twips-scale dest rects (e.g. a 167×393 source
      stretched to 2554×6010, ≈15.3× — twips-per-pixel-at-96dpi) were read as
      raw device pixels and silently dropped; now mapped through the same
      LP→DP helper other GDI prims use, falling back to `gdi_bitblt`'s
      existing "huge → probably twips, /15" heuristic. Debug (always-on,
      capped): `[wine-fsopen]` for every `.bmp` `CreateFile`, `[wine-draw]`
      for `FillRect`/`Rectangle`/`Ellipse`/`PolyBezier*`/`ExtTextOut` against
      the retained-panel DIB — added because this codebase's verbose-logging
      gate was never wired up anywhere and was silently dark. Backdrop art
      (`ComicArt/Backdrop/field.bmp`) still doesn't composite: the file opens
      via `CreateFile` but no matching `ReadFile`/decode/draw call for it
      appears anywhere afterward — panels still fill solid black rather than
      backdrop art, open for a follow-up round.
    - **ToolbarWindow32 control (class 20) + status-bar geometry**: a real
      `CreateWindowEx` class + `TB_BUTTONSTRUCTSIZE`/`TB_ADDBITMAP`/
      `TB_ADDBUTTONS`/`TB_SETBUTTONSIZE`/`TB_AUTOSIZE`/`TB_GETITEMRECT`/
      `TB_BUTTONCOUNT` via `SendMessageA`/`DefWindowProcA` intercepts (same
      MFC-subclass carve-out shape as StatusBar/ListView), a `WM_PAINT`
      raised-3D-face renderer, and a `CreateToolbarEx` that registers real
      class/state/geometry instead of an orphaned host window. `$wnd_send_message`
      (the `0xCACA0029` park-drain posted-message path) now carves out
      StatusBar(19)/Toolbar(20) the same way it already special-cased
      ListView(18) — a posted `WM_PAINT` for either was silently landing in
      `AfxWndProc`'s no-op default paint. Fixed `GetTextMetricsA`'s
      `tmInternalLeading` (was always 0) and `GetTextMetricsW` (was
      hardcoded 16/8 regardless of the selected font). Added a `host.js`
      geometry fallback for the real `msctls_statusbar32` child, since this
      MFC build's `CFrameWnd::RepositionBars` never calls
      `MoveWindow`/`DeferWindowPos` on it. The status bar's geometry is now
      correct (554×20, was 0×0) and both new wndprocs run `WM_PAINT` with
      correct size. A follow-up in the same lane (`host.js`'s
      `fixSayRowOverlap()`, re-run at fill-time AND every `paintPageViews`
      cycle) found the status bar and the say-row EDIT/toolbar were both
      claiming overlapping rows of the ONE shared per-window back-canvas —
      MFC never actually `RepositionBars`-shrinks the client area in this
      build, so whichever `WM_PAINT` drains last on a tick won that strip —
      and pushes the say row up so it no longer overlaps the status bar's
      sunken top edge. Also found the say-row toolbar never receives a
      single `TB_ADDBUTTONS` call in any run (likely a `LoadBitmap`/resource-
      decode gap upstream, same family as backdrop art not compositing);
      `09c3-controls.wat`'s `toolbar_wndproc` now synthesizes a paint-time-
      only placeholder button row (never written to `$state`) when its
      button count is 0, so the say row renders as a recognizable toolbar
      instead of a blank grey strip — real buttons (`n>0`) always take over
      the moment `TB_ADDBUTTONS` does land. Along the way, fixed a real,
      general bug: `gdi_fill_rect`'s system-color table was missing
      `COLOR_APPWORKSPACE` (13) entirely, so every toolbar's placeholder
      glyph silently resolved to the same color as its own button face
      (invisible). Status-bar pane TEXT and real (non-placeholder) toolbar
      buttons remain unfixed — both are gated on the guest never issuing
      `SB_SETTEXTA`/`TB_ADDBUTTONS` at all, a deeper app-level/resource-
      loading root cause outside this lane's paint-only scope.
    - **Merge-time integration note (gaps B+C on `gdi_stretch_dib_bits`)**:
      B's twips/device-mapping fix (`_adw`/`_adh`/`_adx`/`_ady`, computed via
      `_mapRectLogical` + the "huge → probably twips, /15" fallback) and
      C's/A's ROP-dispatch branch (SRCCOPY fast path vs. the complex-ROP
      pixel-combine path) were developed independently against the same
      function on diverging lanes and had to be reconciled by hand at merge
      time — the ROP-dispatch branch previously used the RAW `xDst`/`yDst`/
      `Math.abs(wDst)`/`Math.abs(hDst)` args; it now consumes the SAME
      device-mapped `_adx`/`_ady`/`_adw`/`_adh` the SRCCOPY path already used,
      so a twips-scale complex-ROP blit (the avatar mask/paint pair) gets the
      LP→DP correction too, not just SRCCOPY.
  - **Round 2 additions** (four merged lanes, gaps G1–G4):
    - **G1 — `DestroyWindow` now dispatches `WM_DESTROY`/`WM_NCDESTROY` to the
      TARGET window, not just its children** (still gated by the fix, not the
      acceptance criterion): real Win32's `::DestroyWindow()` sends
      `WM_DESTROY` (children still alive) then `WM_NCDESTROY` (after) to the
      window's OWN wndproc before dropping bookkeeping — MFC's
      `AfxWndProc` `WM_NCDESTROY` handling is what detaches a `CWnd` from the
      guest's permanent-HWND map. Both destroy paths (`handle_EndDialog`'s
      modeless-dialog branch in `09a-handlers.wat`, and the general
      `$wnd_destroy_recursive` in `09c-help.wat` used by every guest
      `::DestroyWindow()`) only ever tore down *children*. Skipping the
      target's own `WM_NCDESTROY` left `ChatRoomList`'s map entry attached
      forever, so `DoModal()`'s later `CWnd::DestroyWindow()` call tripped
      `wincore.cpp:967`'s `ASSERT(pMap->LookupPermanent(hWndOrig)==NULL)` in a
      self-repeating cascade. Fixed by dispatching both messages via
      `$wnd_send_message` before dropping bookkeeping, in both places —
      `wincore.cpp:967` dropped from a repeating cascade to a handful of hits
      per run. A `[wine-assert-tally]` diagnostic (`host.js`, gated on
      `cb.wine.treeDebug`) was added because the existing per-site
      "show 3 then suppress" throttle hid true assert volume; it revealed the
      REAL dominant blocker is `barstat.cpp:410` (`CStatusBar::_GetPanePtr`,
      ~24k/24k assertish hits in a `REAL_JOIN=1` run), firing from BOOT-TIME
      `CMainFrame` window construction — concurrent with a
      `wincore.cpp:507` CBT-hook reentrancy assert — not from the
      `SwitchToRoom` room-switch churn a prior round's diagnosis pointed at.
      The guest still never issues a real IRC `JOIN`; `comicFakeJoin` stays
      on by default. Next lead: the top-level (non-child) `CreateWindowExA`
      CBT-hook continuation in `09a5-handlers-window.wat` uses single
      globals (`$createwnd_saved_hwnd`/`_ret`, `$cbt_hook_ret_thunk`) with no
      depth-stacking, unlike the child path's already-solved
      `$child_cbt_depth`/`$child_cs_slot` — a nested top-level
      `CreateWindowExA` during `CMainFrame`'s `OnCreateClient` (member-list
      frame / toolbar / bodycam) would clobber that single slot and corrupt
      MFC's window bookkeeping from the very first window built.
    - **G4 — `DeferWindowPos` now queues `WM_SIZE`** (`09a-handlers.wat`,
      `host.js`): MFC's splitter lays out every lobby pane via
      `DeferWindowPos`/`EndDeferWindowPos`, and `$handle_DeferWindowPos`
      updated the window's geometry record (so `GetClientRect` was already
      correct) but — unlike `MoveWindow`/`SetWindowPos`, which already do —
      never queued `WM_SIZE`. Comic Chat's `CBodyCam` (avatar preview +
      emotion wheel) caches its circle radius and all 8 emotion-icon offsets
      in `CacheBullSide`, which only runs from `WM_SIZE`; with the message
      never delivered, it ran once against a stale ~158px placeholder width
      (~1.6× the real 100px pane), inflating the icon-placement radius so
      only near-vertical icons showed at all (and even those clipped) while
      east/west icons landed off-pane entirely. Fix mirrors
      `MoveWindow`/`SetWindowPos`'s existing WM_SIZE-queue logic (same
      `SWP_NOSIZE`/top-level-chrome handling) — a shared runtime path, so
      PuTTY/WordPad/Solitaire/NSIS installers get real `WM_SIZE` delivery
      through `DeferWindowPos` too. Making delivery reliable exposed a
      second, previously-masked bug: `host.js`'s MemberList-pane-matching
      fallback took a one-shot snapshot before the member-list sub-frame and
      its MDI-frame ancestor had diverged in size, sometimes picking the
      wrong (larger) pane — fixed by preferring the smallest-area qualifying
      candidate and re-checking against live geometry from
      `paintPageViews`. Debug additions (gated on `cb.wine.treeDebug`):
      `[wine-clip]` for narrow `BeginPaint` clip regions, `[wine-draw-small]`
      for sub-80px ellipses, `hwnd` added to `[wine-sdb]`.
    - **G3 — avatar-preview figure was invisible: 1bpp `palette[bit] ||`
      falsy-zero bug** (`lib/host-imports.js`, three call sites in
      `gdi_set_dib_bits`/`gdi_stretch_dib_bits`): `tux.avb`'s drawing bitmap
      uses the standard `palette[0]=white(0xFFFFFF)`/`palette[1]=black(0)`
      convention, but `palette[1]` is the JS number `0` — falsy — so
      `palette[bit] || (bit ? 0xFFFFFF : 0)` silently substituted white for
      every black (`bit=1`) pixel, flipping the whole 167×393 character
      silhouette to blank white. Traced end-to-end first (capped
      `[wine-avbread]`/`[wine-avbseek]` tracing added to `lib/filesystem.js`)
      to rule out a VFS/file-I/O misread — the on-disk bytes are a real
      ~39%-black silhouette — before finding the bug was purely in the GDI
      decode. Fixed by distinguishing "no palette entry" from "entry is
      legitimately black" via an explicit `!== undefined` check at all three
      sites. `hwnd` 10008 (`AfxWnd40sd`, the `CBodyCam` self-preview pane)
      now shows a full black-and-white standing figure.
    - **G2 — comic-strip panels still render solid black (blocked,
      diagnostic-only)**: added `[wine-sdb-comp]` (dumps `biCompression` +
      raw source bytes for every 4bpp `StretchDIBits`) and extended
      `[wine-sdb]` to also log the LP→DP-mapped device rect and resolved
      draw-target canvas size, both gated on `cb.wine.treeDebug`. Findings
      that RULE OUT two prior theories: (a) `CDIB::Load`'s
      `ConvertToNonRLE()` genuinely runs in the guest — `biCompression`
      reads back `BI_RGB`(0) by draw time, not `BI_RLE4`(2), and the raw
      source bytes look like real varied pixel data; (b) the
      `StretchDIBits` call's own geometry is fully correct — the mapped
      device rect exactly matches the panel size with no offset or
      narrowing, and the SRCCOPY decode/composite path never calls
      `_drawWithClip`, so `IntersectClipRect` isn't gating it either. The
      bug must be in the pixel-decode loop itself or the size-keyed
      `_sdbCanvasCache` reuse in the scaled-`drawImage` path — all three
      backdrop bitmaps (`field.bmp`/`pastoral.bmp`/`room8bs.bmp`) are
      315×315 and share one cache key, so a stale-canvas-content bug there
      would explain content bleeding between draws. Open for round 3.
  - **Round 3 additions** (two merged lanes, gaps G2/G3 — round 3's G1/G4 work
    is scoped to other lanes/repos and not part of this cumulative patch):
    - **G2 — ListView selected-row text was white-on-white**
      (`09c3-controls.wat`, `$listview_wndproc`'s `WM_PAINT`): every other
      native-control painter in this file (button/static/combobox-dropdown-
      listbox) sets `host_gdi_set_bk_mode(hdc, TRANSPARENT)` before drawing
      label text; the ListView painter never did, so it stayed at the DC's
      OPAQUE(2) default with a white `bkColor`. The selected row's
      `SetTextColor(white)` + `TextOut` then painted an opaque white box
      (sized to the glyph run) directly behind the white text, on top of the
      navy selection-highlight fill — invisible white-on-white. Unselected
      rows (black text) happened to look fine because the white opaque box
      matched the already-white list background, which is why this survived
      round 2's ListView work undetected. One-line fix:
      `host_gdi_set_bk_mode(hdc, TRANSPARENT)` at the top of the `WM_PAINT`
      branch, matching the documented convention already used elsewhere in
      this file. Confirmed both `ComicGuest` (selected, white-on-navy) and
      `HostBot` (unselected, black) are now legible in the member list. The
      *other* half of G2 — the member list being populated by the guest's
      own `LVM_INSERTITEM` instead of `host.js`'s seeding — remains blocked
      on G1 (see the still-unresolved CBT/nested-`CreateWindowExA` lead
      above); untouched this round.
    - **G3 — comic-strip panels rendered almost solid black: pen width never
      scaled through the MM_TWIPS map mode** (`lib/host-imports.js`): every
      vector-stroke primitive (`LineTo`, `Arc`, `Rectangle`/`Ellipse`/
      `Polygon` outline, `PolyBezier(To)`, `PolylineTo`) used `dc.penWidth`
      verbatim as canvas `lineWidth` (device/CSS px) — correct under the
      default MM_TEXT (ratio 1) but never mapped through the DC's map-mode
      scale the way every other GDI length already is. Comic Chat's panel-
      content DCs run MM_TWIPS (winExt=1440, vpExt=96 @96dpi); the balloon-
      outline pen has a logical width of 28 twips (~2 device px intended),
      rendered unscaled as a literal 28-CSS-pixel stroke. The balloon's
      27-segment closed `PolyBezierTo` cloud outline at that width blanketed
      almost the entire 153×153 retained-panel bitmap in solid black,
      leaving only the separately-composited masked avatar figure
      (`StretchDIBits` SRCAND/MERGEPAINT, unaffected by pen width) visible
      through the gaps — the "narrow correct strip in solid black" symptom
      round 2 left open. Diagnosed via `[wine-sdb-pal]`/`[wine-sdb-rgbhist]`/
      `[wine-sdb-targetread]` (confirmed the backdrop's own `StretchDIBits`
      draw painted correct grayscale content across the full panel) paired
      with `[wine-blt-copy]`/`[wine-blt-after]` (showed the SAME memDC region
      reading back solid black moments later) and the existing
      `[wine-draw]` `PolyBezierTo` log (showed `penWidth 28` used raw,
      unscaled) — isolating the corruption to the balloon stroke rather than
      the backdrop decode round 2 had suspected. Fix: a new
      `_lpLenToDp(dc, len)` helper (`|vpExt/winExt|`, length-only — no
      origin) applied at all 8 pen-width call sites; a no-op under MM_TEXT
      (ratio 1), so PuTTY/Solitaire/NSIS and other MM_TEXT-only apps are
      unaffected. Both comic panels now show their full illustrated
      backdrops (hillside/sky, striped rock formation) with the figure
      correctly composited on top and zero solid-black regions. Speech
      balloons themselves (the now-correctly-thin cloud outline + text) are
      not clearly visible at normal screenshot scale in this round's runs —
      flagged open for a follow-up balloon-rendering look, out of G3's
      "solid black backdrop" scope.
  - Round 1 + round 2 + round 3's cumulative diff is also captured as
    `patches/zzzzz…zzz-comic-chat-lobby-render.patch` (regenerated each round
    against the `753ffd5` base) — see "Do not hand-edit" below; the earlier
    per-lane `zzzzz…zzz-comic-chat-avatar-mask-white-fill.patch` and each
    prior round's shorter-`z`-run `zzzzz…zz-comic-chat-lobby-render.patch`
    snapshots are all superseded by it and were removed.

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
