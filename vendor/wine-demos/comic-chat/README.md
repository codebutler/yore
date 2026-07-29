# Comic Chat 1.0-pre (MIT) for the Wine demos catalog

Microsoft Comic Chat — the 1996 IRC client that renders conversations as
comic strips. Source: https://github.com/microsoft/comic-chat

## What's here

| File | Notes |
|------|-------|
| `chat.exe` | Classic PE32 Win32 build from `v1.0-pre/client/` (rup 206 "Beta 2"). Prefer this over the unofficial VS2022 modern builds — those pull FlsAlloc / GDI+ / uxtheme that Wine Assembly doesn't implement. |
| `ComicArt/` | Avatars (`.avb`) + backdrops shipped beside the exe (`ComicArt\Avatars`, `ComicArt\Backdrop`). |
| `lhwrap.dll` | Tiny no-op stub for the Lernout & Hauspie TTS hard-imports (`?initproc@@YAXXZ` / `?ttsproc@@YAXPAD@Z`). Source under `src/`. |
| `profile.txt`, `titles.txt` | Original companion text files from the client folder. |
| `LICENSE.txt` | MIT (from the comic-chat repo). |

## Rebuild the TTS stub

```bash
i686-w64-mingw32-gcc -shared -o lhwrap.dll src/lhwrap.c src/lhwrap.def \
  -nostdlib -lkernel32 -e _DllMain@12 -s -Wl,--kill-at
```

## Local PE patches (Wine soft-hold)

`chat.exe` (debug 1.0-pre) `CBWoodringNormal::SplitHeight` / `CLabel::SplitHeight`
can compute a negative `nToCopy = end - m_str` when balloon height/font twips
disagree under Wine Assembly. That underflows into CRT `strncpy` and hangs the
sync FD_READ path. Both sites jump to a small cave that returns NULL when
`nToCopy` is negative or `> 0x1000` instead of calling `strncpy`.
`maxLines <= 0` is likewise aborted (would index `starts[-1]`).

