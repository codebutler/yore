# Yore as a Linux desktop

Yore is a desktop environment on Linux: a Wayland compositor and the login
session around it, with every app a program of its own. It is another
platform (`.claude/rules/platform-layering.md` § Platforms), not another
Yore: the shell, the toolkit and the apps are the ones of the browser desktop.
Not to be confused with the Linux app, which runs a guest Linux in a window.

## What runs

| Process | What it is | Code |
|---|---|---|
| `yore-session` | What a login manager starts (`wayland-sessions/yore.desktop`): the environment, and the desktop, started again when it fails or asks | `scripts/native/linux/session/` |
| `yore-compositor` | The desktop: taskbar, Start menu, icons, windows' frames, notifications, portal, lock screen. It loads no app | `scripts/native/linux/desktop.ts`, `shell/platforms/linux-desktop/` |
| `yore-<app>` | One app, one process, in its own systemd scope | `scripts/native/linux/launcher.ts`, `shell/platforms/linux-app/` |
| `yore-netd` | YoreNet for all of them, and the neighbors' folders (FUSE) | `shell/platforms/linux-netd/` |
| `yore-wallpaper`, `yore-file-picker` | A wallpaper or saver; the file picker other programs get | `shell/platforms/linux-programs/` |
| `yore-wap` | An app the user made in Wrench | `scripts/native/linux/wap-package.ts` |

All of them run one shared Bun with one copy of the native libraries in
`/usr/lib/yore`. `libyore-skia.so` holds the renderer, the input and the
Wayland server (Smithay, in `yore-native/src/linux/`); `libyore-cast.so`
(PipeWire) and `libyore-media.so` (FFmpeg) are opened when first needed.

**Compiled ahead of time.** The desktop, `yore-netd` and the apps are one program
in machine code, `/usr/lib/yore/yore.aot` (`build-program.ts`), which the shared
Bun runs once for each (`--aot-program-file`); `yore-launch` says which one it is
(`YORE_PROGRAM`). It is one file because machine code is several times the size
of its JavaScript, and what the apps share is most of it. A program that has a
bundle of its own (`apps/<id>/main.mjs`) runs that instead, with Bun's JIT:

- The emulators and engines, `JUST_IN_TIME` in `just-in-time.ts`, with the reason
  for each. A compiled program has no JIT, so code it makes or reads as it runs is
  interpreted. A few of them make code; the others have not been measured compiled. So is WebAssembly that was not compiled into it: `build-program.ts`
  puts in every module the apps name but the engines'.
- What `dev-loop.sh` has just built.

The Bun is ours (`vendor/bun/build-linux.sh`): upstream's, with a flag that lets a
native library make machine code. Without it Mesa's software renderer, which
compiles shaders in the app's process, crashes every compiled app on a machine
with no GPU. The Bun that compiled the program is the only one that can run it.

## What is real

There is no Yore filesystem here. `/Home` is the user's home folder, the Trash
is the desktop Trash, `~/Site` and `~/Sync` are folders. What is trashed on
another volume stays on it, in its `.Trash-<uid>`; the Trash lists, restores and
empties those too. A move never replaces another file unasked, and one to
another volume is a whole copy first. Settings that every program reads are in
`~/.config/yore`, what programs keep for themselves in `~/.local/share/yore`:
folders and databases that only the user can open (`private-folder.ts`,
`bun-sqlite-host.ts`). The Terminal is the user's own shell on a PTY. Network, power,
drives and brightness go to the system's own services over D-Bus, spoken by our
own TypeScript (`sdk/platform/native/linux/dbus/`). Sound goes to PipeWire, a
page to print to CUPS (`lp`). An app whose work a Linux machine cannot do yet is
left out of the package with its reason (`NOT_ON_LINUX`,
`scripts/native/linux/build-apps.ts`), never shipped to pretend.
A web link goes to the system's browser: Surf has no page engine here yet, so
its package does not claim `http` and `https` (`NOT_CLAIMED`, same file). A link
in a Yore app, one in the desktop and `xdg-open` all follow `mimeapps.list`; the
guest image names Firefox in `/etc/xdg/mimeapps.list`. What a type opens in
until the user says is in our `yore-mimeapps.list`, written from the manifests
(`defaultApps`, `scripts/native/linux/desktop-files.ts`). An app that merely can
open one (`secondaryOpens`) does not claim it: it is offered last, by Yore only.

