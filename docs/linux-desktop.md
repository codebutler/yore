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
is the desktop Trash, `~/Site` and `~/Sync` are folders. Settings that every
program reads are in `~/.config/yore`. The Terminal is the user's own shell on a
PTY. Network, power, drives and brightness go to the system's own services over
D-Bus, spoken by our own TypeScript (`sdk/platform/native/linux/dbus/`). Sound
goes to PipeWire, a page to print to CUPS (`lp`). An app whose work a Linux
machine cannot do yet is left out of the package with its reason
(`NOT_ON_LINUX`, `scripts/native/linux/build-apps.ts`), never shipped to
pretend.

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

**Dialogs.** A Yore app asks for a sheet by making a window a modal child of
another of its own (`setParent(…, true)`, `xdg_dialog_v1.set_modal`). The
desktop takes such a window for a sheet when its app id is Yore's
(`computer.yore.*`) and its parent is the same process's. It hangs from under
that window's titlebar and follows it, by the same policy as every other Yore
sheet (`transient-window-presentation.ts`); the app dims its own window. Every
other dialog is the window its program made: centred over its parent, above it,
and with the keyboard while it is modal. GTK 3 says modal only through
`gtk_shell1`, so that much of it is served.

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
- Shut Down, Restart and Sleep. Screens that turn off when nobody is there.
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
  pens and touchpad swipes for other programs. The pointer locked by another
  program's game.
- Rotating or mirroring a monitor, the main one, variable refresh, night light,
  colour profiles, HDR.
- Past notifications, clipboard history. Users, date, language, updates.
- A screen reader's view of Yore's windows (AT-SPI), zoom, sticky keys, high
  contrast. Global shortcuts and remote control for other programs.
