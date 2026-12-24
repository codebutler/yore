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
| `yore-start-up` | Turns the start-up picture on and off (plymouth's, not a program of ours) | `scripts/native/linux/start-up/` |
| `yore-compositor` | The desktop: taskbar, Start menu, icons, windows' frames, notifications, portal, lock screen. It loads no app | `scripts/native/linux/desktop.ts`, `shell/platforms/linux-desktop/` |
| `yore-<app>` | One app, one process, in its own systemd scope | `scripts/native/linux/launcher.ts`, `shell/platforms/linux-app/` |
| `yore-netd` | YoreNet for all of them, and the neighbors' folders (FUSE) | `shell/platforms/linux-netd/` |
| `yore-mounts` | The folders of file servers (FUSE): runs only while one is connected | `shell/platforms/linux-mounts/` |
| `yore-share` | The shared folders for other computers and for machines (SMB), only while somebody uses them | `shell/platforms/linux-share/` |
| `yore-updates` | The one part that runs as root, and only while it is wanted: `pacman -Syu`, and the previous Yore back | `shell/platforms/linux-updates/` |
| `yore-software-update` | The window of it | `shell/platforms/linux-programs/software-update/` |
| `yore-wallpaper`, `yore-file-picker`, `yore-print-dialog` | A wallpaper or saver; the file picker and the Print dialog other programs get | `shell/platforms/linux-programs/` |
| `yore-wap` | An app the user made in Wrench | `scripts/native/linux/wap-package.ts` |
| `engines/*` | A console, a game or a player, for the app that started it | `sdk/platform/native/linux/engine/` |

All of them run one shared Bun with one copy of the native libraries in
`/usr/lib/yore`. `libyore-skia.so` holds the renderer, the input and the
Wayland server (Smithay, in `yore-native/src/linux/`); `libyore-cast.so`
(PipeWire) and `libyore-eis.so` (libei) are opened when first needed. FFmpeg is in none of these processes, but
in `yore-media`, started for each film and each sound, and for the pictures of
other programs.

**One process for each app.** A second start of an app hands what it was given to
the first (`yore-launch.c`, `instance.ts`) and waits until that has opened it. An
app that has begun to end takes nothing more: it does not answer, and once it is
gone the waiting start becomes the new app, with its files. Of several that wait,
one becomes the app and the others hand it theirs. A quit that is cancelled opens
them after all. The app's runtime notes every end from its first moment, a quit
as well as the last window's close (`getProc(id).ending()`).

The first process says itself which of its windows comes forward: with the token
of who started it, the desktop only lets it (`raise`, `clients.ts`). So a folder
opened on the desktop brings the Filer window that shows it. A request the
program had no right to is remembered, since it may come before that word. One
that asks for no window and opens none comes with its last used one after half a
second. The leave is for one window, and ends when the user types, or goes on in
another window.

**Compiled ahead of time.** The desktop, `yore-netd` and the apps are one program
in machine code, `/usr/lib/yore/yore.aot` (`build-program.ts`), which the shared
Bun runs once for each (`--aot-program-file`); `yore-launch` says which one it is
(`YORE_PROGRAM`). It is one file because machine code is several times the size
of its JavaScript, and what the apps share is most of it. A program that has a
bundle of its own (`apps/<id>/main.mjs`) runs that instead, with Bun's JIT:

- Surf and the emulators that are still WebAssembly, `JUST_IN_TIME` in `just-in-time.ts`,
  with the reason for each. A compiled program has no JIT, so code it makes or
  reads as it runs is interpreted. So is WebAssembly that was not compiled into
  it: `build-program.ts` puts in every module the apps name but the engines'.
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
page to print to CUPS. What is printed and what is saved as a PDF is the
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

**Butler's models** run in a program of their own, llama.cpp's server
(`vendor/llama/`), which Butler starts when it wakes. Butler does not
know that: it asks `sdk/system/language-models.ts`, whose host here is
`sdk/platform/native/linux/language-models/` and in a browser WebLLM. The server
- listens on a socket in a folder only the user can open
  (`$XDG_RUNTIME_DIR/yore/models/`), on no network;
- ends with Butler, however Butler ends (`yore-keep`), and after ten minutes in
  which nobody asked it anything;
- is shut in, since a model is a stranger's file: it opens that file and the
  system's libraries, to read, and has only the calls of the kernel it needs for
  that (`yore-keep.c`): it calls nobody, on this computer or another, and starts,
  signals and changes nothing. On a kernel without Landlock it does not start, and
  only Ollama's models are offered;
- runs in a scope with a memory limit and is the first the kernel ends when the
  computer runs out. A model that would leave the computer less than 1.5 GB is
  listed as too large, and one there is no room for now is not started;
- has its arithmetic built once for each kind of processor, down to armv8.0
  without dot product, and takes the best the computer can run.

The models are the browser's in GGUF, `files` packages from their pages at
Hugging Face, each file checked by its sha256 and kept in
`~/.local/share/yore/apps/packages/Files`. If Ollama runs on this computer, its
models are offered too; they are its own to install, load, limit and shut in. It is
asked directly, whatever proxy the user has set (`direct-http.ts`). There are no
proactive tips: an app that is a program of its own does not hear what the user
does in the others.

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

**Apps from elsewhere.** Nothing on a disk says where a file came from, so a
Wrench app that was not made on this computer asks once before it first runs
(`script-run.ts`, `wap-package.ts`). The answer is for its exact text; Settings ▸
Security lists it. What was made here is one of the settings all programs share.

**What a program may open.** `Files` leads to the real files here, so
`kept-files.ts` stands before every one of them, and judges by the place a path
really leads to. Yore's settings, key, records, kept versions and sockets
(`linuxClosedFolders`, `shell/platforms/linux-app/folders.ts`) are open to no
one through it. The hidden files at the top of the home folder, `~/.config` and
`~/.local/share` wherever they are set to, the units systemd reads in the
runtime folder, and what Surf is logged in to ask once for a program that did not
come with Yore. The program stays with the work it began through every wait
(`calling.ts`), so a document, an archive, a mount or a web page opened for it
asks too (`webkit/asker.ts`). The apps, the desktop and `yore-netd` each bind what
remembers it; where nothing is bound nobody knows who asks, and what is hidden is
refused. A script in a page of the user's site has no `Files` at all. A service that takes a path and hands it to another
process asks before it does (`checkMayOpen`, `checkMayGive`), since the program is
not known there. Whoever carries it out asks again, for nobody: a folder that is,
holds or leads to Yore's own is neither synced nor shared, whatever its record
says. The keys of the synced folders lie in the app data, as the sync service's
files; no program opens those. Between the look at a path and its use another
program may put a link in the place of a folder in it. So an operation on a file
holds the folder of the item open, refuses it when a link led there, and reaches
the item through it (`open-folders.ts`); a copy or a removal of a folder goes on
in the same way, and so does the Trash. An item is changed only if it is the one
that was meant: a document is the file that was opened, wherever its folder is by
then, so its save finds it again when the folder got another name, and is refused
(`EMOVED`: the window offers Save a Copy…) when another item stands where it was;
the one that has its name now is not touched (`isSeen`, `documentAt`). A document
window renames, moves, copies and throws away its file by its id too, and what
"Replace?" was asked about is what goes to the Trash (`document-move.ts`). The
folder that a new, moved or restored item goes into is held to in the same way
(`into`). What was written, moved or copied is told of the item itself, not of
what has its name a moment later. A file's size and time are read again once it
is closed, which on another computer may be what sets them, and count only when
that same file still holds what was written.
A move to another volume says of each file what it was when it was copied: one
that another program wrote to on the way is refused at the window's next save, as
anywhere (`ECHANGED`), one that changes later is not removed, and a file put in
the place of the one that was meant does not go.
In a folder of another computer a file may have another number at each look, so a
file given by its path is told there by its volume, size and time; a folder and a
document are still known by their numbers. Yore's own mounts of another Yore
number a file by its path: a folder exchanged on that computer is noticed only
when the file's time or size is not what the window last saw (`ECHANGED`). What
this does not stop: another app that a script was allowed to control opens files
as itself, and a path that is handed to another process is looked up again there.

**Letting others in.** A program that did not come with Yore can turn file
sharing, the web site and the remote shell off, not on (`letting-in.ts`). Remote
desktop and the lists of trusted computers have no face to scripts at all; the
switch is a setting, in files no program can open.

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
on its own waits for a press. A Yore app says beforehand of a window that comes by
itself (how far a copy is) that it leaves the keyboard where it is
(`OpenInactive`, by the window's title); it comes in front all the same. A key the desktop keeps (the Start menu's, one that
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
(`lock.ts`), and what lights a dark screen or ends a saver is not typed into it.
It asks what PAM asks: a finger may do in place of the password, and a second
question comes after the first. Its window is the login screen's
(`log-on-screen.ts`). A drive plugged in while it is up is mounted after it
(`mountWaiting`, `drives.ts`).
A desktop that crashes locked starts again locked, and so does one that cannot tell:
`yore-session` writes "open" at the login, and only that word lets the next desktop
start open. Each login of a user has a folder of its own for this
(`$XDG_RUNTIME_DIR/yore/session-…`, named in `YORE_SESSION`; `own-login.ts`), so a
second one neither opens nor locks the first.
Where the user has several keyboard layouts it shows the one in use beside the
password; a press on it or Ctrl+Alt+Space goes to the next. Where none of them
can type Latin letters, the login's own (or the US one) is there too while it is
locked.

**Who draws, and when.** An app draws its next frame once the compositor has
shown the last one (`wl_surface.frame`, asked for in `client-frames.cc`), and its
process sleeps until then. So one that nobody sees draws nothing: under a saver,
minimized, or while the screens are off. In the dark the desktop answers no frame
at all, tells every program that its windows are suspended, and starts no saver;
a key or the mouse brings it all back. Somebody who looks from another computer, and
a program that films the screen, count as seeing it: for them the desktop and its
programs draw on while the screens are off (`LinuxSurfaceHost.watch`). They keep
neither the screens on nor the lock away. A saver is opaque, so what is under it is
not drawn either. Where the processor draws in place of a GPU, a wallpaper or
saver gets a frame every 50 ms at most (`SOFTWARE_PICTURE_MS`,
`scripts/native/linux/desktop.ts`), whichever it is. Of a frame only what differs
from the last one is drawn, in the program and in the desktop: the program
compares its two lists of drawing commands (`drawing/picture-change.ts`), and the
desktop goes by the damage the program names. A picture with layers or more than
400 commands is drawn whole. Finished frames are still copied whole, once in the
program and once to the screen.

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
that is switched off before the package is removed, and a configuration that
names it by hand gets `greetd` back. A login in text that was told to start
`yore-session` starts another installed desktop then, or a shell, and a login
without a password becomes one with it
(`packaging/arch/yore-desktop.install`). The quotes that are there stay as they
are; a line of a form the script does not know stays whole, and pacman's output
names it. The file from before is kept beside it, those of earlier removals too. `/etc/pam.d/yore` is the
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
passwords are tried, and a dialog says which one opens the keyring now. It is not
started again while its file is broken: its memory is all there is then. What an
earlier fault left only in its memory is written before the change begins; where
that fails, the password is not changed. After Not Now, a
program that needs a password asks for itself. With
`-password optional pam_oo7.so` at the end of `/etc/pam.d/passwd` the keyring's
changes with the login's; a password that root sets for a user never reaches it.

*A save on a full disk empties oo7's file.* oo7 0.7.1 writes a new file and gives
it the old one's name, and does not notice that the write failed: `dump`
(`client/src/file/api/mod.rs`) calls tokio's `write_all`, which only hands the
bytes on, and then `sync_all`, which waits for them and drops their error. The
file has 0 bytes then, or ends early, every program hears that its password is
saved, and only oo7's memory has them all. It does not start again with such a
file. So the desktop looks after the files in `~/.local/share/keyrings/v1`
(`keyring-files.ts`, `keyring-keeper.ts`), whoever had them written:

- After each change it copies a keyring that is whole to `<file>.yore-copy`,
  encrypted as it is and for the user alone; the copy before that stays as
  `<file>.yore-copy-2`. Whole means that every length in the file fits, to its
  last byte, and that no encrypted part is missing, which leaves zeros. The rest
  only the password would tell. Where there is no room for a copy it gives the file
  that second name instead. A keyring without a password, which holds everything in
  the clear, is not copied, and a deleted one's copies go too.
- A broken file gets its copy back, also before oo7 is started at login, and
  a notification says from when it is. The broken one stays beside it as
  `<file>.broken`; before oo7 starts, one with something in it as
  `<file>.broken-1` and so on, since it may be all there is. Where there is no
  copy, oo7 cannot start with such a file: the notification's Start Over sets it
  aside.
- When that was is noted beside it, in time since the computer started, which
  nobody can set: `<file>.yore-put-back`, a link that leads nowhere, for which a
  full disk still has room. So the desktop knows after it has started again, or the
  clock was set, whether the running oo7 has more than the file.
- oo7 still has what was new. The desktop says that passwords are not saved, and
  has oo7 write again once there is room (it sets one password's name to what it
  is). If oo7 ends before that, what was new is lost, and the desktop says so.
- Yore's own programs try the space first, by writing as much as the keyring needs
  and removing it, and look at the file after each change. A new password for the
  keyring is one only when it opens the file.

A copy has the password that the keyring had when it was made. The next one has
the new password; should an older one ever be put back, the question at login asks
for the old password, and offers to change it. When Yore changed the password and
the file opens with it, the copies that have the old one are removed (a
`<file>.broken-1` is not): a `<file>.yore-copy-2` that is there right after that
opens with the new one only. After `passwd` with oo7's module they go with the
next two changes.

*Not covered:* a program hears from oo7 that its password is saved, and only
the desktop's notification says otherwise. The last password of a keyring that was
removed on a full disk is there again after the next login. A keyring that is
locked while something in it is not saved forgets that with the first wrong
password, since oo7 reads its file again then. Yore gives it none of which the
file says that it is wrong; but `pam_oo7` tries the login's password on every
locked keyring, also on one that has another.

*A keyring asks through the desktop*, as `org.gnome.keyring.SystemPrompter`
(`secret-prompter.ts`, the way oo7 and GNOME Keyring ask). The dialog is the
desktop's own (`keyring-dialog.ts`), over every window and with the keyboard;
another program's virtual keyboard does not reach it. One question is up at a
time, those for an administrator's password (`polkit.ts`) included. What is
typed crosses the bus encrypted, and is in no log. A question of the password keyring has no line of its own
about who asks, which the desktop finds out itself: "the password keyring" is the process that
owns `org.freedesktop.secrets` and runs the file a package installed, looked at
again before it gets the answer. The question at login goes the same way: its
passwords are sent to that process's own name on the bus, which no other can
take. Anyone else is named by the path of its
program, and is said not to be the keyring. Which program wanted the password
the keyring does not say, so neither does the dialog. A caller's own words stand
below that, without control or direction characters, cut to a length and in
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
a dark screen. What lights the screen does nothing else. A question from a visitor
(`visitors.ts`) lights it too, for a minute: nobody has been at the computer for
that, so a lock that is due comes, and takes the question with it. A key or a press
from before its picture has been there for a second was meant for the dark, and is
spent like the one that lights it (`isBlind`). Before there is
light, the picture is hidden from everyone who looks from another computer, and
stays so until somebody here has answered. The login screen turns the
screens off after ten minutes too (`linux-greeter/rest.ts`), and never sleeps. Another user's session at the
screens is left alone.

**Keyboards, mice and touchpads** (`sdk/system/input.ts`, `typing.ts`). The
desktop types by the layouts the user chose, or by the login's
(`XKB_DEFAULT_*`: the login screen's, else the computer's, `localectl`, else the
text console's; the login screen starts with those two as well,
`session/login-keyboard`) until they choose; Ctrl+Alt+Space goes to the next, and so does
an xkb `grp:` option. The lock always offers the login's beside the user's. There are two keyboard states, the desktop's own and the one
programs are told of, and `keyboard.rs` changes both at once, with keys held.
A shortcut goes by the key's letter; under a layout without Latin letters, by
the letter the first of the user's layouts that has one gives it, as in GTK and
Qt (`latin-keys.ts`; the desktop works the letters out, and its programs read
them from the settings they share). Super+L locks the screen, unless a panel or
launcher has the keyboard to itself.
libinput does the rest (`display/pointing.rs`), for each device as it comes.

**The sound** (`sdk/platform/native/linux/sound.ts`) is read and set with `pactl`:
outputs, inputs, the programs that play, and the balance, which every change of
the volume keeps. The taskbar's volume is that of the output in use, and its
menu chooses the output, as the Chooser does; Settings ▸ Sound only names it.

**Films** (`sdk/platform/native/video-surfaces.ts`). A `VideoPlayer`, and the
picture of a film's icon, is the system's FFmpeg (`linux/ffmpeg/film.c`): it
decodes in a thread of its own, four pictures ahead, and makes them as large as
they are shown. The renderer has one at a time and is given the next once that
was on the screen. The time is that of the film's sound, which plays as any other
does; where the decoder is too slow for it, pictures are left out. The file itself
is read; a film of the web is put into `/var/tmp` while it is played, 4 GB at most
and no more than half of the room there is, and one that is larger is refused with a
sentence.

What is in a film or a sound may bring its decoder down, so neither the desktop
nor an app decodes the films and sounds of its players, or the film of an icon,
itself. `yore-media` does (`linux/apart.ts`, `linux/ffmpeg/apart.c`), one process
for each. The kernel ends it with the program that started it, however that ends.
The kernel lets it read the file it was given and answer, and open, start or
reach nothing else; it has 2 GB of memory at most, and its pictures come through
a pipe. It does without the graphics card: a driver needs more of the kernel than
it is let have, so a large film takes the processor. The films of a neighbor have
no picture for an icon in any case: nobody asked to see them yet.
`localStorage["yore.media.frameDebug"]="1"` says how many pictures of a film were
shown.

It reads the pictures of other programs, too: theme icons, the icon or the picture
that a notification names, a tray icon's (`linux/pictures-apart.ts`,
`ffmpeg/picture.c`). They come by the dozen, so one process reads them one after
another and ends when none was asked for in two seconds; one that brings it down,
or takes five seconds, is the only one that is missing. A program has four under
way at once at most, and all of them sixteen. It reads PNG, JPEG, WebP,
GIF (the first picture) and BMP, no file larger than 16 MB and no picture larger
than 4096 by 4096, and gives back no more pixels than are shown. Pixels that come
over the bus have the same limit. SVG is still drawn by the desktop's own Skia, in
a worker, up to 1 MB and the same size, and so are the pictures of the user's own
files in Filer and on the desktop.

**Files that may never answer** (`near-files.ts`). A server that is gone, or a
program that serves files and hangs, keeps whoever asks for a file there waiting
in the kernel. The desktop never waits so on its own thread: where another
program names a file (an icon, a launcher, a program's folder), it first looks at
which file system it is on. An icon that is far, as an AppImage's own is, is read
aside within two seconds (`named-icons.ts`), and one that did not come is not
asked for again until its program starts anew. `yore-launch` gives every program
64 file threads, for Bun has as many as there are processors, and that many files
that hang would stop all others. What shows a folder (`listForView`: Filer, the
desktop) waits for no item that does not answer (`late-answers.ts`): it is shown as
it was last seen, or as its folder has it (`isLate`), asked no more while it owes
its answer, and told of as a change once that comes. Everyone else lists with
`list`, which waits for it, and fails when an item cannot be looked at: what is
left out would be taken for deleted by a sync, a copy or a site that is published.
A link that cannot be followed (to nothing, round to itself, to a place that is
closed or behind a server that is gone) is an item like any other, with its
`linkTarget`: the disk did answer (`RealLink.broken`).

Who shows a folder says so when it watches it (`WatchOptions.itemsOnly`), and has
the folder itself watched on the disk (`disk-watches.ts`), not what is below it.
That lasts while the folder is shown: one that is removed is waited for, and
followed again when it is there. The Trash is watched on every volume. When the
system could not tell of every change, or a folder came back, a watcher is told
"lost" and looks at what is there. A listing follows the first change at once and
later ones with a rest between (`in-turns.ts`), and is shown in place, so what is
picked and scrolled to stays; it waits while a name is edited or files are
dragged. Folders of other computers are not watched on the disk: what they do not
answer would hold the app up.

A window whose picture memory is a file on such
a mount can still hold the desktop up; ordinary programs use memory files.

**The taskbar's settings** (`settings-tray.ts`). An icon is there only while it
has something to say: Do Not Disturb is on, there are two keyboard layouts or
more, a program listens to a microphone or uses a camera (it is named). Its menu
is short and ends with its panel in Settings. A program is taken to use a camera
while it has the device open (`camera-use.ts`). Its driver's module is held once for each opening,
which says whether somebody was not found among the processes: that is "A
program", until the camera is free. (A driver built into the kernel says
nothing; then the openings heard without a closing count.) A short use stays
shown for five seconds. Most programs get the picture through PipeWire, which
has the device open for them: `pw-dump` says which they are (`camera-graph.ts`),
by the process the kernel names, or by the app the portal says it let in. A
reader that cannot be told, and a camera PipeWire keeps open for nobody it names,
are "A program" too. The microphone is said to be muted
only when every one that is heard is.

**The camera** in Yore's own apps (`linux/camera.ts`) is read by SDL, over
PipeWire. The camera portal is asked first, as by an app in a sandbox, and keeps
the user's answer for each app; where nothing on the computer asks, the app reads
it as any program may. It takes the camera that was there first.

**Notifications** (`notifications.ts`, `notice-log.ts`, `sdk/system/notices.ts`).
One that is not shown (Do Not Disturb, or a program that is off) is closed as
expired, so that a program that waits goes on. The last fifty are kept in memory
and given to Settings over `computer.yore.Desktop`; one marked `transient` is not
kept. A critical one breaks through Do Not Disturb. The desktop's own (a battery
running out) do not pass here and are always shown. Above the text stands who
sent it, with the icon of the installed program its desktop entry names, else the
one the notification names. A picture that comes with it (`image-data`,
`image-path`, or a file as its icon where the program is known) stands beside the
text (`notice-pictures.ts`). A file that may never answer is not waited for: the
notification shows, and the picture joins it if it comes within two seconds.

