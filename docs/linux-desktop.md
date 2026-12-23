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
| `yore-greeter` | The login screen, for a greetd told to use it: the same compositor with nothing but the login in it (`--login`) | `scripts/native/linux/session/yore-greeter`, `scripts/native/linux/login.ts`, `shell/platforms/linux-greeter/` |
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
`~/.config/yore`. The Terminal is the user's own shell on a PTY. Network, power,
drives and brightness go to the system's own services over D-Bus, spoken by our
own TypeScript (`sdk/platform/native/linux/dbus/`). Sound goes to PipeWire, a
page to print to CUPS (`lp`). What is printed and what is saved as a PDF is the
same document, drawn by the Skia renderer page by page with its text kept as
text (`sdk/platform/renderer/document-pages.ts`), here as on macOS. An app whose work a Linux machine cannot do yet is
left out of the package with its reason (`NOT_ON_LINUX`,
`scripts/native/linux/build-apps.ts`), never shipped to pretend.
A web link goes to the system's browser: Surf has no page engine here yet, so
its package does not claim `http` and `https` (`NOT_CLAIMED`, same file). A link
in a Yore app, one in the desktop and `xdg-open` all follow `mimeapps.list`; the
guest image names Firefox in `/etc/xdg/mimeapps.list`. What a type opens in
until the user says is in our `yore-mimeapps.list`, written from the manifests
(`defaultApps`, `scripts/native/linux/desktop-files.ts`). An app that merely can
open one (`secondaryOpens`) does not claim it: it is offered last, by Yore only.
"Always use it for this kind of file" in Open With writes the user's own
`mimeapps.list`, a line of it, so every other program follows it too.

**What an app offers in a file's menu.** The desktop and Filer know Yore's apps
by their `.desktop` files, which cannot say what an app makes (New) or does to a
file (Extract, Subscribe in Calendar). That is in the file `X-Yore-Dictionary`
names, beside the app's scripting verbs, and is written from the manifests
(`appDeclarations`, `desktop-files.ts`; read by `linux-desktop/declared.ts`).
What takes the app's own code is asked of its process over the bus, which starts
without a window for it. An app the user made has "Open in Wrench".

**Scripts.** A `.wren` file opens in the editor. Run in its menu starts it as a program of its own (`yore-wap`), whose window is its
console. "Save as Droplet" puts one on the desktop.
Nothing on a disk says where a file came from, so a script or a Wrench app that
was not written on this computer asks once before it first runs, whether it is
opened, run or given a file (`script-run.ts`). The answer is for its exact text;
Settings ▸ Security lists it. One in the Trash takes no files.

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
(`lock.ts`), and what lights a dark screen or ends a saver is not typed into it.
It asks what PAM asks: a finger may do in place of the password, and a second
question comes after the first. Its window is the login screen's
(`log-on-screen.ts`). A drive plugged in while it is up is mounted after it
(`mountWaiting`, `drives.ts`). A desktop that crashes locked starts again locked.
Where the user has several keyboard layouts it shows the one in use beside the
password; a press on it or Ctrl+Alt+Space goes to the next. Where none of them
can type Latin letters, the login's own (or the US one) is there too while it is
locked.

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

**The computer** (`computer.ts`, over logind: `computer-power.ts`). Shut Down
and Restart are ends of the session with a purpose of their own: what holds a
logind lock against them is named first, before anything closes; then programs
close as at a Log Off; then logind is asked, while the desktop is still there to
ask for a password, and the desktop ends. Sleep asks only the first question.
Going on in spite of a lock is told to logind, which wants an administrator's
password for it. A program that asks through the portal to keep the computer
awake is named too. Only what logind says the computer can do is offered, and
nothing in a window of another desktop. The lid is logind's
(`HandleLidSwitch`). The power key opens the Shut Down panel, and puts a locked
computer to sleep: while the desktop runs, a program of its own holds logind's
`handle-power-key` lock (`power-key.ts`). That program ends when it has not heard
from the desktop for ten seconds, so the key of a desktop that is gone or hangs
is logind's again. Where `HandlePowerKey` was set to anything but its default,
logind keeps the key.

