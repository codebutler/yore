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
| `yore-updates` | The one part that runs as root, and only while it is wanted: `pacman -Syu`, and the previous Yore back | `shell/platforms/linux-updates/` |
| `yore-software-update` | The window of it | `shell/platforms/linux-programs/software-update/` |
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
`~/.config/yore`. The Terminal is the user's own shell on a PTY. Network, power,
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

**Apps from elsewhere.** Nothing on a disk says where a file came from, so a
Wrench app that was not made on this computer asks once before it first runs
(`script-run.ts`, `wap-package.ts`). The answer is for its exact text; Settings ▸
Security lists it. What was made here is one of the settings all programs share.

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

**The lock screen** takes every key and press before anything else hears them
(`lock.ts`). A drive plugged in while it is up is mounted after it
(`mountWaiting`, `drives.ts`). A desktop that crashes locked starts again locked.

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

**Flatpak's programs** are in the Start menu beside pacman's, with their icons and
types: `yore-session` reads Flatpak's own `/etc/profile.d/flatpak.sh`, which a
login manager starts no shell for. The first one is noticed too, though its
folder comes with it (`programs.ts`, `follow`).

## Keys

A turn of the desktop's loop also draws and runs JavaScript, and on a busy
computer one lasts a second and more. So that a key pressed once is typed once
all the same:

- **The devices are read on a thread of their own** (`display/devices.rs`),
  with the kernel's times. What they did waits for the loop in a queue
  (`display/heard.rs`) that never leaves out a key, a button or a finger;
  movement that waits adds up. The kernel itself keeps some twenty keys.
- **A release does not wait for the loop** (`keys.rs`). A program that repeats
  keys itself does so 400 ms after the press it heard, until it hears the
  release, so the thread tells whoever holds a key that it is up: the focused
  program, and the input method. The loop then finds that done. A press that
  the loop only gets to once the key is up is followed by its release at once.
  Modifiers, and everything a key opens, stay with the loop, in order.
- **The desktop repeats a key where a program lets it.** The seat is version
  10: a `wl_keyboard` that knows that version is told a rate of 0 and hears
  `repeated`. Older ones are told 400 ms and 30 a second. This
  follows KWin, Mutter and Smithay (which COSMIC builds on); wlroots has no
  `repeated` yet. The early release is ours alone: their loops are short.

| Who | Its keyboard's version | Repeats |
| --- | --- | --- |
| Yore's apps (SDL 3), Qt 6.12, GTK 4 | 10, where they were built with it | the desktop |
| GTK 3, Firefox | 5 | itself, after asking the desktop whether it still answers |
| foot | 8 | itself, by a timer alone |
| X11 programs (`xwayland-satellite`) | 8 | Xwayland |
| Fcitx | the input method's own | itself, as a release and a press for its program |

An input method has every key first. The desktop never says `repeated` to it
(its protocol has no such word); a key it gives back is its program's until the
user's own key is up, however late the method says so. Every time a program is
told is on one clock (`CLOCK_MONOTONIC`): SDL reckons from them how long a key
was held.

A held key stops at its release, when another window or a layer gets the
keyboard, and when the screen locks.

What this cannot do: with the whole process stopped, nobody reads the devices.
A person's typing is kept by the kernel for a second or two then, but an older
program goes on repeating the key that was down. A computer
that gives the thread no time for 300 ms can lose keys at a scanner's speed, and
after 400 ms repeat one. (With six endless loops beside it, a thread of realtime
priority woke no sooner than an ordinary one, so it has the priority of any
other.)

## Updates

Yore and the rest of the computer are updated together, by pacman, from Arch's
repositories and one of ours. There is no package chooser, and nothing updates
Yore alone: Arch does not support a system updated in part.