**What plays** (`players.ts`, `playing-tray.ts`). The programs that say what they
play (MPRIS: browsers, music and video players) share one tray icon, with the
title, Pause or Play, Next, Previous and the program's window. It and the
keyboard's play keys are for the same player: of those that play the one that
began last, else the one heard last. It is there once something has played and
goes when the player stops or ends. Yore's own apps are left out, since they show
in the tray themselves what they play.

**Printing** (`sdk/platform/printing.ts`, `sdk/platform/native/linux/cups/`) is
CUPS's: Yore speaks IPP to its socket and hears what changed over D-Bus. Printers
are found by Avahi, those with a driver of their own included, which are shown and cannot be
added. One that the user adds is not a queue of the computer's, which would need
an administrator: it is kept in `~/.config/yore/printers.json`, and CUPS makes a
queue for it at each use, as it does for any printer other programs find. The
default is CUPS's own for a user (`~/.cups/lpoptions`), so other programs go by
it. What was last chosen with a printer (paper, two-sided, color) is kept with it.
The queues an administrator made are there too and cannot be removed. A printer
is kept with the number it announces (its `UUID`). Another one that has the same
name, on another network for instance, is not printed on: the Print dialog says
that it is another one, and the Chooser can add it, too. That tells apart what has
one name by chance, and is no proof: a number can be copied. A queue of the
computer's has no number here; what it leads to is for CUPS to say.

CUPS is started by who prints and ends when it is idle. The desktop follows it
only while systemd says that it runs (`running.ts`), so watching never starts it.
A printer icon is in the tray while something prints or is stuck
(`print-tray.ts`) and leads to the **Print Queue**
(`linux-programs/printing/`), where a job is cancelled. What CUPS gave up is told
as a notification, for it is in no queue any more.