**Nobody at it** (`rest.ts`, `sdk/system/power.ts`). After ten minutes the
screens go off (`ys_display_sleep`), a minute later the desktop is locked unless
Screen Saver says not to, and on its battery the computer sleeps if the user
chose so (Power settings). A program that keeps the screen on (over Wayland,
`org.freedesktop.ScreenSaver`, the portal, or a logind lock on `idle` of this
user or the system; Power settings names them) puts the
dark and the sleep off, but never a lock that is already due, and does not light
a dark screen. What lights the screen does nothing else. Another user's session at the
screens is left alone.

**Keyboards, mice and touchpads** (`sdk/system/input.ts`, `typing.ts`). The
desktop types by the layouts the user chose, or by the login's
(`XKB_DEFAULT_*`: the login screen's, else the computer's, `localectl`, else the
text console's) until they choose; Ctrl+Alt+Space goes to the next, and so does
an xkb `grp:` option. The lock always offers the login's beside the user's. There are two keyboard states, the desktop's own and the one
programs are told of, and `keyboard.rs` changes both at once, with keys held.
A shortcut goes by the key's letter; under a layout without Latin letters, by
the letter the first of the user's layouts that has one gives it, as in GTK and
Qt (`latin-keys.ts`; the desktop works the letters out, and its programs read
them from the settings they share).
libinput does the rest (`display/devices.rs`), for each device as it comes.

**The sound** (`sdk/platform/native/linux/sound.ts`) is read and set with `pactl`:
outputs, inputs, the programs that play, and the balance, which every change of
the volume keeps. The taskbar's volume is that of the output in use, and its
menu chooses the output, as the Chooser does; Settings ▸ Sound only names it.

**Files that may never answer** (`near-files.ts`). A server that is gone, or a
program that serves files and hangs, keeps whoever asks for a file there waiting
in the kernel. The desktop never waits so on its own thread: where another
program names a file (an icon, a launcher, a program's folder), it first looks at
which file system it is on. An icon that is far, as an AppImage's own is, is read
aside within two seconds (`named-icons.ts`), and one that did not come is not
asked for again until its program starts anew. `yore-launch` gives every program
64 file threads, for Bun has as many as there are processors, and that many files
that hang would stop all others. A window whose picture memory is a file on such
a mount can still hold the desktop up; ordinary programs use memory files.

**The taskbar's settings** (`settings-tray.ts`). An icon is there only while it
has something to say: Do Not Disturb is on, there are two keyboard layouts or
more, a program listens to a microphone or uses a camera (it is named). Its menu
is short and ends with its panel in Settings. A program is taken to use a camera
while it has the device open (`camera-use.ts`). Its driver's module is held once for each opening,
which says whether somebody was not found among the processes: that is "A
program", until the camera is free. (A driver built into the kernel says
nothing; then the openings heard without a closing count.) A short use stays
shown for five seconds. One that gets the picture
through PipeWire is not named: PipeWire is. The microphone is said to be muted
only when every one that is heard is.

**Notifications** (`notifications.ts`, `notice-log.ts`, `sdk/system/notices.ts`).
One that is not shown (Do Not Disturb, or a program that is off) is closed as
expired, so that a program that waits goes on. The last fifty are kept in memory
and given to Settings over `computer.yore.Desktop`; one marked `transient` is not
kept. A critical one breaks through Do Not Disturb. The desktop's own (a battery
running out) do not pass here and are always shown.

**Printing** (`sdk/platform/printing.ts`, `sdk/platform/native/linux/cups/`) is
CUPS's: Yore speaks IPP to its socket and hears what changed over D-Bus. Printers
are found by Avahi, those with a driver of their own included, which are shown and cannot be
added. One that the user adds is not a queue of the computer's, which would need
an administrator: it is kept in `~/.config/yore/printers.json`, and CUPS makes a
queue for it at each use, as it does for any printer other programs find. The
default is CUPS's own for a user (`~/.cups/lpoptions`), so other programs go by
it. What was last chosen with a printer (paper, two-sided, color) is kept with it.
The queues an administrator made are there too and cannot be removed.