**Checking** needs no root (`sdk/platform/native/linux/updates.ts`). The desktop
synchronizes a copy of pacman's databases in `~/.cache/yore/updates` once a day (once
an hour while a signature is refused), as `checkupdates` does, and asks that copy what a full update would do. The
system's own databases are only synchronized by an update. While something
waits there is an icon in the tray; with nothing to do there is none. Where Yore was
copied and not installed by pacman (a test guest's) the rest of the computer is
updated all the same, and the window says that Yore is no package there.

**Updating.** Software Update asks `computer.yore.Updates` on the system bus, which
starts `yore-updates` as root. It takes no package, file or option from
anybody: `Update` and `GoBack` are all it does, each once polkit says the caller
may (`computer.yore.updates.policy`: an administrator's password, at the computer
itself). pacman's own questions come to the window, a conflict or a replacement
among them, and the answer goes back only if it is that question's. Only the
connection that began the run answers and stops it: any other program of the
user's, the window that is opened after that one was closed too, has polkit ask
again first. The question to proceed is answered for the user when the packages
it lists are those the window had shown. pacman's words are read by `pacman.ts`;
Show Details has all of them.

pacman runs in a process group of its own and writes to a file. The desktop, the
window and the service itself may all end or be replaced under it: it finishes,
and the next window to open shows how it went. Only while it downloads or asks
can it be stopped, as Ctrl+C in a terminal would: the signal goes to its whole
group, as pacman downloads in a process of its own and hears nothing itself
meanwhile. The window then says that no package was changed only if that is so.
pacman's lock is pacman's: while another one runs an update
says so and does nothing. A lock left behind by a crash is not removed, as nobody
can be sure of it from here; the window gives the command.

**Restart Yore to finish** ends the desktop with the status `yore-session` starts it
again for, by way of the same questions as any Log Off. It is offered when the
desktop runs a program that was replaced. When the kernel's modules are no longer
those of the kernel that runs, the window and a notification say that the
computer needs a restart.

**Going back.** Before each update the installed Yore's package is kept from pacman's
cache in `/var/cache/yore/packages`. Go Back installs it with `pacman -U`, and
the version gone back from is left out of later updates (`--ignore`) until there is
a newer one, also when it was put back by hand. Nothing else goes back.

A Yore that does not start has no window to go back from. After three faults in a
row `yore-session` asks on the text screen whether to go back, has the same service
do it, with the password typed there, and starts the desktop again; one that was
locked ends the login instead, and the login screen asks. Where it cannot ask or
the service does not work either, it prints the command, which is

```sh
sudo pacman -U /var/cache/yore/packages/yore-desktop-<version>-aarch64.pkg.tar.zst
```

**Yore's libraries.** Its package depends on the versions of FFmpeg, libinput,
PipeWire and others that it was built with (`packaging/arch/PKGBUILD`). When Arch
moves to another one first, pacman refuses the whole update and changes nothing,
until there is a Yore built for it; the window says so. An older Yore is refused in
the same way, if the libraries have moved on since.

### The repository

`https://yore.computer/packages/arch/$arch` is the folder `arch/aarch64/` of a
bucket of its own, `yore-pacman`, served by the production Worker
(`infra/production/package-route.js`): packages and their signatures are cached
for good, so a name is never used twice, and the database (`yore.db`, `yore.db.sig`)
is never cached. The preview Worker serves no ranges, which pacman needs to go on
with a download it had begun, and is not to be anybody's `Server`.

The package `yore-repository` (`packaging/arch/repository/`) makes a computer use it:
it holds the public key, has pacman trust it, and adds one marked `[yore]` entry at
the end of `/etc/pacman.conf`. Packages and database must both be signed. Removing it
takes out exactly those lines and the key. The file is only ever replaced by a whole
one that pacman can read; the one before is `/etc/pacman.conf.yore-old`. Whoever
takes the entry out by hand does not get it back with an update.

pacman trusts a key for every repository, not only for the one it came with, and
packages run their scripts as root: **whoever has this key has every computer that
has the repository.** So it is on no server. Whoever has it builds the packages on their
own computer, from a commit of `main`, signs and uploads them, with one command
([linux-packages.md](linux-packages.md)). pacman's `repo-add` adds them to the database
that is served, and the command counts the releases in it. CI has no part in it: its
runners are shared with jobs that run what pull requests bring.

**Nothing is published yet, and there is no key.**

When the key that signs is not known to a computer, was revoked or has ended, pacman
updates nothing at all on it. The taskbar then says that updates have stopped, and the
window what helps: to install `yore-repository` by hand again, or to take its entry out.

**A computer gets the repository** once, by hand. That one package is not checked by
pacman, which does not know the key yet. Its key is to be compared with the one here,
which is not kept where the package is:

```sh
curl -O https://yore.computer/packages/arch/aarch64/yore-repository-1-1-aarch64.pkg.tar.gz
tar -xzOf yore-repository-1-1-aarch64.pkg.tar.gz usr/share/pacman/keyrings/yore.gpg | gpg --show-keys
# pub … the fingerprint has to be: (there is no key yet)
sudo pacman -U yore-repository-1-1-aarch64.pkg.tar.gz && sudo pacman -Syu yore-desktop
```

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

A copy of a disk that has been used is the same person: its first session made
the YoreNet key (`~/.local/share/yore/apps/identity.sqlite3`), the mail and the
settings, and two machines with one key are one person on YoreNet, with
messages for either. So make a disk for somebody else from `build-image.sh`,
which has no session's files, and copy it before its first start. For a disk
that was started, with nobody logged in (`sudo systemctl stop greetd`):

```sh
sudo rm -rf ~yore/.local/share/yore ~yore/.config/yore ~yore/.local/state/yore
sudo rm -f /etc/ssh/ssh_host_* && sudo truncate -s 0 /etc/machine-id
```

The next session makes new ones. To give a machine a key of its own and keep
everything else, move `identity.sqlite3` and its `-wal` and `-shm` away while
nobody is logged in.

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
`YORE_TURN_DEBUG=1` says of each turn of the loop over 50 ms what it was spent
on, `YORE_INPUT_DEBUG=1` which keys were 20 ms late, and where.

`scripts/native/linux/check-keys.py`, run as root on a machine with the desktop,
types in programs on a keyboard of its own while the computer is busy
(`--busy 6`) or the desktop stands still (`--freeze 1200`), and compares what
they saved with what was typed.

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
- Small pictures of files between neighbors: `yore-netd` shares the files and
  draws nothing, so it says it has none, and the neighbors' folders here are
  files like any other, which cannot ask for one.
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
- Text opens a file that is not UTF-8 read only.
- PumpkinOS does not start: its engine cannot start its threads here. It says so
  after a minute.
- Updates: the repository is empty, and its workflow has not run. A Yore that was
  installed with `makepkg -si` has no package in pacman's cache, so its first
  update leaves nothing to go back to. New settings that packages leave beside the
  user's (`.pacnew`) are only named in Show Details. The daily check does not ask whether the
  connection is a metered one. The database and its signature are two uploads: a
  check in the moment between them fails, and the next one does not.
- Monitors are never turned off to save power: `ys_display_sleep` can, and
  nothing calls it yet. In a virtual machine with a virtio GPU the picture does
  not come back after the machine sleeps, the text console's neither: the
  driver forgets its buffers. A new login draws again.
- A program started from a Yore app does not get the `SDL_*` variables of the
  session (`childEnvironment`).