Every program's Print opens one dialog (`linux-programs/printing/print-dialog.ts`).
A Yore app has it as a sheet on its window with its pages beside it
(`linux-app/print.ts`): they are laid out once for each paper, and only those
chosen are drawn into the PDF. **Save as PDF…** stands among the printers. Other
programs come through the portal (`print-portal.ts`), and the dialog is then a
program of its own, `yore-print-dialog`, as the file picker is. Most ask first
(`PreparePrint`), get the paper and the pages chosen, make a PDF of that and hand
it over with the number they were given, which is good for one document of that
program. One that hands over a PDF without asking is asked about then: its pages
are made, so there is no orientation to choose, and CUPS takes out those chosen
and fits them on the paper. The document comes as
an open file over D-Bus. Bun's sockets drop those, so the portal's connection
goes through the native library (`dbus/files.ts`, `yore-native/src/linux/bus.rs`).
The portal is part of the desktop's process, so what programs hand over is bounded:
eight dialogs and files are open at once, a document is read only after the user
has said yes, and one after the other, so that one of them at most is in memory. A
file belongs to what reads it until the read has ended, also when the program has
taken the request back. What the user has said yes to is printed even then. CUPS has
a minute, and a second for each megabyte, to take a document.

**What is nearby** (`sdk/system/nearby.ts`). Networks, headphones and speakers,
keyboards and mice, and printers are one model: kinds, the things found of each, and what can be
done with one (connect, answer, cancel, disconnect, forget). It stands on
NetworkManager, BlueZ and CUPS (`network-manager.ts`, `bluez.ts`), and a kind the
computer cannot have is not listed. Pairing questions come to an agent of our own
(`org.bluez.Agent1`), which answers only for a device the user is connecting. A
device that offers to type and calls itself something else (headphones) is
trusted only once the user has said so. The **Chooser**
(`linux-programs/chooser/`) shows the model and does none of the work;
`chooser:wifi`, `chooser:sound`, `chooser:input`, `chooser:printer` and
`chooser:computer` open it at a kind, as the tray's menus do. A Wi-Fi network is joined and left only there: Settings ▸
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
login screen is Yore's again, with one try. No monitor is no fault: the login in
text is there until one comes, then Yore's. Ctrl+Alt+Backspace gives the login in
text at once. PAM's questions are asked one after another, as greetd passes them
on. Only who was let in is remembered, and it is light or dark as their desktop
was: a session leaves that word in a file of its user's in `/var/lib/yore-looks`
(`login-look.ts`). It is installed and not switched on (`yore-login-screen`,
below).

**From the login to the desktop** the login's last picture stays on the display
(`ys_display_stay`), and a desktop leaves what it finds there until its own first
frame. It starts from a dark display only where a screen is to be lit another way
than it is, where another program's plane lies over it, or where the hardware
refuses that first frame.

Two things would show the empty console in between (`display/leaving.rs`). A
console that turns from pictures to text comes over whatever is on the screens,
and both logind and greetd turn it. So the login does it itself, while the display
is still its own, and shows its picture over it again: the console is there for a
frame or two. The kernel also shows it when nobody has the graphics card open any
more. So a `sleep` of 15 seconds has the card as its input, which outlives the
login; a desktop opens the card long before that. The console is back after it
where the session shows nothing at all, and before that where `yore-session` has
to ask something on it: it has logind turn the console once more (`show_console`).

**The start-up picture** is a theme of plymouth (`scripts/native/linux/start-up/`):
the ground of the Log On screen and its window, rolled up to the banner, from the
first moment there is a display. The marks at both edges fill as the start goes
on; the window unrolls for the password of a disk and for how far a disk check
is. Its pictures are drawn from the login screen itself (`draw.ts`), at the
scales a login has by itself. It is installed and not switched on
(`yore-start-up`, below).

**Computers** in the Chooser are those YoreNet finds and those of this network that
share folders. `yore-netd` (`linux-netd/computers.ts`) puts together, by the key,
whose folders, site, screen and shell there are, and says so on the bus
(`sdk/platform/computers.ts`); only what a computer that proved its key offers is
offered. Whose screen can be seen is asked only while the window shows them. The
others come from Avahi, as in Filer's Connect to File Server…. A computer's
name is its own choice, so each shows the start of its key, and one with the name of a
computer the user always lets in, and another key, says so in red. The Chooser opens
nothing itself: a folder opens in Filer, a site in Surf, a screen in Porthole, a
shell in Terminal.

**The web site and the shell** (Settings ▸ YoreNet) are `yore-netd`'s too, each
with a switch, both off at first, whatever apps run. (`linux-netd/sharing.ts`)
- The site is for everybody on YoreNet. Its scripts run in a worker with a limit on
  time and memory (`pages.ts`), and a visitor has a few requests at a time.
- A shell (`remote-shell.ts`, `shells.ts`) is the user's own, on a terminal device
  and in a scope of its own (`systemd-run`), held while the network is slower than
  it writes. It goes by the rules of the desktop's visitors below: the user is asked,
  sees who has one and can end it, and there is none while the desktop is locked.
  Telnet and SSH of the virtual network are not served.
- The tray says what is shared and who came for files or the site in the last half
  minute, and has the four switches (`shell/tray/sharing-icon.ts`, as in YoreOS).
  Whoever sees the desktop or has a shell has an icon of their own (`visitors.ts`).

**After logging out** `yore-netd` ends, unless the user has sync and the web site go
on (Settings ▸ YoreNet ▸ Status; off at first). Then systemd keeps the user's services
(`loginctl enable-linger`) and runs it as `yore-netd-away.service`, also from when the
computer starts: with `--away` it is known by its name, but has no neighbors' folders,
shares no file, and gives nobody the desktop or a shell. The next login takes over from
it. All other services of the user stay as well, which is systemd's way (Settings says
so); `yore-session` ends the keyring, which would stay open in memory, however the
login ends. Of two logins of one user, the last to end does that. The services have one
`WAYLAND_DISPLAY` for both, that of the login which began last; when a login ends, the
desktop of the other one says its own again. A home folder that is
locked until the user logs in has nothing to serve before.

`yore-netd` itself asks logind whether the user is there, at its start and from
then on (`user-presence.ts`, `dutyOf` in `linux-netd/daemon.ts`): the bus may start it
for whoever asks, and a login that was killed ends no service where the services stay.
Whoever has a session at a seat of the computer is there; a login over SSH is not, as
nothing tells a person's from a script's, and cron is not.
With nobody logged in it is what `--away` is, or ends where nothing is to go on; when
logind does not say, it gives nobody folders, the desktop or a shell. When the user goes
it takes those away at once and then starts again, within 15 seconds whatever hangs.
(`sdk/platform/native/linux/yorenet-away.ts`)

**Remote Desktop** (Settings ▸ YoreNet) shows this desktop to another Yore, in its
Porthole, and lets it be used from there once the user agrees. Two processes do it:
- `yore-netd` (`linux-netd/remote-desktop.ts`) has the network, the peer's proof, the
  switch and who is always let in, and encodes the pictures. Off, it is not in the
  room at all. `computer.yore.RemoteDesktop` is how Settings reads and changes it;
  nothing that gives more is taken while somebody uses the desktop from afar.
- The desktop gives the picture and takes the input over a socket of its own
  (`visit.sock`, `visit-port.ts`), which it opens to nobody but the installed
  `yore-netd`. It asks the user (`visit-question.ts`: one question at a time, with
  the peer's name and short key; Enter does not agree), has the tray icon, and
  feeds a visitor's keys and pointer in where a keyboard's come in
  (`remote-input.ts`), so the lock and the shortcuts hold for them too.

A key, press or wheel at the computer itself takes the desktop back at once.
Locking, the screen saver and logging off end a visit. While the desktop asks for a
password or shows one, a visitor sees neither it nor anything else and can only
cancel the question (`visitor-gate.ts`); a password field in another program's
window is not known from any other. Whoever is sent away is asked about the next
time, "Always Allow" or not. A visitor sees the main monitor. Only what the renderer
says has changed is read back, sent and compared (`ScreenPixels.track`), and a
desktop larger than the protocol takes (4096 pixels a side, 8 megapixels) is made
smaller. While a visitor moves the pointer it is green.

The clipboard goes along only while a visitor may use the desktop, is there and
nothing is hidden from them: what is copied here goes to them, what they copy comes
here, as text (`visit-port.ts`, `clipboard.ts`). A text a program marks as a password
stays here. It is off until switched on in Settings.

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

**Windows a program places.** A program may say where its windows are relative to
one another, and hears where the user moves them, with `xx-zones`
(wayland-protocols, `experimental/xx-zones`; `server/zones.rs`, and `zone` in
`clients.ts`). An emulator needs it: the program in it goes by where its windows
are. The zone is the room windows have, beside the taskbar; a program sees only
its own windows in it, and none goes where the user could not get hold of it.

**Which new window comes to the front.** One of the program that has the
keyboard; the first one of a program the user just started, if they pressed
nothing since; and the next one of a program whose active window just closed:
one the user pressed in last or closed, or one that showed itself while the
program started and that they left alone. That holds for five seconds and one
window, and ends with a key or a press. Any other window waits to be picked.

**Popups and panels.** A Yore app's menus, popovers and tooltips are popup
windows of the window they were opened from. So is what an `Overlay` with a
backdrop holds (Quick Look): there is no desktop in an app's window to cover,
so its panel is a window of its own over the middle of the one it was opened
from, as large as it needs, with its shadow drawn in it and nothing dimmed. Its
keys are that window's. A press in that window, or another window coming to the
front, dismisses it as a press on the backdrop does.

A window's menus, popovers and tooltips end where the taskbar or another
program's panel begins, whichever edge it is on. The desktop knows that place and
the program does not. It gives each popup (`place-popup`) the free part of the
monitor it is opened on, and the compositor moves the popup into it. A popup that
is longer than that has to scroll, so a Yore app asks for the room there is
(`PopupRoom`, `RoomChanged` on `computer.yore.Desktop`). All monitors are one
output to a program, so the answer is what is free on the smallest. It limits how
large a popup is, never where it opens. An app hears where its popup was put, and
a submenu opens beside its row there. A full-screen
window covers the taskbar, and its menus may too. The taskbar's own menus are the
desktop's and lie over it: `floatingArea` (`sdk/gui/internal/floating-layer.ts`)
has the same rule for everything the desktop, or Yore in a browser, draws itself.

With several monitors, what the desktop puts in the middle of everything goes to
the middle of one of them (`followScreen` in `sdk/platform/screens.ts`): Quick
Look, the window switcher and the list of keys to the one with the window the user
is in, or to the main one from the bare desktop; Run, the start-up picture's bar
and the crash screen's report to the main one. What dims or covers the desktop
still does so on all of them.

Each monitor has its own background, whole and at its size: a picture is fitted to
each (`shell/desktop/blueprint.ts`), and the darkening at the edges goes round each
(`vignette.ts`). A wallpaper or a saver of Yore's runs once for each monitor
(`shell/platforms/linux-desktop/visuals.ts`), a process each. It knows of no other
monitor: what stands on the desktop and the pointer come to it in its own places,
and only when they are there. It hears the keys of the bare desktop where the
pointer is. One that ends, on any monitor, ends on all. Monitors that show the same
have one.

What an app shows over the whole screen (Slide's Present, a film's Full Screen,
Amp's picture, a web page's own full screen) is a layer in its window
(`sdk/gui/internal/full-screen.ts`). The window asks the desktop to cover its
monitor for as long as such a layer is up (`reconcileFullScreen` in
`native-window-host.ts`). Under the layer the window's own frame keeps its place
and size, so nothing of the app is laid out anew and what is saved of the window
stays right. Menus and panels that were open before are hidden meanwhile. Escape is
the desktop's side of it: a web page cannot keep it, and a page that fills the
screen says for five seconds whose it is.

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
(`~/.cache/thumbnails`) is neither read nor written. A neighbor's file is not read
for its icon: its owner's computer makes the picture, which `yore-netd` asks for
(`linux-app/neighbor-pictures.ts`), and other programs, which know those files only
as files, have none.

A drag to another program hands on paths (`dragPaths`), so nothing is read
when one is prepared. One that comes over a window is asked for its files at
once (`client-drag.cc`), and a drop waits up to 10 seconds for them without
holding the app: SDL would give up after 14 ms, and never hears a drag from
another window of the same app. They go to what they were let go on (event 43,
`holdFileDrop`), whatever is under the pointer when they come. A folder's view is
told by its folder (`FileDropTarget.into`), so it may have been drawn anew by then;
when that is gone or shows another folder, nothing is moved and the app says so.
Event 43 and the drop's end have the same number, and a drop that waits holds up
no other. SDL tells of the end of every drag that it takes, of text too, and
`client-drag.cc` keeps one entry for each, so that the two are never mixed up.

**Web pages.** Surf's tabs and every app's `WebView` are WPE WebKit, drawn in
the app's own window. `libyore-web.so` (`webkit/web.c` in
`sdk/platform/native/linux/`) runs it on a thread of its own and hands each
picture on as a DMA-BUF, or as memory where there is no GPU; `sdk/lib/webkit/`
is Surf's engine session and the WebView over it. Neither is loaded before an
app shows its first page. `libyore-web-process.so` (`process.c`) is loaded into
WebKit's page processes and tells what only they know: whose a document is, the
links to Yore's own pages that the user presses, and the page's console.