CUPS is started by who prints and ends when it is idle. The desktop follows it
only while systemd says that it runs (`running.ts`), so watching never starts it.
A printer icon is in the tray while something prints or is stuck
(`print-tray.ts`) and leads to the **Print Queue**
(`linux-programs/printing/`), where a job is cancelled. What CUPS gave up is told
as a notification, for it is in no queue any more.

**What is nearby** (`sdk/system/nearby.ts`). Networks, headphones and speakers,
keyboards and mice, and printers are one model: kinds, the things found of each, and what can be
done with one (connect, answer, cancel, disconnect, forget). It stands on
NetworkManager, BlueZ and CUPS (`network-manager.ts`, `bluez.ts`), and a kind the
computer cannot have is not listed. Pairing questions come to an agent of our own
(`org.bluez.Agent1`), which answers only for a device the user is connecting. A
device that offers to type and calls itself something else (headphones) is
trusted only once the user has said so. The **Chooser**
(`linux-programs/chooser/`) shows the model and does none of the work;
`chooser:wifi`, `chooser:sound`, `chooser:input` and `chooser:printer` open it at a kind, as the
tray's menus do. A Wi-Fi network is joined and left only there: Settings ▸
Network shows each connection's addresses, router and name servers, and has a
button that opens it.

**The login screen** (`yore-greeter`, a shell script) must never be what keeps
someone out, so it trusts nothing the compositor says but files that change. The
compositor changes its file (`beat`) only while somebody could log in: a new
frame reached the screens, and there is something to type or point with
(`login-health.ts`). One that crashes, shows no first picture in 30 seconds or
does not beat for 15 is ended, and what greetd had begun with it is called off
(`yore-compositor --cancel-login`). A second fault with no login between gives
the screen to tuigreet, or to greetd's own `agreety`; ten minutes later the next
login screen is Yore's again, with one try. Ctrl+Alt+Backspace gives the login in
text at once. PAM's questions are asked one after another, as greetd passes them
on. Only who was let in is remembered. It is installed and
not switched on (`yore-login-screen`, below).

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

### Older versions of files

Yore keeps older versions of the files its own apps save, and of what another
program changed when Yore sees it, in `History/versions.sqlite3` in its data
folder: one store for all programs, which only the user can read
(`sdk/system/files/internal/real-file-history.ts`). A save never waits for it.

- **Whose they are.** A version is of a file: its inode, born when it was. The
  path is only where to look for it. So a rename keeps the versions, and a new
  file at an old name starts with none, unless it was seen to take the old one's
  place in one step (a save by another program), or the old one is its backup now
  (`notes.txt~`, `.bak`, `.orig`). Else its history offers what there is: "An
  earlier file of this name has 2 versions", with **Take Over**. The kernel finds a
  file by its inode only while it is held open; else Yore looks in the folder it
  was in and in the Trash. What is not found is under **Files That Are Gone** in
  Settings ▸ Security ▸ File History, to be restored or cleared.
- **The space.** Versions without a name take 2 GB at most: the oldest go first,
  a file's only one last. Those with a name never go, and are counted beside that.
  No new ones are made with less than 5 % of the disk free, or 10 GB on a disk
  larger than 200 GB; never with less than 1 GB.
- **What has none:** files of 64 MB or more; keys and certificates' files (a `.key`
  that is a ZIP or a folder is a Keynote presentation and has some), private
  keys by their first line, what programs and browsers keep passwords in, keyrings
  and the stores of password managers (`kept-paths.ts`; what the store has of such
  files goes); volumes that say no birth time; volumes other than the home's that
  are encrypted, can be taken away or are on another computer, and folders
  encrypted with another key than the store's folder
  (`sdk/platform/native/linux/foreign-volume.ts`).