**Frames.** A Yore app draws its own frame; the desktop draws the same frame,
from the same code, around any program that lets it (`xdg-decoration`). Which
is decided by what the program says over the protocol and by its buffer, never
by its name. The desktop draws every shadow a program does not draw itself.
A drag of an app's own titlebar becomes the desktop's window drag, so snapping,
wobble and docked groups are the same for both.

**Resizing.** While a window is pulled by an edge, maximized, tiled or put back,
its program is told every size on the way, as an interactive resize
(`clients.ts` `tellSize`), and last the one it keeps. The window itself is only
as large as the picture the program has drawn, so the two change in one frame
and neither shows without the other (`FramePace`, `pace.ts`): the edges that are
not pulled stay where they are, and the pulled one trails the pointer by as long
as the program takes. An animation goes on with the pictures and not with time,
one step for each (`windowPacedStep`), so that it never leaps to catch up. A program that draws no other size for `STALL_MS` no longer holds its
window back: it goes ahead, with the old picture at the corner that stays put,
never stretched, on the window's own colour (`fit`). The renderer asks for all of
this through `WindowFramePacer`, which only a Wayland client's window has. A
window ends at the size its program chose, a terminal's whole characters. A
program that shows its contents apart from its window (Firefox, a desynchronized
subsurface) can still have the two a frame or more apart: the window fits, and
what is in it is cut off or short until its next picture.

An idle app sleeps until its connection has something to read (`wake.rs`). SDL's
cursor thread and Mesa read the same connection, so the thread that watches it is
a Wayland reader too (`wl_display_prepare_read`): one that only polled the socket
missed what another thread had taken off it, and the app slept on for a quarter
of a second.

A Yore app never sizes itself for a maximize or its way back: its frame stays as
large as its window until the desktop gives that another size
(`native-window-host.ts`, `osFrameGestures`). `YORE_RESIZE_DEBUG=1` logs every
size, place and picture of a resize, one line for each.

SDL gives a window its next size only with the frame callback of its next frame,
and asks an idle one for that frame (`SDL_EVENT_WINDOW_EXPOSED`): a Yore app
answers with a whole frame although nothing in it changed (`awaited`,
`skia-window-renderer.ts`).

A program that draws its own shadow is resized by edges that are in that
shadow, past its window. How far it takes the pointer there is its input
region's to say (`reach`, `surfaces.rs`); the desktop's hit test includes it
(`inputMargins`), and everything beyond is what lies behind.

**A program may hold the pointer** (`zwp_pointer_constraints_v1`: in place, as a
3D game turns with the mouse, or inside its window) and is told how far the
mouse went (`zwp_relative_pointer_v1`; `server/pointer.rs`). Only the
window the user last pressed on or switched to can have the pointer, while it
has the keyboard and the pointer is on it; a window that opens or comes forward
on its own waits for a press. A key the desktop keeps (the Start menu's, one that
switches windows), a saver and the lock screen free the pointer until the next
press or switch, whatever the program does. Panels and launchers never have it.
Pointer acceleration is always in what is told, and the place a program would
like the pointer at afterwards is ignored. When Yore is a window of another
desktop, a program can hold the pointer still but not keep it inside.

**Alt+Tab switches windows**, the programs' too: the desktop's window switcher
(`shell/window-switcher.ts`), before any program hears the key. In a window of
another desktop it is that desktop's.

**Programs and the desktop talk over D-Bus.** `computer.yore.Desktop` is the
desktop's own service (raise, lock, savers, window groups). It asks who is
calling by process, never by a name it was given. F2 opens Run from Yore's own
programs too: one with no use for the key passes it on (`Run`). A program that
is not Yore's keeps F2; Alt+F2 opens Run over every one. Scripting between apps
(`Apps.tell`) goes peer to peer between the apps' own services.

**Who is asked before acting as the user.** The Wrench apps Yore ships are
trusted as its native apps are: their projects are built into their programs,
and the build says so for a file of the shipped list only
(`SHIPPED_WRAP_PROJECTS`). Whatever `yore-wap` opens is asked, a copy of a
shipped app too.