**`AddToMembersList` (`0x421BFE`, file `0x20FFE`) is now PRISTINE** (issue
"A-real-join" — reverted the old single-`ret` patch back to `55 8b ec …`,
`push ebp; mov ebp, esp`, the real prologue; `SHA256SUMS.txt` matches
upstream's `chat.exe` again). The patch existed because, under soft-hold, the
members pane's `CImageList` was often unset/unusable, so JOIN's
`AddToImageList` → `CreateDIBitmap` / `CImageList::Add` path asserted
(`afxcmn.inl` / `wingdix` / `array_p`) and corrupted the heap before any
cooked SAY could paint panels; skipping the member-list UI kept `CIUserJoin`'s
`puiSelf` / avatar / nick map intact — enough for `ProcessSay`.

**Reverting it did NOT unblock the real IRC JOIN — a separate, deeper bug
does, and it fires BEFORE `AddToMembersList` is ever reached.** With
`localStorage["cb.wine.comicFakeJoin"]="0"` (now correctly plumbed through
`BootMessage` — see `js/apps/wine/worker/guest-main.ts`; it never actually
worked before, a dedicated Worker has no `localStorage` and the flag silently
stuck at its default), the guest's own `SwitchToRoom` → `CWinApp::OnFileNew` →
`CChatDoc::DeleteContents` window-churn (the SDI doc-reuse chatprot.cpp/
irc.cpp path — see the recon digest's item (a)/(g)) drives the guest into an
MFC internal-assert loop that fires **tens of thousands of times** per run,
overwhelmingly `barstat.cpp:410` (`CStatusBar::_GetPanePtr`'s bounds
`ASSERT`), interleaved with `PostQuitMessage`/window-recreate churn in the
host-import ring (`host.js`'s `self._apiRing`, dumped per assert site via
`[wine-assert-ring]` — `cb.wine.treeDebug="1"`). The guest never reaches
`ChatJoinChannel()`, so no real `JOIN #lobby` is ever sent — Buzz's fanout
stays `delivered 0` even with the byte-reverted exe. The SAME doc-reuse path
under the *fake*-join flow hits this loop only ~10–50 times (not thousands) —
whatever the injected 353/366 handshake settles evidently short-circuits it,
but the real underlying trigger (something in the guest's own status-bar
bookkeeping going bad across the doc-reuse teardown/rebuild) is still
unidentified; the host-import-name ring narrows WHERE but not WHY, since
`_GetPanePtr` is guest-internal C++ state, not a host stub. `comicFakeJoin`
therefore stays **default ON** (host.js's MemberList seeding is unchanged);
flip the default and drop the fallback only once this loop is actually fixed.
Reproduce with `REAL_JOIN=1 node scripts/e2e/comic-chat-lobby.mjs --debug`.

**Re-verified fresh (independent run, same code, `REAL_JOIN=1 --debug`):**
`[buzz-irc]` shows ComicGuest completing NICK/USER/LIST against the server —
then never sending `JOIN #lobby` at all; the only `JOIN #lobby` line in the
transcript is the e2e harness's own HostBot occupant joining ahead of time.
Both fanout PRIVMSGs still land `delivered 0`. The assert cascade this run
was smaller than "tens of thousands" (47 total `[MessageBox]` hits, the
per-site throttle cutting in after 3 shown for `barstat.cpp:410` and
`wincore.cpp:967` — the two sites that recur past the cutoff; every other
site in the ring — `winocc.cpp:290/189/331/279`, `wincore.cpp:708/507`,
`afxwin2.inl:*`, `afxcmn.inl:*`, `dlgdata.cpp:289`, `winfrm.cpp:1249`,
`bodycam.cpp:89`, `PageView.cpp:1031` — fired only 1–3 times), so the loop's
size is apparently non-deterministic across runs (timing-sensitive), but its
*shape* reproduces exactly: `winocc.cpp:290` → `wincore.cpp:967` (×2) fires
immediately after the real "Go To" click is posted (`ChatRoomList: posted Go
To id 1038`), i.e. right where `SwitchToRoom`/`OnFileNew` would tear down and
rebuild the frame's child windows — consistent with the reentrant-
`CreateWindowExA` hypothesis below, not with `AddToMembersList` (which is
never reached — the guest never gets far enough to JOIN). Full transcript:
see the session's `run-realjoin1.log` (not committed; regenerate with the
repro command above).

**Root-cause lead for the next attempt (not chased further this round):**
`wincore.cpp:967`'s real assert is `ASSERT(hWnd==m_hWnd); // should have been
set in send msg hook`, inside MFC's `CWnd::CreateEx()` — it fires when the
CBT (`WH_CBT`/`HCBT_CREATEWND`) hook installed by
`AfxHookWindowCreate`/`_AfxCbtFilterHook` didn't `Attach()` the new HWND to
its `CWnd` wrapper before `CreateWindowEx` returned. Wine Assembly's own CBT
plumbing (`$cbt_hook_proc`/`$cbt_hook_ret_thunk` in
`src/09a5-handlers-window.wat`, around the `CreateWindowExA` handler) uses a
handful of *single, non-stacked* globals for the in-flight hook
continuation — plausible that a **nested/reentrant `CreateWindowExA` call
issued while an outer window's CBT-hook continuation is still pending**
(exactly the shape of `DeleteContents()` tearing down and immediately
recreating child controls during the SDI doc-reuse room switch) clobbers that
single continuation slot, so the outer create's hook never resolves
correctly and MFC's internal permanent-window-map bookkeeping goes stale —
matching `wincore.cpp:967`'s own assert text almost exactly. This is a
plausible **interpreter-level bug** (not purely an app/PE issue), but nesting
`$cbt_hook_proc`/`$cbt_hook_ret_thunk` into a real stack (mirroring the
existing `$child_cbt_depth`/`$child_cs_slot` per-depth bookkeeping already
used for child-window CREATESTRUCT nesting a few lines below in the same
file) is a real WAT change to a path every MFC app's window creation runs
through — high blast radius, needs its own careful iteration budget rather
than a speculative patch tacked onto this round.

### Round 3 (gap G1): a real `wincore.cpp:967` fix, and a corrected diagnosis

**`wincore.cpp:967`'s "should have been detached by OnNcDestroy" was a real,
confirmed bug — now fixed.** Neither `handle_EndDialog`'s modeless-dialog
teardown branch (`src/09a-handlers.wat`, hit by `ChatRoomList`'s
`CDialog::EndDialog(0)` — confirmed via a one-off debug trace that
`$dlg_pump_hwnd` is `0` at that point, i.e. this dialog is NOT pumped via the
`DialogBoxParamA`/CACA0004 machinery, it's genuine MFC `DoModal()`-via-
`RunModalLoop()`) nor the general `$wnd_destroy_recursive` (`src/09c-help.wat`,
what `handle_DestroyWindow` calls for every guest `::DestroyWindow()`) ever
sent `WM_DESTROY`/`WM_NCDESTROY` to the window being destroyed — only to its
*children*. Real Win32's `::DestroyWindow()` sends both to the target itself
(`WM_DESTROY` while children are still alive, `WM_NCDESTROY` after); MFC's
`AfxWndProc` `WM_NCDESTROY` handling is what detaches the `CWnd` from the
guest's own permanent-HWND map (`afxMapHWND`). Skipping it left that map entry
"attached" forever, so the GUEST's OWN follow-up `CWnd::DestroyWindow()` call
(real MFC `DoModal()`'s post-`RunModalLoop` `VERIFY(DestroyWindow())` —
confirmed in the `[wine-assert-ring]` traces: `SetWindowPos → EnableWindow →
… → DestroyWindow`, all guest x86, right after `EndDialog` returns) tripped
the guest's own `ASSERT(pMap->LookupPermanent(hWndOrig)==NULL)`. Fixed by
dispatching `WM_DESTROY`/`WM_NCDESTROY` to the target's own wndproc via
`$wnd_send_message` in both places, before dropping our own bookkeeping. The
old "its x86 dlg_proc would interpret WM_DESTROY as app shutdown and call
PostQuitMessage" worry that justified skipping it doesn't apply —
`$handle_PostQuitMessage` (`src/09a5-handlers-window.wat`) is already a total
no-op (never sets `quit_flag`). Verified: a fresh `REAL_JOIN=1 --debug` run's
`[wine-assert-tally]` (see below) shows `wincore.cpp:967` down to **12** hits
total (was a self-repeating cascade before); the default (fake-join) e2e path
was re-run and still passes with unchanged layout — this touches
`$wnd_destroy_recursive`, shared by every app's `DestroyWindow()` path, so the
default run doubles as a smoke test for PuTTY/Solitaire/NSIS-shaped teardown
(no dedicated e2e for those was in this round's budget — re-verify on a
deploy if anything downstream regresses).

**But this was NOT the real blocker — the `barstat.cpp:410` diagnosis in the
prior round's writeup above was a mistiming, and it's the true dominant
blocker.** A new diagnostic, `[wine-assert-tally]` (`host.js`'s
`h.message_box`, gated behind `cb.wine.treeDebug`, logs a running total +
per-site JSON tally every 500 assertish hits — the existing per-site "first 3
then suppress" throttle hid the real VOLUME, so a site firing 20 times and one
firing 20000 times looked identical in the log) shows `barstat.cpp:410` firing
**23955 of ~24000 total assertish hits** in a fresh `REAL_JOIN=1` run — i.e.
it's not "tens of thousands spread across the run", it's "the run is almost
entirely this one loop." Critically, its first hit lands at console-log line
~383, **during initial `CMainFrame`/`CFrameWnd` window construction right
after DLL init and before the Connect dialog is even shown** (`[wine-clientsize]
10006 100x100` — the member-list frame's initial size — is the last line
before the first `[MessageBox]`), NOT during `SwitchToRoom`/`DeleteContents`
as the prior round's `REAL_JOIN=1` narrative above concluded from a single
run's ring shape. The loop, once started, is self-sustaining for the rest of
the session (`PeekMessageA → … → assert → PostQuitMessage(no-op) →
PeekMessageA` repeating in the ring) and the `SwitchToRoom` cascade documented
above is the SAME ongoing loop still running when `ChatRoomList`'s Go To is
pressed, not a new trigger. The loop's onset coincides with `wincore.cpp:507`
(`_AfxCbtFilterHook`'s own reentrancy assert) and `wincore.cpp:708`
firing in the SAME early window — i.e. right where the "Root-cause lead"
below (nested/reentrant `CreateWindowExA` clobbering a single-slot CBT
continuation) already pointed, just for the MEMBER-LIST/toolbar/status-bar
construction inside `CMainFrame::OnCreateClient()` at boot, not for a
room-switch-time recreate. **Next attempt should chase THIS**: reproduce with
`REAL_JOIN=1 cb.wine.treeDebug=1 node scripts/e2e/comic-chat-lobby.mjs --debug`,
watch for the first `[wine-assert-tally]` line and the `wincore.cpp:507/708`
hits in the first ~90 console lines (well before `[wine] ChatRoomList: tick`),
and treat the nested-CBT-hook-stacking fix below as the concrete next step —
it wasn't attempted this round either (same "high blast radius" reasoning:
every MFC app's window creation runs through this code).

**Reproduce / measure:** `REAL_JOIN=1 node scripts/e2e/comic-chat-lobby.mjs
--shots <dir> --debug`; grep the shots dir's `comic-chat-console.log` (NOT the
truncated stdout echo) for `[wine-assert-tally]` — the harness's `keepWhole`
console-capture allowlist now includes it (`scripts/e2e/comic-chat-lobby.mjs`)
so the full per-site JSON survives, unlike the 400-char default truncation
that hid `barstat.cpp:410`'s real count in this round's early attempts.

### SplitHeight cave-return fixup (off-by-N re-entry bug)

The four `SplitHeight` guard caves added across `f03f68e`..`9bb0164` (two
call sites — `CBWoodringNormal`/balloon-title layout at VA `0x43c748`/
`0x43c7c7`, and the second `CLabel::SplitHeight`-family site at
`0x43c9cb`/`0x43ca37` — each with a `maxLines<=0` check and an
`nToCopy` range check) redirect execution into small "cave" stubs in the
zero-padded slack after `0x535280`. Each cave's *entry* correctly re-does
the store the 5-byte `jmp` clobbered, but three of the four **exit**
jumps landed 2–5 bytes short of the true next-instruction boundary —
inside the *tail* of an original instruction the `jmp` had only
partially overwritten (the store instruction plus the first bytes of
whatever followed it). Landing there decodes as garbage (`verr ax` at
`0x43c74b`, `lodsd`/`push ebp`/`retf` at `0x43c7cc`) that the WAT
interpreter cannot execute forward through, so guest execution parked at
the identical EIP forever — the SplitHeight retry never terminates, no
second/third comic panel is ever laid out, and the page shows only the
title panel no matter how many chat lines arrive (`[wine-splithit]`
debug tally, gated by `cb.wine.treeDebug`, shows the same
`eip maxLines ebp` triple thousands of times with the stack frame never
changing — a hallmark of a stuck re-entry point, not real recursion).

Fix: three tiny fixup stubs at `0x535320`/`0x535330`/`0x535340`
re-execute the exact original instruction each buggy exit jump had
partially clobbered (`mov eax,[ebp-0x20]` for the site-1 `maxLines`
cave; `mov eax,[0x55add8]` for both `nToCopy` caves) before jumping on
to the real resume point — `0x43c74e`, `0x43c7cf`, `0x43ca3f`
respectively. The fourth cave (site-2 `maxLines`, exit `0x53530b →
0x43c9d1`) already replicated its clobbered 6-byte store in full and
needed no change. Re-derived by diffing pristine (pre-`SplitHeight`-cave)
`chat.exe` from repo history (`f03f68e^`) against the current binary to
recover the true original instruction boundaries at each site — see
`git show f03f68e^:vendor/wine-demos/comic-chat/chat.exe`.
