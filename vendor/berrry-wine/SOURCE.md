# berrry-wine — x86 PE interpreter in WebAssembly

Runs unmodified Windows 98 executables (Win32 PE and Win16 NE) in the browser: an x86
interpreter and Win32 API layer hand-written in WebAssembly Text, with a JS
host that composites GDI into canvases and services filesystem, registry,
audio, threading and network imports.

- **Source of record: the `codebutler/berrry-wine` fork** (MIT),
  https://github.com/codebutler/berrry-wine. `fetch.sh` builds and vendors an
  exact fork commit. pc never contacts the original upstream repository or
  its author (the Wine catalog's read-only downloads from berrry.wine are the
  one exception, `.claude/rules/wine.md`); generic emulator fixes go to the
  fork's `main`.
- **Vendored snapshot:** fork commit `34ebef4ddf76626178023b0237e226b48309c7a8` (2026-12-24).
- **Also vendored (same pin):** `lib/vendor/webaudio-tinysynth.js`
  (Apache-2.0, from g200kg/webaudio-tinysynth by way of the fork), the
  General MIDI synthesizer the engine plays MIDI output through. Without it
  the engine falls back to plain oscillators. `fetch.sh` copies it with
  `VENDOR_LIB_FILES`.
- **Since the previous pin (`63c12ed2`, 2026-12-24):**
  - A mapped view that is still open when the process ends goes into its file
    (ExitProcess, TerminateProcess, or the host's `stop()`), as Windows does it.
    `closeAllDiskHandles` writes it before it closes the handles.
  - Every write-back, an unmap and a flush too, puts back only the bytes that the
    program changed in the view. What it did not change may be older than the file.
  - Of the vendored files only `lib/filesystem.js` changed; the engine's wasm is
    the same.
- **Before that (`2256888b` → `63c12ed2`, 2026-12-24):**
  - `MoveFile` no longer replaces a file that has the new name. It fails with
    `ERROR_ALREADY_EXISTS` (183), as `MoveFileEx` does without
    `MOVEFILE_REPLACE_EXISTING`; with the flag a file is replaced and a
    directory never is. The filesystem's new `moveFileResult(src, dst,
    replace)` answers the error code. DOS's rename (INT 21h/56h) refuses a
    taken name too.
  - `RemoveDirectory` leaves a directory that is not empty
    (`ERROR_DIR_NOT_EMPTY`, 145). Uninstallers count on that. Program Manager's
    `DeleteGroup` deletes a group with its items, through the shell's delete.
  - Still not there: moving a directory with `MoveFile`, and the question
    `SHFileOperation` asks before it replaces a file.
- **Before that (`d4ffea79` → `2256888b`, 2026-12-13):**
  - `GetSystemMetrics` now answers the Win98/NT5 virtual screen metrics
    (`SM_CXVIRTUALSCREEN`, `SM_CYVIRTUALSCREEN`, `SM_CMONITORS`,
    `SM_SAMEDISPLAYFORMAT`) for a single display at `(0, 0)` so OpenGL
    screensavers such as 3D Maze size their window instead of creating a
    0×0 frame.
  - `ChoosePixelFormat` accepts `nVersion == 0` alongside `nVersion == 1`
    when `nSize == 40`, matching Win32 `gdi32` (Microsoft's OpenGL screen
    savers zero `PIXELFORMATDESCRIPTOR` and fill only `nSize`).
  - `DestroyWindow` hides the window before teardown and delivers the root
    window's final `WM_NCDESTROY` on the main guest stack via continuation
    `0xCACA0044` when invoked at top level (`sync_msg_depth == 0`, 32-bit
    mode), so `PostNcDestroy` handlers that open a modal dialog (Hover!'s
    splash screen opening Quick Help) do not hit the 64-round recursive-send
    cap.
- **Before that (`e7ef0743` → `d4ffea79`, 2026-12-06):**
  - A keystroke a dialog consumed has no character. The host queues each
    typed character as its own WM_CHAR behind the key, and it used to be
    delivered after the dialog closed: the Enter that closed Notepad's Save
    As typed a line break into Notepad. IsDialogMessage and the native modal
    pump now mark the keystroke, and the hardware input poll drops its
    character.
- **Before that (`92193eea` → `e7ef0743`, 2026-12-06):**
  - A system modal dialog translates for its controls. The host delivers
    each typed character as its own WM_CHAR, and a thread that never calls
    TranslateMessage drops it (Win98's rule). GetOpenFileName's dialog and
    MessageBox are WAT-native and run USER's own loop, which translates
    whatever the program does, so their controls now keep WM_CHAR. Winamp
    never translates, and its Open dialog's File name field took no typing.
  - The callback-ownership census gained the review the SysEx change was
    missing, so the fork's `tools/build.sh` passes again.
- **Before that (`e75da4ee` → `92193eea`, 2026-12-05):**
  - MIDI SysEx is received instead of refused. `midiOutLongMsg` and
    `MEVT_LONGMSG` stream events used to throw and end the process, so
    Winamp's MIDI plug-in died on any song that opens with a GM System On or
    GS reset (8 of Amp's 14). The device now acts on the GM, GM2, GS and XG
    resets and discards other exclusive messages; the stream parser steps
    over long events' bytes and keeps their time. Only `lib/host-audio.js`
    changed; the engine wasm is byte-identical.
- **Before that (`c28fcdc3` → `e75da4ee`, 2026-11-25):**
  - The fork merged 1,599 more upstream commits. Upstream now keeps each
    window's update region inline, so the window table holds 768 windows,
    down from the fork's 4096 (the memory map cannot place more); mIRC's
    Options dialog, the case that needed more than 256, uses about 400.
  - The CLSID_WebBrowser control (added upstream for Game Maker) gained an
    IOleObject advise holder, in-place activation through the container's
    IOleInPlaceSite (a real, blank child window), IOleInPlaceObject,
    IViewObject2, and Navigate/Navigate2 that record the URL. It renders no
    HTML. AOL Instant Messenger's buddy-list ticker hosts one; without these
    it crashed right after sign-on.
  - EnumSystemLocalesA and EnumSystemCodePagesA no longer build their string
    at WASM `0x2DA`, which overran the dispatcher's `"<ord>"` placeholder and
    made COM-method crash reports name the method "09".
  - The modal pump (MessageBox, common dialogs, the emulated property
    sheet) now delivers WM_PAINT to windows with guest procedures instead of
    dropping it. AIM's buddy-list controls stayed blank behind and after its
    New User Wizard.
  - Scalable text keeps strokes narrower than a pixel: the hinted glyph box
    no longer rounds to empty, so Arial, Small Fonts and Verdana keep their
    i and l below 10 pixels.
  - Win32 `WH_CALLWNDPROC` hooks are delivered on USER's send paths
    (SendMessage, CreateWindowEx, SetWindowPos, ShowWindow, dialog and
    control sends; the gaps are listed in the fork's `docs/messages.md`).
    AIM's `oscarui.dll` attaches its controls from such a hook; its tab strip
    was blank without it.
  - DestroyWindow notifies a tree as Windows does: WM_DESTROY to the window
    and then down through its children while they all exist, then each
    window removed children first after its WM_NCDESTROY. Children used to
    be destroyed outright before their parent heard WM_DESTROY, so closing
    AIM's buddy list called a virtual on a control object the control's own
    WM_NCDESTROY had already freed.
  - A Win32 dialog template's application-class controls hear WM_NCCREATE before
    WM_CREATE, as from CreateWindowEx; the template path sent WM_CREATE
    alone. AIM's `_Oscar_Static` attaches its object in WM_NCCREATE, so the
    New User Wizard's picture was sized to nothing.
  - An SS_ICON static loads its icon from the module its dialog came from
    and takes the icon's size, as USER sizes it; a DLL dialog's icon was
    looked up in the EXE and never drawn (AIM's notice icon, its
    "ScreenName" label art).
  - Siblings paint in USER's order: top of the z-order down, with
    WS_EX_TRANSPARENT windows after the siblings below them. The engine
    painted bottom-up, which hid AIM's notice checkbox under a taller static
    above it; Turok 2's dialogs keep working because their controls are
    WS_EX_TRANSPARENT.
  - MoveWindow and SetWindowPos treat a negative size as zero. A -2 width
    made a 65534-pixel window that covered AIM's reopened buddy list.
  - Releasing the mouse capture queues a mouse move for the window under
    the cursor, as USER does; a push button's click is therefore followed by
    one more message. PuTTY's configuration dialog ends its own message loop
    on that message, so Cancel did nothing.
  - SRCINVERT from an indexed bitmap xors palette indexes only in Win16
    programs (JezzBall's DDB sprites); a Win32 program's XOR is in RGB. AIM's
    masked artwork (XOR, mask, XOR) came out in the wrong colours.
  - The runtime file list is unchanged. The renderer's `_repaintOnce` now
    records the windows a composite showed (`selection.displayWindows`);
    pc's replacement in `apps/berrrywine/worker/guest-main.ts` records none, since
    it paints per-window views.
- **Upstream base:** the fork's `main` merges upstream at `941a3678`
  (2026-12-04), 1,599 upstream commits past the previous base `796e017d`.
  Upstream's repository is `vgrichina/berrry-wine` (formerly wine-assembly).
  Fetch only; never contact it.

## What is vendored, and why it is prebuilt

Upstream now writes its WAT for the WATX compiler (`src/main.watx` include
manifests, region-symbolic operands). pc's old in-browser WAT→wasm path cannot
compile that, so the engine ships **prebuilt**: `fetch.sh` runs the fork's own
`tools/build-compile-wat.js` (Node only, no npm packages) and copies the two
artifacts it writes.

| Path | What |
|---|---|
| `build/wine-assembly.wasm` | engine, tail calls |
| `build/wine-assembly.compat.wasm` | engine, no tail calls (host.js picks at runtime) |
| `host.js` | the `WineAssembly` host class |
| `lib/*.js` | the classic scripts the guest worker `importScripts`, in `WORKER_RUNTIME_SCRIPTS` order (`apps/berrrywine/wine-common.ts`), plus `hlp-parser.js` for pc's `.hlp` tests |
| `lib/d3d-render-worker.js`, `lib/gpu-stream-render-worker.js`, `lib/d3dim-render-worker.js`, `lib/host-import-sigs.generated.json` | the GPU stream's shared render Worker, its adapters and the import signatures it is built with |
| `lib/region-map.generated.js` | guest memory layout; must come from the same commit as the wasm (host.js refuses a mismatched layout hash) |
| `src/api_table.json` | ordinal → API resolution, fetched by `init()` |
| `fonts/` | the Win98-metric bitmap fonts `init()` mounts, and the open scalable substitutes it maps TrueType faces onto, with their licenses |
| `icons/system/` | Wine's stock icons (`IDI_*`), which `init()` mounts at `C:\WINDOWS\SYSTEM\OIC_*.ICO`, with their provenance (`UPSTREAM.md`, LGPL-2.1) |

Not vendored, on purpose: the page chrome (browser shell, touch/phone UI,
media import, LAN lobby), guest threads, the recorder, and
`lib/app-profiles.js`, whose per-program byte patches pc never runs.

**Re-vendor:** `bash vendor/berrry-wine/fetch.sh` (after bumping
`FORK_REF`), then update this file.

## How pc drives it

All of it runs in one dedicated worker (`apps/berrrywine/worker/guest-main.ts`,
issue #594); the shell (`wine-worker-shell.ts`) owns the Yore windows.

- **Boot.** The worker sets `WINE_SOURCE_VERSION`, resolves the runtime's
  root-relative asset fetches against the vendored tree, `importScripts` the
  runtime, and compiles the prebuilt engine once per session (the shell caches
  the module). The exe goes in through `loadExe("c:\\<name>", { bytes, args })`.
- **Compositor.** pc replaces `Win98Renderer._repaintOnce` with its own:
  each guest top-level is its own Yore window. The renderer composites through
  a `CanvasSurface` in guest-screen coordinates, so `compose()` points
  `r.surface`/`r.ctx` at each view's transferred canvas, translated to the
  window's crop, and runs the same per-window steps `_repaintOnce` does: chrome,
  canonical back-canvas, DirectX layer, and `_compositeChildSurfaces` (Buttons,
  TreeViews and ListViews own their surfaces; see `.claude/rules/wine.md`).
  Dropdown menus paint through `_menuPaintDropdown` into a floating surface;
  the caret goes into the view that owns it.
- **Icon ListViews.** The fork's `LVS_ICON` painter now draws entries copied
  into an owned image list by `ImageList_Add`, after that list releases its
  source bitmap strip. This covers bitmap-backed member icons without a
  pc-local graphics patch.
- **Fixed GDI mapping.** `SetMapMode` scales the physical modes from their
  logical units to device pixels and gives them an upward logical Y axis.
  `MM_TWIPS` paths now map 1,440 units to one inch; `MM_TEXT` retains pixel
  identity mapping.
- **Network.** The engine owns Winsock end to end and carries connections as
  vln/1 frames on a virtual LAN wire. `worker/uplink.ts` is pc's side of the
  fork's optional uplink: it claims every address outside the room, resolves
  names to synthetic addresses, and relays each TCP stream to the shell, which
  opens it by name through Yore's vnet/Wisp seam. This snapshot shares the
  Win32 last-error value between Winsock and Kernel32, so a nonblocking
  `connect` reports WSAEWOULDBLOCK through either getter. UDP does not leave
  the room.
- **Identity and focus.** `computerName` answers GetComputerName/gethostname
  with Yore's machine name; `foreground_window` answers "none" while another
  Yore app has the focus. Key events carry the browser's Shift/Ctrl/Alt
  flags, and the worker brings the guest's modifier state in line before each
  key, for a modifier whose own key-down was never seen.

## The fork on top of upstream

Everything pc used to carry as patches was re-triaged against upstream when the
fork merged `00a89bcf`: upstream already has the OLE storage, EnumPrinters, the
Borland bring-up, `IsBadReadPtr`/`WSAStartup` negotiation, map modes,
`MapDialogRect`, the status bar, the slice budget and post-paint yield, the
Edit-menu enable, and a prebuilt-wasm loader. Re-landed on the fork, generic
and each verified with the fork's runner:

- `HCBT_CREATEWND` fires for every window, system classes included (MFC
  attaches `m_hWnd` from the CBT hook).
- A live window never reports a NULL previous wndproc; the WAT status bar
  answers `SB_GETPARTS`/`SB_GETBORDERS`/`SB_SETMINHEIGHT`/`SB_ISSIMPLE`/
  `SB_GETTEXT(LENGTH)` (MFC's `CStatusBar` asserts on them).
- `WM_SETREDRAW(TRUE)` reveals a hidden window, as DefWindowProc does (PuTTY's
  configuration dialog appears only this way); a dialog stays a dialog while
  its DLGPROC runs.
- A dialog class's own window-extra bytes live past `DLGWINDOWEXTRA` (PuTTY's
  Open button).
- `ImmSetCompositionWindow`, `ImmSetCompositionFontA`,
  `ImmGetCompositionStringW`.
- 512 HICONs instead of 32 (mIRC).
- `get_clipboard_ptr`/`get_clipboard_len`/`set_clipboard` over the CF_TEXT
  store (pc's clipboard bridge).
- The menu bar switches menus when the pointer slides onto another item.
- The Open/Save dialog lists and enters other drives (pc's Z:\ → /Home).
- Winsock: the optional uplink (`net_uplink_routes`/`net_uplink_resolve`),
  `htonl`, names resolving to 128.0.0.0 and above, and the rest of the
  database surface (`getaddrinfo`/`freeaddrinfo`, `inet_pton`/`inet_ntop`,
  `WSAHton*`/`WSANtoh*`, `gethostbyaddr`, `getservbyport`,
  `getprotobynumber`, blocking hooks, `WSAIsBlocking`, `getsockopt`
  `SO_TYPE`/`SO_ACCEPTCONN`/`SO_ERROR`/`SO_KEEPALIVE`). The machine name comes
  from an optional `computer_name` host import. The wire is drained wherever
  a thread waits for messages (a parked GetMessage, MsgWait, WaitMessage, the
  DialogBox pump), not only in GetMessage/PeekMessage's fetch.
- TreeView expand buttons have a flat shadow-colour frame (they drew as an
  "F").
- Dialog activation: DefDlgProc passes WM_NCPAINT to the frame paint; a dialog
  shown after WM_INITDIALOG (DialogBox, or a visible CreateDialog) is
  activated; the DialogBox pump repaints the owner's frame. PuTTY, mIRC's
  About box and Comic Chat's nickname prompt now draw active captions over
  inactive owners, as on Win98.
- Keyboard: `ToAsciiEx` knows the whole US layout and produces nothing for a
  released key; the host's WM_CHAR reaches only a thread that calls
  TranslateMessage (or a dialog's controls); and browser keys carry a
  message-synchronized key-state snapshot. PuTTY, which translates keys
  itself, used to type every key three times and lose Shift.
- `HlpParser` reads the SYSTEM header and `|TOPIC` geometry from the file
  (the merge had restored the older fixed-offset parser).
- Dialog faces: the dialog pumps send `WM_ERASEBKGND` to the dialog instead of
  filling COLOR_BTNFACE themselves, DefDlgProc erases with the
  `WM_CTLCOLORDLG` brush, statics erase with the `WM_CTLCOLORSTATIC` brush,
  and a DlgProc's `WM_CTLCOLOR*` answer is returned as the brush. mIRC's About
  box paints its white face and grey footer this way (checked against real
  Windows 98 under v86).
- `LoadImage(IMAGE_BITMAP, LR_CREATEDIBSECTION)` makes a DIB section for a
  resource too, so `bmBits` is real (mIRC recolours its logo through it).
- DefDlgProc answers `WM_GETFONT` with the DS_SETFONT font, and GetObject on
  DEFAULT_GUI_FONT reports Win98's `lfHeight` -11 and face "MS Sans Serif"
  (measured under v86; it said Tahoma, 11).
- `GetIconInfo` on a resource icon returns real `hbmColor`/`hbmMask` planes.
- `icon_rasterize_rgba` export, and `Shell_NotifyIcon` copies the icon's pixels
  at NIM_ADD/NIM_MODIFY (renderer `icon.pixels`), because apps DestroyIcon the
  handle straight after. pc shows these in Yore's tray.
- MDI activation leaves focus alone when it is already inside the child.
  Taking it back from mIRC's input box made its EN_KILLFOCUS handler
  re-activate the child, and mIRC died of stack overflow after its About box.
- DialogBoxParam follows CreateWindow's parent/owner rules: a WS_CHILD
  template is a child of hWndParent. mIRC builds its Options pages that way,
  and without it the Options dialog showed only its tree and buttons.
- TrackPopupMenu honours the TPM_*ALIGN anchors and flips/clamps the popup on
  screen, so a tray icon's menu opens above the taskbar instead of below the
  screen.
- Icons remember the size `LoadImage` asked for: drawing picks the group entry
  nearest it and scales to fit (mIRC's About logo is 48x48, as on Win98).
- Scrollbars sit inside a control's client edge (listbox, edit, TreeView,
  ListView), tracks are Win98's halftone, and the SCROLLBAR control is
  borderless, honours WS_DISABLED and sizes its thumb by nPage.
- `CB_GETDROPPEDCONTROLRECT` answers in screen coordinates (mIRC's Sounds page
  was laid out from it and drew offset).
- USER's double-click rule lives in the renderer's input path (time, box, same
  window, CS_DBLCLKS), because a browser pointerdown has no click count; built-in
  control classes report CS_DBLCLKS from GetClassLong. mIRC's Options tree
  expands on LBN_DBLCLK.
- The blinking caret of a control inside a nested child (mIRC's input box in an
  MDI child) is placed at the control's real client origin; it used to miss the
  intermediate frames' non-client offsets and draw too high.
- A GetMessage resumed from its message wait keeps the WH_KEYBOARD hook it
  enters: `resume_message_wait` now owns EIP, and the hosts no longer overwrite
  it with the return address. mIRC quit on the first key typed while idle.
- A framed child window (an MDI document) owns its own non-client area. A
  press there reaches the child: its caption buttons use the same press
  tracking as a top-level frame, and a caption or sizing-border press starts
  USER's move/size loop, which the child's own thread applies through
  SetWindowPos from GetMessage. A child that moves or resizes repaints the part
  of its parent it uncovered and itself where it now is.
- MDI children minimize to a title bar along the bottom of the client and
  restore to the rectangle they had; maximize no longer loses it.
  Get/SetWindowPlacement understand MDI children, including
  WPF_SETMINPOSITION: mIRC minimizes to (-100,-100) and lists the window in
  its switchbar, which can now restore it.
- A child's frame is clipped to its parent's client area and to the siblings
  above it, like its window DC.
- A modal DialogBox pump delivers WM_PAINT to a subclassed control's subclass,
  as GetMessage does. mIRC's Status pane is a subclassed STATIC; painting the
  STATIC natively filled it with the button face while the About box was up.
- The window table holds 4096 windows. `$MAX_WINDOWS` is the only statement
  of that: every per-window table derives its size from it (the fork's WATX
  compiler now lets a region's `(stride (count))` or new `(bitmap (count))`
  law be its extent, and checks it). It was 256, written into 33 tables
  separately, and mIRC's Options dialog outgrew it. Scans stop at a slot
  high-water mark, so they cost what a program's own windows cost, not the
  capacity. A full table fails CreateWindowEx with NULL and
  ERROR_NO_MORE_USER_HANDLES instead of issuing an HWND with no record.
  A window's restore rectangle is per window (it was an eight-entry list in
  the MDI client), and freeing a window's menu no longer frees the wrong
  pointer.
- A DC's clip to its ancestors adds each framed ancestor's client offset. A
  control inside a captioned child was clipped one caption too low, which a
  child at a negative position (a maximized MDI child) showed as rows that
  never repainted.
- A maximized MDI child is Win98's: its caption and frame lie outside the MDI
  client, the frame reads "Frame - [Child]", and the frame's menu bar carries
  the child's icon (its system menu) at the left and its Minimize, Restore and
  Close buttons at the right, as real items of the frame's HMENU. Choosing one
  reaches the child through DefFrameProc. The maximized state follows
  activation to another child; minimizing or restoring gives the frame back.
- A menu bar is editable: InsertMenu, AppendMenu, InsertMenuItem, RemoveMenu,
  DeleteMenu and ModifyMenu on the handle GetMenu returns used to change
  nothing. Held dropdown handles keep their meaning across an insert, and
  MF_HELP right-justifies bar items.
- GetSystemMenu gives each window its own menu with Win98's items for its
  style, greyed for its current state each time it opens (it was one fixed,
  empty handle). mIRC adds its own commands to Status's.
- The handle menu APIs (GetSubMenu, GetMenuItemCount, GetMenuItemID,
  GetMenuState, GetMenuString) read the window's own menu while a popup is
  open on it. They read the popup instead, which crashed mIRC when it walked
  its bar from WM_INITMENUPOPUP with the system menu open. GetMenuState now
  answers for CreatePopupMenu menus.
- DefWindowProc keeps WM_SETICON's icons and answers WM_GETICON.
- Captions show the window's small icon (WM_SETICON small, then big, then its
  class's hIcon; none for a tool window or one without WS_SYSMENU), placed as
  on a Windows 98 capture of PuTTY. The icon is HTSYSMENU: a press opens the
  system menu under it (SC_MOUSEMENU), and its picks are WM_SYSCOMMAND.
- The built-in dialog procedure shares DefWindowProc's defaults for
  WM_NCLBUTTONDOWN, WM_SYSCOMMAND and WM_SETICON/WM_GETICON, and WM_CLOSE
  presses Cancel, so PuTTY's system menu Close closes it.
- The renderer closed a dialog on the release of ANY caption button; it now
  closes only on the close button's (the icon click closed PuTTY's dialog).
- `window_shell_icon(hwnd)` gives a host the icon Win98's taskbar would show;
  pc's worker rasterizes it (`icon_rasterize_rgba`) for the window's taskbar
  button (`view-icon` → `Window.setIconPixels`).
- Double-clicking a caption icon closes the window: a press on the icon
  while its system menu is open ends the menu, and within the double-click
  time it is `WM_NCLBUTTONDBLCLK(HTSYSMENU)`, which DefWindowProc (and the
  built-in dialog procedure) turn into `SC_CLOSE` unless the class has
  `CS_NOCLOSE`. Alt+Space opens the focused top-level window's system menu
  (`WM_SYSCOMMAND(SC_KEYMENU, ' ')`, via `system_menu_key`).
- GDI simulates bold for raster fonts, as Windows does: a font asking for
  weight 600 or more on a strike that is not bold draws each glyph again one
  pixel to the right, each advance grows by one, and TEXTMETRIC reports the
  weight asked for with `tmOverhang` 1. Captions are MS Sans Serif bold, so
  they are bold now; against a Windows 98 capture of PuTTY's caption the
  only difference is one pixel of "g" (Win98's hand-tuned bold strike).
- `lfUnderline` draws a line under every glyph on the cell's row ascent + 1,
  where a Windows 98 capture of mIRC's About link puts it; `lfUnderline` and
  `lfStrikeOut` reach GetObject's LOGFONT and TEXTMETRIC.
- A caption double-click maximizes (or restores) a window that has a
  Maximize box: USER's double-click rule for caption presses
  (`nc_caption_press`), then `WM_NCLBUTTONDBLCLK(HTCAPTION)`.
- Two message probes wrote a whole 28-byte `MSG` into 16-byte paint scratch
  RECTs. `MsgWaitForMultipleObjects` peeked the posted queue that way, and
  the modal dialog pump read due timers that way, so the ring's last slot
  spilled into `WND_CLASS_SLOT_TABLE`: mIRC's frame (window 0) came back from
  its About box with another class, and so another class's icon. The timer
  probe beside it handed a WASM address to a function that writes through
  guest addresses, so its `MSG` landed somewhere else entirely. The probes
  pass no buffer now, and the pump has a 28-byte `MSG` of its own.
- Stock icons have pixels: `LoadIcon(NULL, IDI_*)` / `LoadImage(NULL,
  OIC_*)` draw Wine's own icons (`icons/system/`), decoded at 16 or 32px and
  8 bits per pixel or fewer. A window without an icon wears
  `IDI_APPLICATION` in its caption and on its taskbar button, unless it is a
  modal dialog frame; the system's own dialogs (MessageBox, the common
  dialogs) now carry the DS_MODALFRAME their Windows templates have.
- MessageBox draws its `MB_ICON*` icon in an SS_ICON static (id 20), with
  the message moved right of it.
- A USER trace: `set_user_trace(mask)` narrates non-client presses and
  system commands (1) and menus (2) through the `user_trace` host import. In
  pc, `localStorage["yore.berrrywine.userTrace"]="1"` turns it on together with the
  renderer's input-routing trace (`[wine-input]`), in the guest worker's
  console.
- TreeView items sit where comctl32 puts them (16px rows, 19px columns, the
  9x9 button centred on its line) and `TVS_HASLINES` draws comctl32's grey
  dotted lines, measured on a Windows 98 capture of PuTTY's category tree.

- The RichEdit 2.0 class answers `EM_GETTEXTEX` and `EM_GETTEXTLENGTHEX`
  (CR or CRLF paragraph breaks, the selection, UTF-16). mIRC's input box is a
  RichEdit20A read with them on Enter; a zero length made it beep and drop
  the line, so nothing typed into mIRC could be sent.

- Child windows have one USER z-order. A new child is linked at the bottom of
  its siblings (a maximized one, or a top-level window, at the top), as Wine's
  CreateWindowEx does. SetWindowPos and BringWindowToTop move a child in both
  the engine's ranks and the renderer's order, repaint what the move exposed,
  refresh retained DCs' visible regions, and send WM_CHILDACTIVATE unless
  SWP_NOACTIVATE. GetWindow (GW_CHILD/HWNDFIRST/LAST/NEXT/PREV) and
  GetTopWindow walk that order instead of slot order.
- MDI follows Wine's MDI_ChildActivate: the active child is the top sibling,
  the old child hears WM_NCACTIVATE(FALSE) then WM_MDIACTIVATE, the new one
  WM_NCACTIVATE(TRUE) then WM_MDIACTIVATE, and only the active child of an
  active frame draws an active caption. A new MDI child is activated by
  CreateWindowEx only if it was created visible; DefMDIChildProc activates
  on WM_CHILDACTIVATE/WM_SETFOCUS, not WM_CREATE. mIRC creates its windows
  hidden and marks one active on its WM_SETFOCUS; activating it during
  creation made its later SetFocus a no-op, so mIRC kept treating the
  previous window as active and its switchbar hid the wrong one.
- A child that moves, resizes, hides or is destroyed repaints the siblings it
  uncovers, frame included (RDW_FRAME | RDW_ALLCHILDREN). Restoring a
  maximized MDI child used to leave the children behind it with no caption.

## The second upstream merge (`3ca2e641`)

Where upstream and the fork had built the same thing, the merge kept one:

- **Static owner-draw:** upstream's (`SS_OWNERDRAW` sends `WM_DRAWITEM` with
  the right `CtlType`/`itemAction`), replacing the fork's. PuTTY's "Basic
  options" header draws through it.
- **Caption buttons:** upstream's `sysbtn_draw`.
- **TPM_RETURNCMD and dynamic menu queries:** upstream's. TrackPopupMenu now
  parks the caller until the popup closes and returns the pick.
- **Maximized MDI child:** the fork's Win98 model (the frame's menu bar
  carries the child's icon and buttons as HBMMENU items). Upstream had painted
  the buttons onto the bar outside the HMENU; that code was dropped.
- **Window table:** the fork's 4096 windows; upstream's new per-window tables
  were declared on `$MAX_WINDOWS` like the rest.
- **API table:** upstream's, with the fork's 20 additions appended after it.
  Upstream now generates `test_call_*` exports from `test_call: true`.

Two fixes came out of checking the result:

- CheckMenuItem on LoadMenu's tagged handle (`resId | 0x00BE0000`) reaches a
  bar that window creation loaded from the same resource. It was decoded as a
  dropdown at position 0xBE - 1, so mIRC's View menu lost every checkmark.
- DefDlgProc's WM_ERASEBKGND answers whether a brush erased the dialog, not
  whether the fill reached a surface. A 0 made the sender erase it again.

## Known gaps

- `WM_MDINEXT` (Ctrl+F6) still cycles MDI children in creation order. USER
  cycles in z-order and sends the current child to the bottom.
- A child moved below a sibling with `SetWindowPos(hwnd, hwndAfter, …)`
  repaints only what it uncovered in its parent, not itself where it lands.
- Uncovering a child now repaints every overlapping sibling in full, frame
  included. That is USER's rule, but a program that swaps overlapping children
  every frame (Half-Life's menu logos) repaints more than it did; watch for
  flicker.
- Notepad's edit control loses its initial focus during startup (upstream as
  well), so its caret appears only after the first click.
- Resize in native decoration mode shows the Win98 outline until mouse-up,
  as upstream intends.
- UDP does not leave the virtual LAN room.
- `lfStrikeOut` is carried but not drawn (no capture places the line yet).
- A MessageBox opened from a modeless dialog (Notepad's "Cannot find" over
  Find) draws its caption inactive, though it has the focus.
- MessageBox plays no sound for its icon (`MessageBeep`), and
  `MB_USERICON` (MessageBoxIndirect's own icon) is not drawn.
- Every HWND lookup still scans the window table, up to the high-water mark;
  Windows encodes the slot in the handle. Doing the same means handing out
  HWNDs from the table rather than from per-thread ranges, which the JS host
  also relies on, so it is a change of its own.
- Each guest thread's HWND range (0x8000 for the main thread, 0x800 for a
  worker) is a lifetime budget of window creations: handles are never
  reused, and a range that runs out runs into the next one.