**A held key** is repeated by the program that hears it, as Wayland has it, and
by the desktop for its own fields (`display/held.rs`). A desktop that stalls for
longer than the delay between a press and its release has a program type the
letter again; `wl_keyboard` 10, where the desktop repeats, would end that
(Smithay 0.7 has 9).

**The lock screen** takes every key and press before anything else hears them
(`lock.ts`). A drive plugged in while it is up is mounted after it
(`mountWaiting`, `drives.ts`). A desktop that crashes locked starts again locked.

**Programs' passwords** are kept by oo7 (`org.freedesktop.secrets`, the Secret
Service that libsecret speaks), a package Yore's depends
on. It comes with no file by which the bus could start it, so the desktop has
systemd start `oo7-daemon.service` for the user (`startKeyring`, `keyring.ts`).
Whoever owns the name on the bus keeps it, GNOME Keyring and KWallet too. oo7
copies the files of those two when it starts and when it is unlocked (it deletes
none, and leaves a `.migrated` beside each), so where the user has such files
that are not copied yet the desktop does not start it. No program can save a
password then, which one notification says, once; its Copy Them does what
`systemctl --user enable --now oo7-daemon` does.

*The login password unlocks it*, through oo7's PAM module, in two files that are
Yore's own; no other package's is edited. `/etc/pam.d/yore-login`
(`session/yore-login.pam`) is greetd's own login with the module after it, and
greetd uses it (`service`, under `[general]`) while Yore's login screen is
switched on. greetd does not start when the file it is told of is missing, so
that is switched off before the package is removed. `/etc/pam.d/yore` is the
lock screen's. The module takes the password with the check there, and does
nothing with it until the session after it, which the helper opens only once it
has said that the password was right: a keyring that hangs does not hold the
lock (`yore-pam-helper.c`). A finger that unlocks the screen gives no password,
and the keyring stays as it was.

The module's lines are optional, come after all that decides who gets in, and
are passed over where the module is missing. A login on the text console or
through another login manager (SDDM, GDM, LightDM) does not have them. Whoever
wants them there adds these at the end of that service's file in `/etc/pam.d`,
`login` for the console:

    -auth optional pam_oo7.so
    -session optional pam_oo7.so auto_start

*If nobody can log in any more*, the module may be what ends it: optional lines
do not help against one that crashes (a bad update), since it runs in the login's
own process. The text console has no such line: press Ctrl+Alt+F3, log in, and
take the two lines with `pam_oo7.so` out of `/etc/pam.d/yore-login` for the login
screen, or out of `/etc/pam.d/yore` for the lock screen. The package says so too
when it is installed (`yore-desktop.install`).

*What a login leaves locked is asked about once*, when the session starts and
only if the keyring holds something (`keyring-login.ts`): an automatic login
gives no password, and after `passwd` the keyring still has the old one. In
that second case the dialog says that the login password does not open it, and
once the old one has, offers to give the keyring the new one. Where oo7 runs
before the desktop (its unit is enabled), what the login gave cannot be seen any
more: the dialog fits both cases, and the change is offered if the password that
opened the keyring is not the login's. When a change fails, oo7 is started again
(it would go on with a password in memory that is not in its file), both
passwords are tried, and a dialog says which one opens the keyring now. After Not Now, a
program that needs a password asks for itself. With
`-password optional pam_oo7.so` at the end of `/etc/pam.d/passwd` the keyring's
changes with the login's; a password that root sets for a user never reaches it.

*A keyring asks through the desktop*, as `org.gnome.keyring.SystemPrompter`
(`secret-prompter.ts`, the way oo7 and GNOME Keyring ask). The dialog is the
desktop's own (`keyring-dialog.ts`), over every window and with the keyboard;
another program's virtual keyboard does not reach it. One question is up at a
time, those for an administrator's password (`polkit.ts`) included. What is
typed crosses the bus encrypted, and is in no log. The first line says who asks,
which the desktop finds out itself: "the password keyring" is the process that
owns `org.freedesktop.secrets` and runs the file a package installed, looked at
again before it gets the answer. The question at login goes the same way: its
passwords are sent to that process's own name on the bus, which no other can
take. Anyone else is named by the path of its
program, and is said not to be the keyring. Which program wanted the password
the keyring does not say, so neither does the dialog. A caller's own words stand
below that line, without control or direction characters, cut to a length and in
a box that scrolls.