- *Shut in.* Pages run in WebKit's sandbox (`bwrap`, `xdg-dbus-proxy`), which
  needs unprivileged user namespaces. Without them a page says so and nothing is
  shown: the sandbox is never turned off. A WebView's own `sandbox({…})` is
  enforced on top of that, and an app never sees more of a page than the
  browser's `WebView` would show it.
- *Held back.* A document whose pictures wait for the user, or whose program may
  not use the network yet, asks for nothing. WebKit looks at no policy that is
  written in a page or sent with it once the app gives one for the page, so what
  holds a document back is in the one it gives, beside the sandbox's
  (`pagePolicy`). Such a page is offline as well: its connections lead nowhere,
  whatever WebKit makes of the policy. When the user presses Show Pictures the
  document gets a page of its own. For the same reason a web page shown by its
  address in a WebView with a sandbox does not have the policy its own server
  sends.
- *Kept.* Surf's cookies and site data are in its folder of the apps' data
  (`Web`), its cache in `~/.cache/yore/surf/web`. What a WebView keeps is its
  own and goes with it.
- *A WebView's content stays.* No link, form, script, refresh or frame in it
  takes it elsewhere, only its app does (`on_policy` in `web.c`). WebKit does
  not say whether a page or a frame in it is about to go, so an address that the
  content goes to by itself is asked for, and its answer never shown. That holds
  for a page of the web in one, too: one that sends its visitors on by a script
  or a refresh stays, where a browser's frame would follow.
  A link to a place in the content itself scrolls there, unless the page answers
  the press.
- *YoreNet's sites.* `yore://` and the system's pages are schemes the app
  answers (`addresses.ts`); a site is its key, so its storage stays its own
  under any name. A page of the web gets nothing of a site and leads to one only
  by a link the user presses: anything else would tell the site who visits that
  page. Surf browses YoreNet itself and serves nobody: the user's own site comes
  from `yore-netd`, as it does for everybody else. A page that cannot be made is
  answered with an error, never with its source.
- *This computer's files.* Only a page the user opened as a file gets any: those
  in its folder and below, and elsewhere folders (which show a page in them) and
  what pages are made of (`mayReadFile`), but nothing hidden. A link the user
  presses in it opens any file, as a page of its own. One it goes to by itself
  has the rights of the first, after Reload and Back too. A page shows its files,
  but its scripts read none of them, not even one beside it. That is WebKit's own
  rule, so the policy the gateway gives such a page for Gecko is left out here.
  The user's own site has a host to itself (`yore-file://site/`, every other file
  is at `yore-file://local/`), as in the gateway: what its pages keep
  (`localStorage`) no other file's page has, and only they post to it. Their
  scripts read what is in the site and nothing else here (`answerFile`). All
  other files' pages share what they keep.
- *Downloads.* One goes where the user says, over no file they did not agree to
  replace. One that replaces is made beside the file, as `name.part`, and takes
  its place when it is complete; the old file goes to the Trash. Closing the app
  leaves nothing of a download that is not complete (`yore_web_end`).
- *Scripts in pages* (`<?wren ?>`) run on no platform in a page outside the
  user's own site: any other opens as it is, a download as well.
- *Left to WebKit's sandbox.* The app holds a request against where it or the
  user sent the page (`refused` in `addresses.ts`, `Page.been` in `web.c`), not
  against what the page's process says. A process that a page has taken over
  still knows some things nobody else does. For two seconds after the user
  clicks in the page, or presses Enter, it can say that this was on a link: to
  any site, or in a local page to any file, which it then reads. A site's can
  pass for another site's. A local page's gets the files above without the page
  having named them.
- *Size.* `wpewebkit` is about 155 MB and a dependency of the one package. So is
  `gst-plugins-good`: WebKit ends a page that plays where that is missing. Asked
  before the first page (`webkit/media.ts`), the app then turns players off, and a
  film's place says that it can't play.
  `gst-libav` is optional, for more kinds of video.

`yore.webkit.pageDebug` logs what a page tells (`[webkit]`).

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
folder comes with it (`programs.ts`, `follow`). Each starts in its own sandbox, by
the command its file names. A right-click on one in the Start menu has Uninstall…,
which says for whom it is installed and how much it kept, and leaves that unless its
box is ticked (`uninstall.ts`, `flatpak.ts`). There is no store: programs are
installed with `flatpak install`.

**Date & Time** (`settings-clock`) asks systemd-timedated for the zone and the clock,
which asks polkit, so Yore's own password dialog. The desktop tells every program of a
new zone (`formats.ts`), so an open one goes on in it. Dates, times and numbers are
written as `LC_TIME` says (`format-locale.ts`), with 12 or 24 hours of the user's own
choice (`sdk/system/time-format.ts`).

**Language** (`settings-language`) sets the computer's language and formats with
systemd-localed. A language the C library has not made yet is made by localed, where
`locale-gen` is there. `yore-session` reads them at the login; until then nothing
changes, and the panel says so. Yore itself speaks English.

**Users** (`settings-users`) lists the people in `/etc/passwd`. What needs root is
`yore-users`, one shell script that `pkexec` starts after polkit's question, the same
on every distribution; it repeats each check of the panel, since it is what could do
harm. Never removed are the one who asks, one who is logged in and the last
administrator. A removed user's folder is renamed `<name>.removed` and closed to all
but root, unless Delete was ticked; how many files there are is said before. Where
AccountsService runs it is told of a picture, so other login screens show it.

### Windows programs

Berrrywine here is a program of its own, with the app's id
(`shell/platforms/linux-programs/berrrywine/`): the system's Wine runs the
programs. The catalog, the question before a program starts and what it is asked
about are the app's (`apps/berrrywine/`).

**Places.** Each program has a drive C: and a registry of its own, in
`~/.local/share/yore/berrrywine/Windows/places/<id>`. Making one takes Wine the
better part of a minute and 800 MB, so it is made once (`base-…`, by the version of
Wine) and every place is an overlay of its changes over that. One wineserver may
serve a prefix, and an overlay is one sandbox's: a second program of a running
place is written to a named pipe, and the script beside the first starts it
(`wine.ts`).

**What it may have** is decided before it starts, and is one of two:

- *Run*: bubblewrap, with its place and its folder and nothing else. No network, no
  sound (the microphone cannot be shut off alone), no D-Bus, no X11, a list of
  system calls, and a connection to the compositor that is kept apart (below). A
  program that lies among other files is shown itself and its libraries, read
  only; what it writes goes to a folder of the place.
- *Run with My Files*: no sandbox. It can do what the user can. Bubblewrap only lays
  its drive C: together.

Programs that may do different things do not run from the same folder at the
same time: one could change what the other loads.

**What an installer leaves** in Wine's Start menu becomes `.desktop` files with the
pictures of the programs, once everything in the place has ended (`menu.ts`).
Wine's own `winemenubuilder` is off. Wine's own `.desktop` file, which would open
a program with all of the user's files and no question, is offered for none of
its types (`insteadOf` in the manifest, `yore-mimeapps.list`). Arch's `wine` also
registers `.exe` with the kernel (`binfmt_misc`), so a terminal starts one like
any other program, without the question. That stays: whoever types it there could
type `wine` as well. Everything Yore opens itself (Filer, the Start menu, `xdg-open`,
an attachment, a drop) goes through Berrrywine, and so the question.

**Which Wine.** On Intel and AMD, Arch's `wine`. Arch Linux ARM has none:
`packaging/arch/wine` and `wine-fex` build `yore-wine` and `yore-wine-fex`
(`build-wine.sh`), which run Wine's side in ARM code and have FEX translate the
program's. They are optional packages, asked for when the first program starts.
16-bit programs need a processor mode ARM has not: there they open in
`berrrywine-classic`, Yore's own engine as it is in the browser.

### File servers

Filer's **Connect to File Server…** makes a folder of another computer one of
this computer, for every program: `smb://` (Windows, Samba, a NAS), `sftp://`
(anything with SSH) and `https://` (WebDAV). It lists the servers that say they
are there (Avahi) and takes an address. The folder is
`$XDG_RUNTIME_DIR/yore/servers/<name>`, stands in Places with an Eject button,
and keeps its place there when it is not connected: nothing is connected before
it is opened. A password goes to the keyring only when that is ticked, in the
form in which GNOME's and KDE's programs keep theirs.

`yore-mounts` serves them (`linux-mounts/`), started by the bus with the first
one, and ended a minute after the last. It is a process of its own because
whoever works in such a folder waits for whoever serves it. The FUSE part is
ours (`sdk/platform/native/linux/fuse/`): `reader.c` reads each mount's requests
on a thread of its own, `files.ts` answers them.

- **A server that is gone holds up nothing.** A question has ten seconds, then the
  program gets an error, and the next ones get theirs at once for three seconds.
  Places says that it is not there. No thumbnails are made in such a folder and
  the tree does not look into it.
- **What a server says is a stranger's word.** A name with a slash or a NUL is not
  shown, a link is followed only inside its own folder, and the mount is `nosuid`,
  `nodev`, `noexec` and this user's alone.
- **A write that fails is heard at the write**, for a write is answered once the
  server has it. WebDAV cannot do that: it takes whole files only, so a file that
  is written to is one of this computer (`~/.cache/yore/sending`) until its program
  closes it or syncs it, and that is where a failure is heard. One that was not
  taken is kept in Downloads, with a notice; one that was still open when Yore or
  the computer stopped is, too, with the next login (`yore-unsent.service`). Yore
  sends neither again by itself. Places shows a server that is being let go until
  all that was open is sent. Yore's own programs do not hear what closing a
  file says, so a save syncs, and a copy looks whether all of it arrived before
  the original goes. Two programs that write to one file
  there at once have the same copy; another computer that does is overwritten.
- **Nothing goes that was not seen to be meant.** A WebDAV server deletes a folder
  with all that is in it, so Yore asks for it only when the server's answer was read
  to its end and names nothing but the folder itself; whatever else it says counts
  as "not empty". A file that came here in part is never sent back.
- After a lost connection a file that is read goes on, if it is still the same one.
  One that is written to does not, and its program is told. On a web folder it does,
  as it is a file of this computer until then: closing or syncing it says whether
  the server took all of it.

SMB is version 2 and 3 with every answer's signature checked, and encrypted where
the server or the share wants that (3.1.1 with AES-128-GCM, which Windows 10,
Samba and macOS have). An older server is asked again, signed, how the connection
began, so that nobody between can talk both down to a version without encryption.
A guest has no password that a signature could be made with: whoever is between
can read and change what a guest sees. A server that wants another encryption, or
offers no more than SMB 1, is refused with a sentence that says so. SFTP is spoken over the computer's own `ssh`, so the user's keys, agent,
`~/.ssh/config` and `known_hosts` count; a server nobody here was on is asked about
with its key's fingerprint. A password is given to `ssh` through a pipe, never as
an argument, and only for the user and server that were named: one on the way there
(`ProxyJump`) that asks for a password, or that nobody here was on, is refused.
WebDAV checks the certificate, and no password is asked for or sent over plain
`http`. An SMB server is given no password, but an answer made with it, at which
one that is not who it says can guess; a long password is safe from that. NFS
folders are those an administrator mounted.