- **Deleting.** Deleting a file for good, or emptying the Trash, deletes its
  versions at once, and the store gives the space back, overwritten. Of a file
  that another program certainly deleted (Yore held it open) the versions
  without a name go a month after that was found; of one that is only not found,
  none.
- **Restoring** first keeps what the file holds now, safely on the disk, or says
  why it cannot and asks.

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

Letters are drawn at the screen's own density at every scale. The UI's pixel font
has sixteen rows to its size and is used at 14 pixels, so its edges are softened,
at 100 % as at 125 and 150, and least at 200, in a browser too. Lines and borders
are whole pixels of the screen at every scale (`renderer/device-grid.ts`). A screen's scale comes from the density it reports, or from the
user's choice in Appearance. A virtual machine's screen always reports 100 dpi,
so `yore.scale=2` on the kernel command line names the scale there:
`build-utm.sh` does, and `SCALE=2 run-vm.sh` does (four times the drawing, on the
processor).

On Arch: `cd packaging/arch && makepkg -si`, then choose Yore at the login
screen.

### The login screen

`yore-login-screen on`, as root, makes it greetd's; `off` gives the login back
that `/etc/greetd/config.toml` names, and `status` says which it is and why. Keep
a root shell open on another console the first time (Ctrl+Alt+F3).

Nothing in `/etc/greetd` is changed. On is one file,
`/etc/systemd/system/greetd.service.d/yore.conf`, which asks
`/usr/lib/yore/greetd/greetd-options` before each start of greetd. That script
looks at every part (the PAM service `yore-login` and what it includes, the login
screen, its user) and writes a configuration to `/run`: greetd's own, an
automatic login (`[initial_session]`) and another PAM service named there kept,
with Yore's login screen in it. When a part is missing or damaged, when the
script itself is, hangs or is gone with the package, or when greetd was started
three times in 40 seconds, greetd gets its own configuration (`journalctl -u
greetd` says why).

`systemctl restart greetd` ends the session that is on it. Its log is
`/var/lib/yore-greeter/greeter.log`. After two faults it is the login in text for
ten minutes, or until the computer restarts or `/run/yore-greeter/faults` is
deleted.

### Bluetooth keyboards

Anything in the room can call itself headphones and then type. So of what comes
over Bluetooth, whoever paired it, the desktop hears only the devices the user
has said yes to: the kernel's node says that it is Bluetooth's and whose
(`display/strangers.rs`), and no key, media key, press or move of another one
goes anywhere. The buttons of headphones, which BlueZ passes on, are heard, but
as media keys only.

A keyboard, mouse, gamepad or tablet picked in the Chooser is a yes, and so is
the answer to its question about headphones that can type. The yes is an address
in `~/.config/yore/bluetooth-keyboards`. A desktop goes by that list and the
administrator's, `/etc/yore/bluetooth-keyboards`. The login screen can read
nobody's home: each user's list has a copy in `/var/lib/yore-keyboards`, and it
opens those of the users it offers (64 at most, 16 KB each) and the
administrator's. The desktop keeps the copy the same as the list, whoever changes
that. Forgetting a device in the Chooser takes it off both, and says so when it
cannot.

The login screen never hears everything. What is on no list it can read is asked
about, also before a user's first desktop and where the users cannot be listed,
as with a company's directory. In a session with neither list nobody was ever
asked, and everything is heard, as before; the first desktop then lists the
paired devices that are shown as something to type or point with. With the
administrator's alone nothing is listed by itself. A list that is there and
cannot be read is another matter: what was last read from it holds, and with
nothing read nobody is on it.

Nobody is locked out by it. The login screen, the lock and the desktop show each
keyboard that is not listed with a number of its own, the newest three, and it is
let in once that number is typed on it: whoever types it can read the screen. The
number is another after each wrong one, and after ten the keyboard gets one try
every five minutes. Digits are no sign that somebody is there until the whole
number is right: they neither keep the screen from locking nor light it, which
the power key or another key does. At the login and the lock a keyboard is let in
only until the user is inside, where the desktop asks again and remembers a yes;
a no it remembers until it ends. A mouse is let in on the desktop only. The login
in text and other desktops hear every device.