*What this does not protect from* is a program of the same user that means
harm. It can put itself into the keyring's process (`LD_PRELOAD` in an override
of the unit, a debugger), read any password once the keyring is unlocked, or
ask oo7's login helper for the login password in the two minutes that it keeps
it for the daemon (at every login, also where no daemon comes because of old
keyrings). It can take `org.freedesktop.secrets` or
`org.gnome.keyring.SystemPrompter` before the desktop does and be given the
passwords itself, or draw a dialog that looks like the desktop's.

*What is left of a password.* The buffers it was in are wiped, and one kept for
the question behind ours goes after use, or after ten seconds. The text of the
field it was typed in is JavaScript's: it stays in memory until that is collected
and written over. While one is typed or kept, and while the screen is locked, a
crash writes no private memory to the disk (`core-dumps.ts`, `coredump_filter`);
a crash later can still hold such a leftover, in `/var/lib/systemd/coredump`,
which the user and root can read. `Storage=none` in
`/etc/systemd/coredump.conf` keeps none. The password itself is in no log, but
oo7's module writes its length to the system journal at each login and unlocking
("Captured authentication token of length …").

`secret-service.ts` is the client: collections and items, searching, reading,
writing, unlocking, locking and changing the password. oo7 and GNOME Keyring
also take a password directly (`unlockWith`), with no question of their own.

*The Secrets panel* (`linux-programs/settings-secrets/`) shows what is kept,
over `sdk/platform/secrets.ts`, which only a Linux app has
(`linux-app/services/secrets.ts`). A password is read only when it is shown or
copied, after the login password, which is then good for five minutes: that is
for somebody at the user's computer, and stops no program. A wrong one is no
failed login (`yore-pam-helper check`, `/etc/pam.d/yore-check`): three of those
lock the account for ten minutes where `pam_faillock` counts them, as on Arch,
and the lock screen with it. Any program may ask as much of `unix_chkpwd`,
uncounted. Where logins are checked by LDAP or a domain, that module has to be
added to `yore-check`. One that is shown goes after a minute, when the panel is
minimized, and 15 seconds after the user went elsewhere or locked the screen.
One that is copied is offered with `x-kde-passwordManagerHint`
(`writeClipboardSecret`), so a clipboard's history leaves it out, Yore's desktop
keeps no copy, and no guest is given it when its window comes to the front
(`clipboardHoldsSecret`, `sdk/lib/emulator/clipboard.ts`). The panel takes it
back after 45 seconds, and at once when it is closed; Yore's desktop clears it
too (`ForgetCopied`, `clipboard.ts`), should the panel not answer. Neither
touches what somebody else copied since. Another desktop may keep a copy of its
own, which nobody can take back: GNOME's Mutter offers it again when the first
is gone, hint or not, and the panel says that it may stay. Unlocking and a new
password are the panel's own questions, since oo7 0.7.1 asks no more after a No
and calls a change that failed a No. Only a locked keyring tells a right
password from a wrong one, so the current password is first held against the
login's, which the default keyring mostly has: a typing error locks nothing. One
that the user says is another goes to the keyring, and if it is wrong the
question comes back until the right one opens it. A keyring that is not known
asks for itself, and its password cannot be changed here. Adding one and editing
its value are not there: a program does that.

**Ending the session** (`session-end.ts`). Programs lose the display with the
desktop, so they go first. Log Off and Restart tell each Yore app to quit, which
keeps its drafts and notes for next time (`windows/internal/session-end.ts`) and
asks about what it could not save, and ask every other program's windows to
close. After three seconds a dialog names what is still open: Cancel stays, and
leaves that alone (what had already closed stays closed). It is a window beside
the others, so a program's own question can be answered. Then what still runs
with no window gets a SIGTERM and three seconds. An end nobody asked for (the
login manager's, or the crash screen's restart) does only that last part. A
restart runs the startup items again. `yore-session` counts a restart after a
fault as a failure (`END_STATUS`, `ending.ts`): the third in a row, each within
a minute of its start, gives the login back.