**Phones and cameras** on a USB cable stand in Places while they are plugged in,
and are a folder once opened. They speak PTP, or its larger sister MTP, which
`mtp-client.ts` does over `usb/bulk.c`; no libmtp is needed. udev tells of a new
one (`70-yore-devices.rules` starts `yore-devices.service`, which calls
`LookForDevices`), the kernel's file for it goes when it is unplugged.

- An Android phone shows nothing until it is unlocked and its USB setting is
  "File transfer"; Yore says so. An iPhone shows its photos, once it was told to
  trust the computer.
- Files are copied off it and on to it. **What was on it already is not changed,
  renamed or deleted**, only what this connection put there. A file goes on to it
  when its program closes it, and one sent again takes the first one's place only
  once it is there whole.
- Phones that call their interface by a maker's own class (before Android 8) are
  found, but no rule of ours lets a user at them: the `libmtp` package has the
  list.

### Machines

The app has the gallery it has elsewhere, but its PCs, ARM and RISC-V machines
run in the system's QEMU (`sdk/platform/native/linux/qemu/`), with KVM where the
guest's processor is the computer's. Windows 95, 98 and ME are always emulated: a
processor of today is too fast for them. The small Macs run in their WebAssembly
emulators.
QEMU's packages are optional; without them the app says which to install.

- **One QEMU, one sandbox.** A machine may run anything, so each has a QEMU of its
  own inside `bubblewrap`: it sees `/usr`, the machine's folder and the images it
  starts from, none of the user's other files, no session bus and no network but its
  port. QEMU's own `-sandbox` forbids it to start programs or gain rights. A disc
  put in while it runs is handed over open, not by name.
- **Picture, keys and sound** go over QEMU's D-Bus display, on socket pairs made
  for this QEMU (`machine.ts`), not on the session's bus. The picture is memory QEMU
  shares; a thread of the app's (`wire-worker.ts`) answers its calls, for QEMU stands
  still until it has the answer. From inside the sandbox QEMU cannot see who is at the other end, so
  each side is let in by a key in the machine's folder.
- **The network** is a bridge, `yore-machines`, which NetworkManager makes, with
  addresses and the way out by it (`dnsmasq`), and one port for each machine. All of
  it is tied to the app's connection to the bus and is gone with the last machine, or
  with the app. The machines get out to other networks, but not at what
  listens on this computer: a guard (`yore-machines.service`, nftables), which udev
  and systemd start with the bridge, lets through an address (DHCP), names (DNS), a
  ping and shared folders, and drops what says it is from elsewhere. Between two
  machines of the user's own nothing is checked. Without NetworkManager, `dnsmasq`,
  `nftables` or the guard a machine has no network, and its lamp says why: QEMU's
  own would reach everything here, what listens for this computer alone included.
  Basilisk II's Mac has a port on it too (`plug.ts`), and sends only as itself.
  Yore's virtual network is not used.
- **Files.** Everything is in `~/.local/share/yore/apps/machines`: the images, which
  are only read, and for each machine `disks/hda` (qcow2, what it changed) and
  `snapshot` (its memory, after Power Off). A snapshot is removed once the machine runs from it, not
  before; the disk goes on from there, and the two would not fit any more. Disks and
  snapshots of the WebAssembly emulators cannot be read; the app says so and leaves
  them.

### Shared folders

Settings ▸ YoreNet ▸ File Sharing lists the folders this computer shares. Neighbors
get them over YoreNet.

Neighbors also get small pictures of the files in them. `yore-netd` draws none
itself: each is drawn by a process of its own (`yore-netd draw`,
`linux-netd/drawer.ts`), which is given the file's bytes and has nothing else, no
file, no network and no other process (bubblewrap), and is ended after 15 seconds.
Not of films, and of no picture or PDF over 20 MB. Where no such sandbox can be
started, neighbors hear that this computer makes none, and it is tried again
after five minutes. A file that breaks its process has no picture until it changes,
as one that takes too long.

Two switches give the same folders to others, over SMB, from Yore's own server
(`yore-share`, no Samba):

- **Computers on this network** (Windows, macOS, Linux): SMB 2.0.2 to 3.1.1, never
  SMB1. Nobody is a guest: there is one name and one password, chosen there, of
  8 letters or more, and not the login's. Yore keeps its NT hash, which is as good
  as the password for this server and for nothing else, in
  `~/.config/yore/file-sharing.json` (only the user reads it). Every message is
  signed; with SMB 3.1.1 (Windows 10 and newer, macOS, Linux) it is also encrypted
  (AES-128-GCM). Only computers in a private network or one this computer is in
  are heard. Five wrong passwords end a connection, 20 from one address or 300
  from all within 10 minutes turn new tries away. Who has not said the password
  after 30 seconds is hung up on. There are at most 32 such connections, 8 of them
  from one address, and at most 64 and 16 together with those who are in; who was in
  during the last 7 days still finds room for 16 more. A connection is not read
  while the longest message it may send waits already: 68 KB before the password,
  a megabyte after it.
- **Machines on this computer**: on `yore-machines` alone, without a password, SMB1
  too, on ports 445 and 139, with the names and announcements old Windows looks for
  (137 and 138), so it is in their Network Neighborhood.

- **Old Macs** know neither: a small Mac in Machines finds the folders shared with
  machines in its Chooser, under AppleShare (`shell/platforms/linux-share/old-macs.ts`).
  That server is AfterTalk, the one Yore has elsewhere, in a thread of the Machines
  app with a port on `yore-machines` of its own, and only while such a Mac runs. A
  file's resource fork, type and creator are in `._<name>` beside it, as macOS
  writes them. What a Mac deletes goes in the Trash, for many of its programs save by
  deleting the old file; where a disk has no Trash, the Mac is refused. What a Mac
  writes to a file it keeps open is in the file soon after. What the file held before
  is beside it meanwhile, in a folder `.yore-write-macs-…`, and goes once the Mac
  closes the file. If the Mac empties the file and closes it, never closes it, or
  the power goes, the old file goes in the Trash, or back in its place when the new
  one was cut short and is empty; the app's log says so. (On a disk that takes no
  Trash it stays, in `.yore-write-old-…`, and the user is told.) Quitting Machines
  waits until all of it is stored.

**Others may change it** at a folder lets all change what is in it; without it they
only look. Links are neither shown nor followed. Files whose names begin with a dot
are hidden files for the network and not there for machines.

**A disk that does not answer** (a network share whose server is gone, a broken USB
stick) stops only the folders on it. Whoever asks for something there gets an error
after 20 seconds, 60 while something is being stored, and after 2 while it stays that
way. In one folder at most eight things are under way (`folder-calls.ts`), so there
are threads left for the others. What was given up can still end later: until it
has, nothing else is changed in that folder, so an old write never lands on a newer
one. The servers for machines and old Macs in the Machines app do the work on one
folder in order (`folder-queues.ts`); when they stop, the user is told of each file
that a disk did not take. Quitting Machines may have to wait for that: after five
seconds a window says which file is still being saved, and its button, Quit Without
Saving, ends the wait (`quit-wait.ts`). One thing can still stop `yore-share` as a
whole: a disk that dies in the very moment of a rename there, which the runtime
can't do beside its other work.

How it runs: systemd holds the ports (`yore-share@<uid>.socket`,
`yore-share-machines@<uid>.socket`, enabled by the switches, for which polkit asks
an administrator) and starts `yore-share` as the user when somebody comes; it has no
capabilities, and leaves after 10 minutes with nobody there. The first is there
while the user is logged in, the second while the machines' network is. What to
share it reads in `$XDG_RUNTIME_DIR/yore/sharing.json`, which `yore-netd` writes. One
user of a computer can have each switch on.

A firewall has to let it through: with firewalld, `firewall-cmd --add-service=samba`
in the network's zone, and in `nm-shared` for machines. Not there: notice of changes
(an open Explorer window shows them after F5), waiting for a lock, encryption with
SMB 3.0, and being found by itself in Windows' Network or the Finder's sidebar
(type `\\<address>` or `smb://<address>`). For old Macs: Finder comments and icons
are kept only while the server runs, a Mac's own shared folders are not in Filer,
and a Mac in QEMU finds none.

### Looking inside files

Filer's Find knows names. With **Look inside files, too** it also finds a file by
the words in it: by their beginnings, all of them, the newest file first. It is
off until the user says yes, at the first Find that asks for it. Settings ▸
Security ▸ File History switches it off again, which deletes what was kept.

`yore-search` (`linux-search/`) keeps the words (`~/.cache/yore/search/words.db`,
SQLite's FTS5): which words are in which file, not the text and not where. To show
a line of a file that was found, the file is read once more.

- **What is read:** the home folder. Never hidden folders, `~/Library`,
  `node_modules` and the like, folders with a `CACHEDIR.TAG`, another disk or
  server that is mounted in it, key stores, and any text with a private key in it.
  Links are not followed, also not by a folder that became one later.
- **Of what kinds:** plain text of any name, HTML and XML, Word, Excel,
  PowerPoint, OpenDocument, EPUB, and PDF (Yore's own PDFium). At most a million
  characters of a file, and no document over 64 MB. Not: pictures of text, the old
  `.doc`. A word in the middle of a longer one is not found, so Chinese and
  Japanese, which write none apart, are found only from the beginning of a phrase.
- **When:** `yore-search-look.timer` looks for changes each half hour, and so does
  a Find, but not on battery. It reads the newest first, takes at most half of one processor, and waits
  on battery and while programs have to wait for a processor
  (`/proc/pressure/cpu`). It ends when there is nothing to do.
- **Files are strangers.** `yore-search` opens each file, after it looked that it
  may be read, and gives its name and its bytes to a process of its own
  (`yore-search read`), which takes the words out. That one is shut in by
  `yore-keep`, as Butler's models are: it can open no file of the user's, write
  none, and call nobody, on this computer or another. It is ended when a file takes
  over 20 seconds, or when it says more than a file may have words; what it writes
  as an error is not kept, since it may be what is in a file. Only Yore's own
  programs may look for words, or switch it on and off. On a kernel without Landlock it does not start: Look inside
  files cannot be switched on there, and says why. Where it was on already, the list
  stays, and Find and Settings say that new and changed files cannot be read.
- **What is gone** is no longer found at once. Its words are erased from the disk
  within a day of use on mains, since the whole list is written anew for that
  (`PRAGMA secure_delete`, and FTS5's `merge`: FTS5's own `secure-delete` does
  nothing for a list that keeps no text). Switched off, the whole list is deleted,
  and switched on again it begins from nothing.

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
- **What gets none:** files of 64 MB or more; keys and certificates' files (a `.key`
  that is a ZIP or a folder is a Keynote presentation and gets some), private
  keys by their first line, what programs and browsers keep passwords in, keyrings
  and the stores of password managers (`kept-paths.ts`); volumes that say no birth
  time; volumes other than the home's that are encrypted, can be taken away or are
  on another computer, and folders encrypted with another key than the store's
  folder (`sdk/platform/native/linux/foreign-volume.ts`). A file that comes to be
  one of these keeps the versions it has. Only a version that is itself a private
  key goes, unless it has a name.
- **Deleting.** Deleting a file for good, or emptying the Trash, deletes its
  versions at once, and the store gives the space back, overwritten. Of a file
  that another program certainly deleted (Yore held it open) the versions
  without a name go a month after that was found, if Yore ran on three later days
  too (a clock may jump); of one that is only not found, none. Right before that
  the file is looked for once more: by its inode at each path known for it, and in
  the folder it was in by date and size and by what its last version holds. If it
  may be there, or cannot be looked for (the folder is gone too, a disk is not
  here), nothing goes and the month starts anew.
- **Restoring** first keeps what the file holds now, safely on the disk, or says
  why it cannot and asks.

### Bringing a browser's profile

Settings ▸ Security ▸ Profile Transfer opens a `.yoreprofile` that Yore exported in
a browser (`shell/platforms/linux-app/profile-import/`). It is read twice: once to see
that it is whole, once to bring what the user chose. Documents go into the user's own
folders with their dates and versions, what apps keep into the apps' data folders,
settings into the shared ones or `Profiles/@brought`, where an app finds what it has
not set itself (`macos-app/brought-settings.ts`). At the end it says what was brought,
what there were two of, and what stays in the archive and why.

- **Nothing here is written over.** A file is written under a name of its own and
  given its real one in a step that fails when something has it; then it gets a
  number. Where an app's file differs, the user chose whose it goes on with, and the
  other goes to `Documents/Yore Profile <date>`. Brought twice, it brings nothing.
- **The rule.** An archive brings the user's own content and taste. Whatever gives
  somebody rights, runs by itself, lowers a protection or speaks for another person
  does not come in unasked, since an archive may be anybody's. So everything is
  named that is taken: the folders of apps that hold data alone (`DATA` in
  `places.ts`), the settings and the rows of the services (`settings.ts`). Scripts,
  droplets, installed apps, the site's pages, emulators' software, letters waiting to
  be sent and anything hidden, at any depth, are put in `Set Aside`, where nothing
  starts them, and named in the report. A place is judged by where it really is, links
  followed (`settled.ts`). A new app's folder or setting is set aside or left until it
  is judged by the rule and named there.
- **Letters, contacts, calendars, chats and posts** are put in place only when the
  archive is proven to be the user's: signed, all of it, with the key that is this
  computer's, or that the user takes on with the passphrase. (The passphrase alone
  proves nothing: whoever has the archive can put its keys in another.) An archive
  whose signature is wrong is refused; one of an older Yore has none and proves
  nothing. Whoever has only such a one may say that its letters, contacts, chats
  and posts come all the same, once the passphrase opened it and they are its user
  or become it (`letters`); what would be given to others waits for proof even so.
  Of posts only that key's own come;
  others' are fetched again. Buddies of an unproven one are asked about, by name.
  So do files for `Shared`, and folders and files of the home folder itself, where
  other programs read some names (`~/node_modules`). What was in Sync is set aside
  in any case: it comes by itself once the folder is joined.