The address is the kernel's word, and for two makes of game controller (its
drivers `hid-playstation` and `hid-nintendo`) the kernel takes it from the device
itself. A paired device that poses as one, and knows a listed address, is heard:
as the buttons and the touchpad such a controller has, not as letters.

### Printers

Two services find and drive them, and the package switches neither on:

```sh
sudo systemctl enable --now cups.socket avahi-daemon
```

A printer on a USB cable is driven by `ipp-usb`, which starts when one is plugged
in. Yore prints by a printer's address. Other programs ask for it by its name
(`….local`), which needs `mdns_minimal [NOTFOUND=return]` before `resolve` in the
`hosts:` line of `/etc/nsswitch.conf`; that file is not the package's to change.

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

A screen that is turned has its part of the desktop's one picture drawn turned
on it (`display/turn.rs`), the pointer and what is touched on it too; clients
see nothing of it. A panel that the kernel says is mounted on its side
(`panel orientation`) is turned until the user chooses otherwise. The display
settings only try a change: what they go back to is stored with it
(`setMonitorTrial`), and the desktop goes back on a trial that nobody ends, or
that it finds when it starts.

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
- Game controllers.
- On paper and in a PDF, what a program paints on a canvas is a picture, not
  text; so are icons. A code editor, a terminal, a web page or a movie inside
  what is printed is refused, by name.

**Desktop and files**
- Talking Alerts. Profile Transfer.

**YoreNet**
- Sharing this desktop, `~/Site` or a shell with neighbors: only files are.
- YoreNet, Sharing and Sync in the tray, with their notices. AppleTalk and SMB.
- Settings for the virtual network emulators use. Contact cards that follow a
  neighbor.

**The computer**
- VPNs, Wi-Fi with a company's login (802.1X) or a hidden name, and fixed
  addresses. Shared folders in the Chooser.
- The Print dialog (`linux-programs/printing/print-dialog.ts`) is asked by no
  program yet, and other programs' printing does not come to it (the portal's
  Print). A printer that needs its maker's driver, and the choice of tray or
  quality.
- Bluetooth that was switched off is on again after a restart of the computer:
  that is BlueZ's `AutoEnable`.
- The login screen does not turn idle screens off and offers no X11 session.
- Touch, pens and touchpad swipes for other programs. A tablet's pen moves the pointer
  to the edge of the screen and no further while a program holds the pointer;
  with Yore in another desktop's window, a held pointer is not kept inside.
- Mirroring a monitor, variable refresh, night light, colour profiles, HDR.
- Clipboard history. Users, date, language, updates.
- A screen reader's view of Yore's windows (AT-SPI), zoom, sticky keys, high
  contrast. Global shortcuts and remote control for other programs.

**Known faults**
- A panel of a Yore app's (its Command Palette, a sheet) takes the presses on
  its shadow, which is part of its own popup and says nothing of it.
- An app started, or started again while it runs, by something that may not
  give it the keyboard (a script, another desktop's terminal) paints its window
  as the active one until the keyboard next goes to it and leaves: Wayland does
  not say that a request to come forward was refused.
- A droplet opened by a double-click shows its source, not its console: a file on
  a disk does not say that it was saved as one. Run and a drop start it.
- What an app made in Wrench can make is not under New: its document types are
  not registered with the system.
- SDL takes another program's copy, announced as one is made here, for the later
  one. Others can paste what was copied here (`sdl_clipboard.rs` keeps it); the
  app itself cannot until something is copied again.
- Text opens a file that is not UTF-8 read only.
- PumpkinOS does not start: its engine cannot start its threads here. It says so
  after a minute.
- In a virtual machine with a virtio GPU the picture does
  not come back after the machine sleeps, the text console's neither: the
  driver forgets its buffers. A new login draws again.
- A program started from a Yore app does not get the `SDL_*` variables of the
  session (`childEnvironment`).