**Dialogs.** A Yore app asks for a sheet by making a window a modal child of
another of its own (`setParent(…, true)`, `xdg_dialog_v1.set_modal`). The
desktop takes such a window for a sheet when its app id is Yore's
(`computer.yore.*`) and its parent is the same process's. It hangs from under
that window's titlebar and follows it, by the same policy as every other Yore
sheet (`transient-window-presentation.ts`); the app dims its own window. Every
other dialog is the window its program made: centred over its parent, above it,
and with the keyboard while it is modal. GTK 3 says modal only through
`gtk_shell1`, so that much of it is served.

**Windows that belong to another.** A window with a parent (`xdg_toplevel`'s
`set_parent`), whatever program it is of, goes with that one
(`owned-windows.ts`): out of sight while it is minimized, rolled up or on
another desktop, and back in its own place with it; moved to another desktop,
and brought to the front, with the whole family. Only the owner has a taskbar
button, held down while any of its family is active; one that was minimized by
itself has a button too, so that it can be found. A new one whose owner is out
of sight waits with it, and the owner's button asks for attention. Who owns it
is worked out in `clients.ts`: the nearest parent that has a window, or nobody
where windows are each other's parents. When the owner goes, its windows go to
the owner's own. If the user closed it, those left over a second later are asked
to close too: they belong to nothing, and their program has no other window. The
owner is really gone by then, since its program may ask about unsaved work
first. A window of an X11 program is never asked this way: one that cannot be
asked is closed by ending its program. A program that draws its own close button
closes its own palettes; the desktop does not see that press.

**Popups and panels.** A Yore app's menus, popovers and tooltips are popup
windows of the window they were opened from. So is what an `Overlay` with a
backdrop holds (Quick Look): there is no desktop in an app's window to cover,
so its panel is a window of its own over the middle of the one it was opened
from, as large as it needs, with its shadow drawn in it and nothing dimmed. Its
keys are that window's. A press in that window, or another window coming to the
front, dismisses it as a press on the backdrop does.

A menu's window takes the keyboard while it is open. One that belongs to the
field being typed in (completions, suggestions, a hint: `keyboard: "opener"`)
takes only the pointer, and the field keeps the keys.

The first login adds what a new Yore home has: the music, games, documents and
sticky note, the desktop's icons, Quick Launch's pins and the startup items
(`shell/system-defaults.ts`, `kept`). Each is added once, beside what is there:
nothing is replaced, and what is deleted stays deleted.

A Yore alias here is a symbolic link, to a folder, a file or a program's
`.desktop` file, and a web shortcut is a `.desktop` file of type Link. A
`.desktop` file from anywhere starts only an installed program, and opens only a
web address; an app's own scheme (`tips:startup`) counts only in Yore's own data
folder.

A link to a folder is listed as a folder, with `linkTarget` saying where it
leads. Code that walks a tree must stop at one (it may lead back up: the seeded
`Desktop/Home` does), and code that gives files to others must pass it by
(`throughLink`, `sdk/system/files/links.ts`).

Filer, the file picker and the desktop show a file's content as its icon. The
pictures are drawn by the native library in a worker of each process
(`sdk/platform/native/thumbnails.ts`), and are not kept: the freedesktop cache
(`~/.cache/thumbnails`) is neither read nor written.

A drag to another program hands on paths (`dragPaths`), so nothing is read
when one is prepared.

A program that is starting has a dashed button in the taskbar, its icon pulsing,
and the pointer says so, until its first window is there; what starts with the
session has none. One that a fault, an error or the kernel's want of memory
ended is named in a dialog that can open it again
(`shell/platforms/linux-desktop/program-watch.ts`).

Every X11 program's window comes from one process, `xwayland-satellite`, and many
give a name no desktop file has. Such a window is taken for that of the program
that is starting, when there is only one: it has its icon, and the keyboard
unless the user went on to something else.

## Try it

A QEMU guest (Arch Linux ARM; Apple silicon runs it at full speed):