- **Older versions** fill the store to its half at most, and none that was kept here
  goes for them, whatever time or name they say they have.
- **Who the user is** changes only after a question of its own, with the passphrase
  of the export. What programs were allowed stays this computer's. The identity
  before is kept in `identity.sqlite3` (`earlier:<key>`), to be again. Programs that run keep the old one until Yore is restarted.
- **One person on two computers.** Both may be on YoreNet. A neighbor asks one of them
  for the files of that key and goes on asking the same one for as long as it is heard
  (`one-of-a-key.ts`); before, it was the one heard last, so an open folder became the
  other computer's with every heartbeat. Mail and Buzz still reach the one that was
  heard last. The archive's name for its device in Sync is never taken: two devices of
  one name would take each other's changes for their own.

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
  `repeated`. Older ones are told the user's wait and rate (400 ms and 30 a second
  until they are set). This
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

It has the keyboard only while a text field is turned on, and lets go in its own
time (17 to 370 ms were seen) after the field is off or the keyboard elsewhere.
What it is handed until then it never reads: Ctrl's release after Ctrl+Shift+P
was lost so, and the next letter was a command. So once its hold ends, whichever
way, the program with the keyboard gets those keys in their order, is told that
what is up is up, and hears the modifiers as they are (`server/unread.rs`). Of an
input method that crashed, the letters it had taken before are lost.

A held key stops at its release, when another window or a layer gets the
keyboard, and when the screen locks.

What this cannot do: with the whole process stopped, nobody reads the devices.
A person's typing is kept by the kernel for a second or two then, but an older
program goes on repeating the key that was down. A computer
that gives the thread no time for 300 ms can lose keys at a scanner's speed, and
after 400 ms repeat one. (With six endless loops beside it, a thread of realtime
priority woke no sooner than an ordinary one, so it has the priority of any
other.)

### Keys for other programs

A program that wants a key whatever has the keyboard (push to talk, a recorder)
asks through the portal (`org.freedesktop.portal.GlobalShortcuts`,
`global-shortcuts.ts`). The desktop shows what the program says each does, with
the keys it would like, and the user keeps them, chooses others or gives none.
Remembered by program in `sdk/system/program-shortcuts.ts`; Settings ▸ Keyboard
lists them and takes them away. A program without a name of its own on the
portal is asked about each time.

It hears those keys alone, down and up, and nobody else hears them. None are
given that the desktop has, that are another program's, that would be typing
(Ctrl, Alt or Super has to be with them, or it is F13 or beyond), or Ctrl with
one key, which every program has a use for. On a locked screen, and while a
password is typed into the desktop, no program hears any, and none is asked about.

### How often a program may ask

Every question the portal has the desktop put for a program goes through one
place (`program-questions.ts`): to use the desktop, to hear keys, to see the
screen, to pick a colour, to take a picture, and the portal's own ("Allow … to
Take Screenshots?"). One of a program at a time. After a no the next has Never
Allow, which Settings ▸ Security lists ("ask you for anything") and forgets.
After three in a row that were not agreed to, the program is refused for five
minutes and nobody is asked; the first question after that has Never Allow.
All programs the portal knows no name of count as one, and their Never Allow
holds until the user logs off.

Refused so is an error on the bus and no answer: the portal keeps any answer to
a question of its own but yes as a no for good. So is one the program took away
before the user answered, one that a visitor's Escape took away, and one that
failed (`isKept` in `portal-request.ts`).

Only the portal is heard (`fromPortal` in `portal-session.ts`): another program
on the bus could name whichever one it liked. A question can be agreed to only
after a second in front of the user (`whenReadable`), which does not pass on a
locked screen, nor on one that is off or has no picture yet since it was lit
(`createShown` in `seen.ts`; a program hears of that as a window that is suspended).
How long a monitor takes to show what it is sent, nobody says.

What the portal itself remembers, whether a program may take pictures of the
screen or use the camera, it keeps in its own store. Settings ▸ Security lists
those answers with the others and changes them there
(`sdk/platform/native/linux/portal-permissions.ts`).

### Programs that use the desktop

A program that wants the mouse, the keyboard or the touch screen (help from afar,
one that types for its user) asks through the portal
(`org.freedesktop.portal.RemoteDesktop`, `remote-portal.ts`). The desktop asks the
user by the program's name, and next what of the screen it may see, when it wants
to see some. An icon stands in the tray while it lasts, which ends it; so does
Ctrl+Alt+Home, whatever the program does meanwhile.

That icon, a visitor's and a shared screen's say who it is, and stay in sight
(`trayInSight` in `tray-icon.ts`): while something is over the taskbar, a
window that fills the screen, another program's panel or a film from Quick
Look, they show at the top right of that screen too, above all of it (the
`inSight` band). No program can ask for that place or cover it.

What it does comes in where a visitor's input does, by the visitors' gate
(`visitor-gate.ts`): it ends when the screen locks or the saver starts, and waits
while the desktop asks for a password or whether another program may do this. A
press or a key at the computer takes from it what it holds, and does not end it.
It is no sign of a user either: the saver, the dark and the lock come as if nobody
were there (`person` in `remote-input.ts`). The dark ends it too, a minute before
the lock, and none begins until somebody lights the screen (`createProgramGate`);
a person's visit from another computer goes on, for what they do lights it. Always
Allow is no exception to any of it: when nobody is there, such a program begins
only until the saver, the dark or the lock comes, and its question says so. A program
that needs the screen to stay on asks for that (`Inhibit`), and the tray shows that
it does. One program at a time, and none is asked about while someone uses the
desktop from another computer.