```sh
scripts/native/linux/build.sh             # the desktop and its apps, in a container
scripts/native/linux/build-image.sh       # the guest's disk
scripts/native/linux/run-vm.sh            # a window; --headless for vm-ctl.py
scripts/native/linux/vm-ssh.sh --sync     # puts the desktop in the running guest
scripts/native/linux/vm-ssh.sh 'sudo systemctl restart greetd'
```

`dev-loop.sh [--ffi] [--desktop] [<app> …]` rebuilds in the container and
installs into the running guest.

Homebrew's QEMU has no GPU for a guest: Mesa draws on the processor there. For
a GPU, `build-utm.sh` makes a machine for [UTM](https://mac.getutm.app) (5 or
later) from a copy of the same disk, with the guest powered off:

```sh
open "$(scripts/native/linux/build-utm.sh)"   # then the play button
```

`YORE_LINUX_SSH_PORT=2224` points `vm-ssh.sh` at it. The guest's driver there is
Mesa's `virgl`, and programs hand the desktop their pictures as dma-bufs. The desktop follows the
window's size: `spice-vdagent` in the guest lets UTM ask for one.

The UI's pixel font is sharp at two pixels to one, and soft at one to one, in a
browser too. A screen's scale comes from the density it reports, or from the
user's choice in Appearance. A virtual machine's screen always reports 100 dpi,
so `yore.scale=2` on the kernel command line names the scale there:
`build-utm.sh` does, and `SCALE=2 run-vm.sh` does (four times the drawing, on the
processor).

On Arch: `cd packaging/arch && makepkg -si`, then choose Yore at the login
screen.

## Build

Everything is built in a container (`Containerfile`), nothing in the guest.
`build.sh` does it all, over Arch Linux ARM's own root filesystem
(`base-image.sh` checks its signature):

1. `build-skia.sh`, then `build-natives.sh sdl yoga ffi rtc cast media`: the
   native libraries, from sources fetched at pinned commits.
2. `vendor/bun/build-linux.sh`: the Bun that compiles Yore and runs it, from the
   pinned commit of our fork.
3. `package-linux-desktop.mjs --out <root>`: the apps, the desktop, the session
   files, in the tree the package holds. It refuses a tree with a part missing.

`JIT=1 build.sh` leaves out the second step and the compiling: every app is a
bundle, for stock Bun.

## Check

`scripts/native/linux/check-desktop.sh` builds, packages and runs the desktop
with no screen, in a headless Weston (`scripts/e2e/linux-desktop.ts`), and holds
that the two frames are the same to the pixel, that a killed app takes nothing
with it, that what is typed is in the real file, and that no partial frame
differs from a whole one. `.github/workflows/linux-desktop.yml` runs it on
demand.

The pointer is on the hardware's cursor plane. Where there is none, or it is too
small for the cursor, the desktop draws the pointer into each screen's picture
(`display/pointer.rs`), and shows the last picture again when the pointer moves.
A screenshot is taken before that, so it holds a pointer only when asked for one.
`YORE_SOFTWARE_CURSOR=1` has it drawn on any hardware.

Other programs take pictures of the screen with `ext_image_copy_capture_v1`, or
the older `wlr-screencopy`; one in a sandbox asks the portal, which asks the
user. `ext_image_copy_capture_v1` offers the screen, with or without the
pointer, but neither a single window nor the pointer alone.

Debug: the desktop's log is `~/.local/state/yore/desktop.log`.
`YORE_FRAME_DEBUG=1` logs frames, `YORE_RESIZE_DEBUG=1` how many frames of each
resize had a picture that did not fit its window, `YORE_SKIA_OUTPUT_DAMAGE_VERIFY=1` checks each
partial frame, `YORE_SKIA_OUTPUT_DAMAGE=0` draws every frame whole.

## Not there yet

**Apps**
- The apps in `NOT_ON_LINUX`. Web pages, in Surf and in the previews of Spin,
  Text, Beacon and Quick Look. Video in Yore's own player (there is no decoder
  bound; it says so), and a movie's thumbnail.
- Mac programs in Executor: what makes a file one is in its resource fork, and a
  real file keeps none (`readFork` in `real-file-system.ts`).
- Windows of guest programs (Wine, Executor, Champagne) are placed by the
  desktop, not relative to one another. Where a program draws its own frame, as
  Wine's do unless told otherwise, it takes the pointer to be where it is on the
  desktop, and a click lands beside the pointer.
- Machines: downloading a disk image, and locking the mouse into a guest.
- Music in Groove, Tetris and a script's `Audio.synth()`. Game controllers.
- A sheet as PDF, and a document of a Wrench app. Pictures placed in Burst and
  Slide at their own size. A new picture in Chirp. In Mail, answering an
  invitation and seeing directions.

**Desktop and files**
- New documents from the right-click menu. Apps' own right-click actions
  (Extract, Subscribe). Choosing which program always opens a type of file.
- Older versions of a file: Version History, Revert to, the Saved half of the
  History panel.
- Shut Down, Restart and Sleep. Screens that turn off when nobody is there:
  `ys_display_sleep` can, and nothing calls it yet. In a virtual machine with a
  virtio GPU the picture does not come back after the machine sleeps, the text
  console's neither: the driver forgets its buffers. A new login draws again.
- Talking Alerts. Profile Transfer. Factory Reset is offered, then refused.

**YoreNet**
- Sharing this desktop, `~/Site` or a shell with neighbors: only files are.
- YoreNet, Sharing and Sync in the tray, with their notices. AppleTalk and SMB.
- Settings for the virtual network emulators use. Contact cards that follow a
  neighbor.

**The computer**
- Bluetooth. VPNs, company Wi-Fi, hidden networks and fixed addresses. The
  choice of speaker and microphone. The choice of printer, copies and
  orientation.
- Mouse and touchpad settings, the keyboard layout and its repeat rate. Touch,
  pens and touchpad swipes for other programs. A tablet's pen moves the pointer
  to the edge of the screen and no further while a program holds the pointer;
  with Yore in another desktop's window, a held pointer is not kept inside.
- Rotating or mirroring a monitor, the main one, variable refresh, night light,
  colour profiles, HDR.
- Past notifications, clipboard history. Users, date, language, updates.
- Yore's own secrets are not in the keyring:
  the identity key, sync invites, a TURN password and the like are in its own
  files, which only the user can read. The identity key stays there: YoreNet
  works with a locked keyring.
- A screen reader's view of Yore's windows (AT-SPI), zoom, sticky keys, high
  contrast. Global shortcuts and remote control for other programs.

**Known faults**
- A panel of a Yore app's (its Command Palette, a sheet) takes the presses on
  its shadow, which is part of its own popup and says nothing of it.
- An app hears its own changes to the volume, not one made elsewhere until it
  asks again.
- An app started, or started again while it runs, by something that may not
  give it the keyboard (a script, another desktop's terminal) paints its window
  as the active one until the keyboard next goes to it and leaves: Wayland does
  not say that a request to come forward was refused.
- SDL takes another program's copy, announced as one is made here, for the later
  one. Others can paste what was copied here (`sdl_clipboard.rs` keeps it); the
  app itself cannot until something is copied again.
- With a locked keyring (an automatic login), a program that only looks a
  password up is told that there is none: oo7 0.7.1 asks for the keyring's
  password when something is stored or a program has it unlocked, not on a search.
- Once the user has cancelled oo7 0.7.1's question, it asks no more until it is
  started again (`systemctl --user restart oo7-daemon`), and `secret-tool store`
  can hang on the refusal. After five wrong passwords it stops asking. Mended
  upstream since; 0.7.1 is the newest release, so the one after it has that. Not
  Now on the desktop's own question at login does not set it off.
- A program that gives up waiting does not take the keyring's question back.
- Text opens a file that is not UTF-8 read only.
- PumpkinOS does not start: its engine cannot start its threads here. It says so
  after a minute.
- Monitors are never turned off to save power: `ys_display_sleep` can, and
  nothing calls it yet. In a virtual machine with a virtio GPU the picture does
  not come back after the machine sleeps, the text console's neither: the
  driver forgets its buffers. A new login draws again.
- A program started from a Yore app does not get the `SDL_*` variables of the
  session (`childEnvironment`).