Neither a visitor nor a program answers a question that gives a permission: to
share the screen, the portal's own ones, a new Bluetooth keyboard, what a script
may do, the folder a program for another system gets. Such a question is marked
where it is made (`permissionDialog`, `askToAllow`, `confirmPermission`,
`openDialog`'s `grants`, and each dialog with `agree`), and `sent-input.ts` lets nothing that was sent
through to a window with the mark: no press, no key, and not the pointer either. A
Yore app that asks in a window of its own says so to the desktop first
(`AskPermission`), and no panel or overlay of another program's lies on its windows
while they are in front: one that would is under all windows for that long, an
on-screen keyboard that keeps no room for itself too (`clearQuestion`, `clients.ts`).
One that has the keyboard and covers all of them stays, as a lock screen does.
Everything else is reached. A visitor's Escape takes such a
question away, as it does the desktop's question for a password: whoever asked is
told no for this once, and nothing of it is kept. For a question whose no would be
kept (`takenAway`), the asker is told that it was not answered. A program's Escape
takes nothing away. Not marked are the panels of Settings, the choice of a file, and what a screen reader presses:
the mark keeps a permission from being given by one press, and does not hold back
a program that has the keyboard and can type in a terminal.

Always Allow is offered only to a program that asks for it and that the portal
knows by a name. What makes it so is a secret the portal keeps for that program:
another that says the same name is asked about. It is kept with what it was for,
the devices and the screen, so the portal's store cannot make more of it. Settings
▸ Security lists it: Never ends the one that lasts too, Ask is for the next time.
For more than was allowed then, the user is asked again, and each time for a window: only a
whole screen has a name that stays.

Keys go by the layout in use. What a program types by its sign goes to the key
that has it, with Shift or AltGr, and is written where no key has it.

A program that is allowed may ask for a connection of its own for its input
(`ConnectToEIS`, what Deskflow and KDE Connect use) in place of a call over D-Bus
for each thing it does. The desktop's end is `libeis`, in `libyore-eis.so`
(`sdk/platform/native/linux/eis/`), with a thread for each connection: the program
has a pointer, one that goes to places on the monitors, a keyboard with the
layouts that are set, and a touch screen, of these what the user allowed. What it
does with them goes the way of the calls, by the same gate. While that says
wait, the program has no devices, and gets new ones after; it gets new ones also
when the monitors or the layouts change. The connection ends with the session, and
the session with the connection. While it is there the calls are refused, as the
portal's rules want it.

What this does not do: the clipboard of the session,
accents that wait for their letter, and keys held in the desktop's own fields do
not repeat. The pointer a game holds still stops at the edge of the screens. A
program can not take the keyboard and mouse of this computer for another
(`InputCapture`).

## Screen reader

Orca, from the system's packages, with a voice for speech-dispatcher
(`espeak-ng`). Settings ▸ Displays switches it, and installs both; so does
Super+Alt+S, at the lock too (`sdk/system/screen-reader.ts`), without installing; the desktop runs it as the user's
`orca.service` and starts it anew when it starts itself.

**What it reads.** The desktop and every Yore app publish the tree that the
renderer already has for assistive technology (`accessibility-tree.ts`): roles,
names, states, values, text and what can be done. AccessKit's Unix adapter
carries it to the accessibility bus (`yore-native`, `accessibility.rs`), and
nothing is built while nobody reads (`org.a11y.Status`). A menu is in the tree of
the window it belongs to. A password field says that it is one, and neither its
text nor how long that is. Other programs publish their own; the desktop passes
none on.

**The keys** (`key-monitor.ts`). Orca asks for them over D-Bus, as it does in
GNOME (`org.freedesktop.a11y.KeyboardMonitor`): it has a key of its own (Insert or
Caps Lock), hears what is typed, and is quiet at any key. Only the owner of
Orca's bus name can ask, only while the user has it on, and what is typed goes to
that connection alone. Its own key does nothing here (`input.rs`); pressed twice
it is the key itself.

**Behind the lock** the desktop tells of nothing and does nothing. The lock
screen is the only tree it has left, and the earlier ones are taken back. No
program has the keyboard, so Orca reads the lock screen as the window in use; the
trees that programs publish themselves, Yore's apps included, stay on the bus,
and a program of the user's could still read them there. What was asked on one side of the lock
is not done on the other (`reader.ts`), and the lock takes every kind of event it
does not know. While a password is typed, there or in a field of the desktop's,
Orca hears its own key and what is pressed with it, and no letter.

What this does not do: in a password field of another window, a Yore app's
included, Orca hears the keys, as in GNOME (it does not say them). Characters have
no places on the screen, so nothing can follow the caret. The login screen has no
reader. Orca cannot say what is under the pointer. With Yore in another desktop's
window the reader is that desktop's.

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

**Restart Yore** ends the desktop with the status `yore-session` starts it
again for, by way of the same questions as any Log Off. It is offered when the
desktop runs a program that was replaced. When the kernel's modules are no longer
those of the kernel that runs, the window and a notification say that the
computer needs a restart.

**Once, at the update to the version that tells large files apart (#3126).**
Windows, Mac and DOS programs that a version before it started are not seen as
running, so end them before the update, or they can be started a second time on
the same files. A program with files of 64 MiB or more is asked about again and
starts with a new folder; a "Never" for it, and what it saved in the old folder,
stay on the disk but are not found.

**A guest's fsync.** A file of 64 MiB or more is changed where it is. An `fsync`
of it, or of a file still being written, in a Linux program or a machine that
shares Yore's files waits for the real `fsync` of the file and of its folder, and
gets the error if that fails. Closing the file without one does not wait. A Mac
program's `fsync` or `F_FULLFSYNC` in Champagne saves the file first and then
waits the same way. (An engine from before it had the `sync` request answers
without asking Yore.)

**Going back.** Before each update the installed Yore's package is kept from pacman's
cache in `/var/cache/yore/packages`. Go Back installs it with `pacman -U`, and
the version gone back from is left out of later updates (`--ignore`) until there is
a newer one, also when it was put back by hand. Nothing else goes back.

A Yore that was installed from a file is not in pacman's cache. The repository
takes no package away, so the earlier one is looked for beside the newest. If it is there with
its signature, the update has pacman download it first and keeps it, and the
window says so with its size. If not, the window says before the update that there will
be nothing to go back to, or which older one, still kept here, Go Back will lead to. If the download fails, the update goes on without it.
Where no earlier version is kept at all, its end says so.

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
updates nothing at all on it. The taskbar then says that updates are blocked, and the
window's Help what to do: install `yore-repository` by hand again, or take its entry out.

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

Letters are drawn at the screen's own density at every scale. The UI's pixel font
(VT323) has twelve and a half rows to its size and is used at 14 pixels, so its
edges are softened at 100 %, and least at 200, in a browser too. At a scale that is
not whole, from 125 %, a pixel face is fitted to the screen instead
(`sdk/platform/native/skia/pixel-letters.h`): every stroke begins on a whole pixel
and strokes of one width have one width, while each letter stands where it was
measured, so no line changes its length. The painter knows a pixel face by its
outlines, whose lines are all level or upright. Left as they were are letters with
less than 1.15 pixels to a row (VT323 under 12 pixels at 125 %), where `@` and `M`
would close up, those over 64 pixels, and slanted ones. Lines and borders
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

`systemctl restart greetd` ends the session that is on it. The next desktop, the
login screen's too, takes the display only when the one before has gone, for at
most twelve seconds (`console-handover.ts`): when that one ends, logind gives the
text console its keyboard back, whoever is on it by then, and what is typed would
reach the console as well. Its log is
`/var/lib/yore-greeter/greeter.log`. After two faults it is the login in text for
ten minutes, or until the computer restarts or `/run/yore-greeter/faults` is
deleted.

### The start-up picture

`yore-start-up on`, as root, puts it into the image the computer starts from;
`off` takes it out, and `status` says what there is. It needs plymouth and
mkinitcpio, with systemd-boot or GRUB. It takes a minute. What it changes:

| Where | What |
|---|---|
| The boot menu | First of all, an entry "... (start as text)", never the one that starts by itself. It starts the same image with `plymouth.enable=0`. For systemd-boot it is a file `-yore-text-*.conf` for each entry, and pacman's hook (`95-yore-start-up.hook`) looks after them when a kernel comes or goes. For GRUB it is `/etc/grub.d/42_yore_text` |
| `/etc/mkinitcpio.conf.d/zz-yore-start-up.conf` | plymouth in the image, only while all of its files are there |
| `/etc/initcpio/{install,hooks}/yore-start-up` | How far a disk check is, and the entry's way without plymouth in an image without systemd. Only there while the picture is on, for a file of the package among mkinitcpio's would make every image anew at each update of Yore |
| `/etc/plymouth/plymouthd.conf` | Which picture: light or dark, and the scale, as the login screen was last shown. One that was there is kept as `.before-yore` |
| `/etc/systemd/system/plymouth-quit*.service.d/yore.conf` | The way to the login screen |
| `/etc/systemd/system/sysinit.target.wants/yore-disk-check.socket` | How far a disk check is |
| `/var/lib/yore-start-up/` | That it is on, and the words it put into the kernel's line |

The entry has no image of its own. That one would have to be made again with
every kernel, could be stale on the day it is needed, and would take the room in
`/boot` that the next kernel needs. What plymouth puts into an image is programs
and pictures, no module of the kernel; with `plymouth.enable=0` none of it runs.
What this does not cover is an image that does not start at all: then it is
another image (some presets have a fallback), or a start from a USB stick.

What it holds to:

- Every image is built elsewhere and looked into before it takes a place, and
  the way back is on the disk before that. What fails or is interrupted halfway
  is taken back.
- The entry goes only when each image was looked into and none has the picture.
  A look that fails proves nothing.
- GRUB's menu is only replaced where it is, letter for letter, what
  `grub-mkconfig` makes, and a copy is kept beside it (`grub.cfg.before-yore`).
  Otherwise `on` changes nothing and says which lines to add.
- With a `/boot` that is in `/etc/fstab` and not mounted every command refuses.
- One runs at a time; a second one waits.
- Where there would be no way back in the boot menu, as with one file of kernel
  and image, nothing is changed.

The picture is only seen with `splash` in the kernel's line. That is a command of
its own, `yore-start-up line on`: it shows the line as it is and as it would be,
and asks. `line off` takes out what it had put in.

**When the computer does not start with it**, choose "... (start as text)" in the
boot menu (hold Space for systemd-boot's, Esc or Shift for GRUB's), or type
`plymouth.enable=0` at the end of the kernel's line there (`e`). Then
`yore-start-up off`. Esc shows the text of a start at any time.

A display belongs to one program at a time, so plymouth stays until the login
screen asks for the display (`start-up/hand-over`), gives it away, and quits once
that one is shown. Whatever else comes, a login in text or none, plymouth quits and
takes its picture with it, and a login in text waits for that. Each step has
an end: with a hand-over that hangs the login is there after 20 seconds, and
where nobody asks the picture goes after 15.

What it does not do: another size or colour of the login screen is followed by
the next `on` only, for the picture is in the image. An image that starts without
systemd (`udev` in `HOOKS`) checks the root disk without saying how far it is.
And with a serial console in the kernel's line plymouth shows text.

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

Nobody is locked out by it. Each keyboard that is not listed has a number of its
own, and is let in once that number is typed on it: whoever types it can read the
screen. The login screen and the lock show the newest three; on the desktop it is
in the question about that keyboard. The questions stand beside each other, and
where there is no room the newest keyboard's is in front. The number is another
after each wrong one, and after ten the keyboard gets one try every five minutes.
Digits are no sign that somebody is there until the whole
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

The Chooser does the same with **Turn On Printing…** (`cups/switch-on.ts`):
systemd is asked over D-Bus, and polkit for an administrator's password, once.
Avahi also tells the network the computer's name, and the Chooser says so.

A printer on a USB cable is driven by `ipp-usb`, which starts when one is plugged
in. Yore prints by a printer's address. Other programs ask for it by its name
(`….local`), which needs `mdns_minimal [NOTFOUND=return]` before `resolve` in the
`hosts:` line of `/etc/nsswitch.conf`; that file is not the package's to change.

## Engines

In a browser an engine is WebAssembly in a worker. Here it is a program, and the
app and all of its windows stay as they are: each engine has a slot
(`sdk/lib/internal/engine-slot.ts`) that the platform fills, the others with the
browser's session (`shell/platforms/engines/`), Linux with its own
(`shell/platforms/linux-app/services/`).

| Program | Is | From |
|---|---|---|
| `libretro` | Retro's consoles, `engine/libretro.c` | Arch's own `libretro-*` packages, one for each console, installed when a game wants it: the app says which is missing |
| `doom` | Doom, `engine/doom/` | the source its WebAssembly is built from |
| `wasm4` | A WASM-4 cartridge, `engine/wasm4.c` | Wasmtime's C library and the console's own drawing and sound |
| `flash` | A Flash movie, `engine/flash/` (Rust) | Ruffle's source, on Vulkan or OpenGL ES |
| `milkdrop` | Amp's MilkDrop, `engine/milkdrop.c` | projectM's source, on OpenGL ES 3 |

`build-natives.sh engines` builds them, from sources pinned by their digest, none
of them changed. What they share is `engine.c`, which `engine.h` describes, and in
the app `process.ts` and `sdk/lib/internal/engine-view.ts`:

- One process for each game. Messages go over its input and output; its pictures
  are in memory both have, three of them, each the engine's until it is shown and
  again once the app has taken it. It ends when its input does, so never outlives
  the app. One that crashes is named in the app, which goes on.
- It is shut in before it is given anything a stranger made: no network, no other
  program, no signal to another process (seccomp), and no file but those it is
  given (Landlock). What a game keeps it hands to the app, which writes it where
  the browser's build does. Only Doom writes files, its settings and saved games,
  in a folder of its own; where the kernel's Landlock is missing or too old to
  keep it there (before Linux 6.2) it does not start, and says why. A card's own
  driver is loaded before.
- A WASM-4 cartridge has the console's calls and no others, one page of memory,
  and ten seconds for a turn. A Flash movie has no network, opens no link, and has
  4 GB of memory and Ruffle's 15 seconds for a script.
- Game controllers are read by the app (`sdk/platform/gamepads.ts`), for every app.

A saved state is the console's own: one that the browser's build made of a NES
game is not read here, as the core is another (its battery saves are). What a
Famicom Disk System game writes to its disk (`.fds`) is not kept.

A shaded solid (`MeshView`: Viewer's OBJ models, Wrench's Teapot, an app made with
it) is no engine: a worker of the app draws it on the processor
(`mesh-raster.ts`). An app that draws with WebGL itself gets it from ANGLE
([how](native-webgl.md#on-linux)), and each frame is copied to its window.

`YORE_WEBGL_CARD=1 yore-viewer teapot.obj` tries what nobody has seen on a real
graphics card yet: the solids are drawn with WebGL there, and frames go to the window
through the card's memory, without a copy. Off by default until somebody has.
A frame that cannot be shown says why on a `[webgl]` line.

The solids drawn by the processor, as they are now, in a container: 4.5 ms a frame
and 18 % of a core at 480x372, 12 ms and 28 % at 1278x725.

## Build

Everything is built in a container (`Containerfile`), nothing in the guest.
`build.sh` does it all, over Arch Linux ARM's own root filesystem
(`base-image.sh` checks its signature):

1. `build-skia.sh`, then `build-natives.sh sdl yoga ffi rtc cast eis media web engines angle llama`: the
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
differs from a whole one. Before that it holds web pages to their rules in the
real WebKit (`scripts/e2e/linux-web.ts`): pages that try to reach a site or a
file, a page process that has been taken over (`linux-web-liar.c`), WebViews,
downloads, a page that talks without end. It names each rule that is gone.
`bun scripts/e2e/linux-engines.ts <folder of the engines>` runs the engines with
no window: each plays, is heard, keeps what it has to and ends, and what is broken
or hostile is named or stopped. `.github/workflows/linux-desktop.yml` runs it on demand.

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

**Flatpaks.** The desktop knows one by the connection Flatpak makes for it
(`wp_security_context_v1`), and refuses it what every sandboxed program is
refused. Flatpak makes such a connection since 1.15.6, when it was built with it:
the programs of an older one count as programs without a sandbox.

**Programs kept apart.** A program in a sandbox of Yore's own
(`programs/bubblewrap.ts`: a Windows program the user chose "Run" for) connects
through a socket that says so (`wayland/apart-socket.ts`,
`wp_security_context_v1`). Beyond what every sandboxed program is refused, it is
told of no copy and no selection, and no drag reaches it (`server/apart.rs`).
Ctrl+V or Shift+Insert in its window hands it the text or picture that was
copied last, once; an emulated Mac's program (`mac` there) gets it with Command+V
instead, which is the left Alt or a logo key and the V key, whatever the layout
has on them. What it copies is taken for three seconds after a key or a
click in its window. Its windows have the name and the icon of the entry whose id
the socket was made with, whatever `app_id` they give. Paste chosen from a menu of its own gives nothing: the
desktop cannot see that it was chosen.

**Emulators.** The engine is a program of the computer's, not WebAssembly, and
the app in Yore keeps the library, the settings and the icons
(`shell/platforms/linux-programs/`):

| App | Engine | From |
|---|---|---|
| DOSBox | `dosbox` | Arch |
| ScummVM | `scummvm` | Arch |
| Executor | `yore-executor`, codebutler/executor with a front end whose windows are the desktop's | `packaging/arch/executor` |
| Pumpkin | `yore-pumpkin`, PumpkinOS from its public sources | `packaging/arch/pumpkin` |

None is installed with the desktop. The app asks once it needs one, and pacman
installs it (`sdk/platform/optional-packages.ts`). Each game or program runs in a
systemd scope of its own (`guest-program.ts`), so it goes on when the app is
closed, and has a `.desktop` file for its name and icon (`program-entries.ts`).
DOSBox, ScummVM and Pumpkin share one library window (`shelf/`). Our two engines
are built by `scripts/native/linux/build-emulators.sh`.

All run in the sandbox (`shelf/apart.ts`, `executor/mac.ts`), without the network
but for Executor's "with my files":

- A DOS program sees the folder that is its disk `C:`, and no other.
- ScummVM reads the user's folders, since its own window looks for games there,
  but nothing hidden; it writes its settings and saved games.
- The Palm sees its own files. What is installed on it waits in a folder it can
  only read, and is copied in from inside.
- A Mac program has one of the two lives `apps/executor/may-start.ts` gives:
  "own", its folder and nothing else; or "with my files", asked once: a home
  folder too (below), the network and the clipboard.

**The clipboard of a program kept apart** (`server/apart.rs`). It is handed what was
copied last when the user presses Ctrl+V, and never what was copied before: if there is
no text or picture for it, it is told that there is nothing, so that it does not paste
what it has from earlier. What it copied itself is not handed back to it. When a copy
of its own does not count, because the user has gone on to another window, it is told.

**A home folder of its own** (`shelf/home.ts`). No Mac program sees the user's. It
has one that Yore keeps for it, empty at first, and in it the user's folders for
documents, where they are in the real one: Desktop, Documents, Downloads, Music,
Pictures, Videos and Public, by the names of `user-dirs.dirs`, if they are really
in the home folder and not the home folder itself. So a `.bash_profile` or a `bin`
that a program makes is read by nobody. If settings are kept among the documents,
with links to them from the home folder, the folder they are in is empty for the
program; if they lie right in one of the seven, that one is not given.

**A folder that is too wide to give** (`programs/wide-folder.ts`). A program gets the
folder it is in only if that is one program's. One question says so for every
engine (`folderKind`, asked by `ownFolder`), by what is there and not by names: the
home folder, a folder for documents and all around them, `/tmp` and others where
everybody writes, the top of a drive (it is on another device than the folder
above it, so no list of drives is needed), what a neighbor or a file server
shares, whole, Yore's folders, and one that is hidden,
is a hidden one's target or has such a thing in it, are too wide. The program is
then copied to a folder of its own, with the libraries beside it. The top of a
disc is not: a CD is one thing. It is asked again at every start, where the folder is
opened for the sandbox (`holdFolder` in `shelf/held.ts`), since a folder can come to
hold other things. ScummVM's games are only read, and it sees the user's folders
anyway; what is hidden or Yore's it is not shown when it looks for games either.

Whether the folder a program is in is its own is said by `programPlace`
(`sdk/system/emulated.ts`), by where that folder and the user's really are: with
Documents on another disk, or a home folder that is a link, too. A program on
another computer (a neighbor's share, a file server, whatever `/proc/self/mounts`
says comes over a network) is copied here with its folder, and the copy is what
is asked about and started: over there it could change in between. A link comes as
the file it leads to when that is in the folder too; any other stays out, and the
log says which library the copy is without. The user's home folder is their own even
so.

Two rules for whoever adds one. A guest can leave a link in any folder it writes
to, so nothing in there is written, copied or thrown away by a path from outside:
use `shelf/held.ts`. And a guest gets the variables that are named, never the
session's environment. An engine that plays through ALSA writes into a pipe that
`pacat` plays (`heard.ts`): the sound server's socket would give it the
microphone too.

A real file has no resource fork. A Mac file is two here, its data under its name
and the rest in `%Name` beside it (AppleDouble). Files that come packed (`.bin`,
`.hqx`, `.sit`, disk images) are unpacked that way by Executor, archives with
`unar`.

**What a Mac program deletes or writes over** goes to the Trash or becomes an
earlier version. The engine works on the real files itself, so it only sets the
old ones aside, in a folder `.yore-write-kept-…` beside them (`--keep-list`,
`--keep-prefix`), and adds to a list what it put where. `executor/kept.ts` reads
the list, and `set-aside.ts` settles each: a file that is there again under its name
10 seconds later was saved, and the old one is a version of it; one whose name stays free
goes to the Trash; one the program had made itself within the last minute is gone. What can
be neither stays, and a message says where. If Yore or the computer goes down, the
next start of the app settles the rest. A file that cannot be set aside is not
deleted. No copy is made of a file of 64 MB or more before it is written over, nor
where there is too little room. A folder that moves takes along what is set aside in
it: the list tells of it, and one that was renamed from outside is found by the name
of the folder in it. One moved elsewhere from outside before it is settled is not
found; the log says so. The programs fill those folders and the list
themselves, so each name in there is asked about like a path of theirs.

Windows of one Mac program keep their places to one another through the Wayland
protocol `xx-zones` (`server/zones.rs`), which any program may use.

Debug: the desktop's log is `~/.local/state/yore/desktop.log`.
`YORE_FRAME_DEBUG=1` logs frames, `YORE_RESIZE_DEBUG=1` how many frames of each
resize had a picture that did not fit its window, `YORE_SKIA_OUTPUT_DAMAGE_VERIFY=1` checks each
partial frame, in the desktop or in the app it is given to, `YORE_SKIA_OUTPUT_DAMAGE=0` draws every frame whole.
`YORE_TURN_DEBUG=1` says of each turn of the loop over 50 ms what it was spent
on, `YORE_INPUT_DEBUG=1` which keys were 20 ms late, and where. `YORE_KEYS_DEBUG=1`
says of every key where it went and with which modifiers. That is all that is
typed, passwords too: only for a computer that is being tried.

`scripts/native/linux/check-keys.py`, run as root on a machine with the desktop,
types in programs on a keyboard of its own while the computer is busy
(`--busy 6`) or the desktop stands still (`--freeze 1200`), and compares what
they saved with what was typed.

## Not there yet

**Apps**
- The apps in `NOT_ON_LINUX`.
- A film's colours are those of an ordinary screen: one made for HDR looks pale.
  Its first sound track is the one that plays, and subtitles are not shown. The
  graphics card decodes none (#3016); how much of the processor a large film takes
  has not been measured.
- In web pages: drag and drop, rich clipboard, notifications, and going on past
  a doubtful certificate. The desktop's own process has no web engine, so Quick
  Look from a desktop icon says so.
- What DOSBox loses against the browser's: saved states, smooth scaling and the
  network.
- ScummVM's games outside the user's folders are found only under `/usr`, `/opt`,
  `/srv`, `/mnt`, `/media` and `/run/media`. It can read a hidden folder deeper down,
  such as `Documents/project/.git`, with the folder it is in. It has no network,
  and nothing else reads what it writes.
- The network for Mac programs that run by themselves, and for Palm programs.
- A Mac program with the user's files has the computer's network, and with it the
  ports the computer answers on for itself (127.0.0.1): the engine's MacTCP opens
  connections to those too (#3134). The abstract sockets of the session's services it does
  not reach: `yore-apart.c` keeps it from them. Whether that works is tried before
  each start (`yore-apart --check`). Where it does not (a kernel before 6.12 or without
  Landlock, or a bubblewrap that is setuid), the program has no network.
- Archiver unpacks a `.sit` without resource forks; Executor keeps them.
- A Mac program with the user's files cannot move a file from one of the folders to
  another, or exchange two files between them: each is a mount of its own in the
  sandbox, and the engine does not copy instead. The program gets an error, and both
  files stay as they were.
- Windows programs: Windows draws their title bars, not Yore. One that was told
  "Run" has no sound and no network. The 16-bit colours, the code page and the
  pictures some programs of the catalog get in the browser are not set.
- Windows of guest programs that do not say where they go (Wine, Champagne) are
  placed by the desktop, not relative to one another. Where a program draws its own frame, as
  Wine's do unless told otherwise, it takes the pointer to be where it is on the
  desktop, and a click lands beside the pointer.
- An input method does not compose in a field of a popup, such as the Command
  Palette's: SDL turns it on only for the window with the keyboard. Letters and
  accents arrive.
- Cam cannot take the background away: nothing here tells a person from it. It
  has no choice between two cameras.
- Machines: systems whose images only v86 reads: Arch Hurd, Arch Linux, BSD/OS,
  Chokanji, ForthOS, SerenityOS. KVM has not been tried: there was no computer for it. A
  machine in QEMU can pose as another of the same user's on their network.
- On paper and in a PDF, what a program paints on a canvas is a picture, not
  text; so are icons. A code editor, a terminal, a web page or a movie inside
  what is printed is refused, by name.

**Desktop and files**
- Talking Alerts. Bringing a synced folder's settings, or a guest system's disk, out
  of a browser's profile.

**YoreNet**
- Remote Desktop's sound, a size the visitor chooses, and a held pointer. Its
  clipboard takes text, up to 64 KiB, and no pictures or files. A sign of the visitor's keyboard that the key at its place does not
  type here is written where a program says it has a text field; elsewhere (X11
  programs, games) that program gets the key, and an accent put together or an
  emoji is lost. Signs a Mac makes with Option are its Alt+letters, but for
  ASCII's (`@`, `[`).
- YoreNet in the tray, with its notices. AppleTalk: old Macs are neither in
  Neighbors nor in the Chooser.
- Settings for the virtual network emulators use. Contact cards that follow a
  neighbor.

**The computer**
- VPNs, Wi-Fi with a company's login (802.1X) or a hidden name, and fixed
  addresses.
- A printer that needs its maker's driver, and the choice of tray or quality.
  Several pages on a sheet. Through the portal: the current page or a selection,
  a document that is PostScript, and one that comes through a pipe.
- Bluetooth that was switched off is on again after a restart of the computer:
  that is BlueZ's `AutoEnable`.
- File servers: SMB encrypted as 3.0 had it, Kerberos, a web folder whose certificate the
  computer does not trust or that wants a digest password, and the times of files
  on web servers other than Nextcloud and ownCloud: there `cp -p` and `rsync -a`
  copy everything and end with an error about the times, and a `git clone` from
  one folder of it to another ends before its end (`--no-local` does not).
- The login screen offers no X11 session.
- Touch, pens and touchpad swipes for other programs. A tablet's pen moves the pointer
  to the edge of the screen and no further while a program holds the pointer;
  with Yore in another desktop's window, a held pointer is not kept inside.
- Mirroring a monitor, variable refresh, night light, colour profiles, HDR.
- Clipboard history. Yore's own words in another language.
- The login screen shows names, not pictures. A user's name to log in with cannot be
  changed, nor groups other than the administrators'.
- Yore's own secrets are not in the keyring:
  the identity key, sync invites, a TURN password and the like are in its own
  files, which only the user can read. The identity key stays there: YoreNet
  works with a locked keyring.
- Zoom, sticky keys, high contrast. Global shortcuts and remote control for other programs.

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
- The Palm's clock goes by the time zone in the Palm's own preferences, which is
  Los Angeles' under an American locale (#3077).
- Champagne does not start: it still has the browser's engine, whose worker ends
  at once here and says nothing, so its window waits.
- Updates: the repository is empty, and its workflow has not run. A Yore that was
  built here and never published cannot be downloaded again: unless its package
  is in pacman's cache, its first update leaves nothing to go back to. New settings that packages leave beside the
  user's (`.pacnew`) are only named in Show Details. The daily check does not ask whether the
  connection is a metered one. The database and its signature are two uploads: a
  check in the moment between them fails, and the next one does not.
- In a virtual machine with a virtio GPU the picture does
  not come back after the machine sleeps, the text console's neither: the
  driver forgets its buffers. A new login draws again.
- A program started from a Yore app does not get the `SDL_*` variables of the
  session (`childEnvironment`).
