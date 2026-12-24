# Machines

Run virtual machines — complete guest operating systems running in their
own emulated x86 computer inside a window.

## Your machines

The main window lists the machines you have. From the toolbar you can:

- **New** — create a machine.
- **Settings** — rename the selected machine and adjust its hardware
  (base memory, video memory, boot order, and ACPI) while it's powered
  off. The exact knobs depend on the machine — x86 PCs expose all of the
  above; fixed-hardware machines offer rename only. Changing hardware
  discards the machine's saved state (the hard disk is kept), since a
  snapshot only fits the hardware it was taken on. **Reset Hard Disk**
  in Settings throws away the machine's disk changes and saved state,
  restoring the pristine shared base image.
- **Start** — boot the selected machine.
- **Power Off** — stop a running machine, flush its hard disk, and save
  its state for next time. The hard disk is also flushed periodically
  while the machine is running (and again if you reload or close the
  browser tab), so guest writes survive without an explicit Power Off.
- **Remove** — delete a machine (disk overlay and saved state included)
  from `/Home/Library/machines/vms`.
- **Images** — see the OS disk images downloaded to this computer, with
  their sizes, and remove any you no longer need. Removing an image doesn't
  remove machines that use it — the download is simply offered again the
  next time one starts.

A machine on the network can read and change the files in your home folder.
The same is true of the programs on a disk image you start a machine from or
put in it, so use disks from people you trust. In Yore on Linux a machine reaches
only the folders you share with **Machines on this computer** (Settings ▸ YoreNet ▸
Sharing).

Each machine lives as a folder under `/Home/Library/machines/vms/<id>/`
(`vm.json`, optional `snapshot`, optional `disks/hda`). Deleting that
folder in Filer is the same as Remove.

## Running a machine

Starting a machine opens its screen in a window, where the guest OS runs as
if on real hardware. Each machine keeps its own state separate from the
desktop.

**One tab at a time.** A machine's hard disk and saved state live in this
browser's storage, shared by every tab. Starting the same machine in two tabs
at once would let each overwrite the other's disk on Power Off — so Start
refuses when that machine is already running in another tab. Power it off
there first (or close that tab); a crashed tab drops its claim automatically.

**Mouse.** Click the screen to give the machine your keyboard and mouse; by
default the classic x86 machines capture the pointer (click to grab, Esc to
release), the way VirtualBox does. A guest that runs a VMware-compatible mouse
driver (the Linux `vmmouse`/`xf86-input-vmmouse`, or VMware Tools on Windows)
is detected automatically and switches to **seamless tracking** — the desktop
cursor and the guest cursor line up 1:1 with no capture step, exactly like the
QEMU machines' USB tablet. (VirtualBox Guest Additions talk a different
protocol and won't unlock seamless mouse under v86.)

For Windows 2000/XP-era v86 guests, use the CD indicator's **Insert VMware
Tools…** item, then run the VMware Tools installer from the guest's CD drive.
Prefer a **Custom** install with only the **mouse** (pointing device) component
— the SVGA/other drivers are more likely to BSOD under v86 and aren't needed
for seamless mouse. That installs VMware's `vmmouse` driver, which lets v86
switch from pointer-lock capture to seamless absolute mouse tracking. If the
package has not been published yet, use **Insert CD Image…** with a VMware
Tools 10.0.12 Windows ISO obtained from Broadcom/VMware.

If the installer pops **Files Needed** for `i8042prt.sys`, point **Copy files
from** at `C:\WINDOWS\system32\drivers` (Windows' own PS/2 port driver — not a
VMware file) and OK. Prefer Custom → mouse only so SVGA/network drivers are
less likely to BSOD under v86.

If Tools BSODs mid-install or the mouse dies afterward: **Shift+click** the
VM screen to force classic pointer-lock capture (Esc releases it). To repair
the guest with the keyboard only — spam **F8** while XP boots → **Safe Mode**
→ Start → Run → `devmgmt.msc` → Mice → roll back / uninstall the VMware
pointing device (or uninstall VMware Tools from Packages) → reboot.
If the disk isn't precious, Machines → **Reset Hard Disk** returns the gallery
image.

**Capturing a BSOD.** XP does **not** print bugchecks to a serial console the
way Linux does — the blue screen is VGA-only, and with "Automatically restart"
on it flashes away. Before retrying Tools: spam **F8** at boot → choose
**Disable automatic restart on system failure** (no need to change System
Properties first). Reproduce the crash; the BSOD stays up — note the
`STOP 0x…` code and the driver name on the bottom lines (often `vmmouse.sys`
/ `i8042prt.sys` / `vmx_svga.sys`), or pause the VM and screenshot the canvas.
After a crash that _did_ reboot, check `C:\WINDOWS\Minidump\` and Event Viewer
→ System for a Save Dump entry (small dumps are on by default if a pagefile
exists). Full kernel debugging over COM1 is possible but needs a host debugger
and `boot.ini` `/debug` — not wired up here.

Virtual machines are demanding to run, so performance depends on your
computer.

**CD/DVD images.** On machines with a removable optical drive, click the
CD/DVD indicator in the status bar to insert an ISO or a tools disc. The
machine reports insert/eject failures in the status bar, and **Eject** appears
only after a disc has been inserted. To switch discs, choose another Insert
option; the current disc is ejected before the replacement is attached.

## 64-bit machines (QEMU)

The gallery's **Linux (x86_64)** machine runs on a full QEMU system
emulator — a modern 64-bit PC, unlike the 32-bit-only classic x86 machines.
The guest boots to a Linux shell on its VGA console: click the screen to
type, and use pause/reset/power from the toolbar like any other machine.
Powering off saves the machine's state, and the next start resumes exactly
where it left off. The guest joins the desktop's virtual network
automatically (a virtio NIC with a DHCP lease from the gateway), so the
"Networking & desktop integration" section below applies — and Yore's files
are **mounted at `/mnt/yore`** inside the guest automatically once the network
is up (9P over the gateway; no commands needed). Copy text between the
machine and the desktop with the clipboard when the guest runs a graphical
spice-vdagent. The x86 machines also have **sound** — an AC97 card (and the
PC speaker) play through the desktop's audio, so guest audio and DOS beeps
come out your speakers (subject to your volume / mute).

Most classic x86 systems in the gallery can run on QEMU too — picking one
that supports several engines asks which to use. Expect old Windows to
boot slowly — a full PC is being emulated an instruction at a time.

QEMU also powers the non-x86 machines: **Linux (aarch64)** (64-bit ARM) and
**Linux (riscv64)** (64-bit RISC-V), each a `virt` board with a virtio-gpu
console. They join the virtual network and mount Yore's files at `/mnt/yore`
just like the x86_64 machine.

## Lightweight RISC-V (TinyEMU)

The gallery's **Linux (RISC-V 64)** machine runs on **TinyEMU** — Fabrice
Bellard's tiny emulator (the engine behind JSLinux). It's a deliberately
lightweight alternative to QEMU's RISC-V machine: a ~100 KB engine (versus
QEMU's ~11 MB) that boots a busybox Linux to an interactive shell in about a
second. Instead of a graphical framebuffer it presents a **text console** —
click the terminal and type. Use pause/reset/power from the toolbar like any
other machine. Yore's files are **mounted at `/mnt/yore` automatically over native
virtio-9p** — a direct device-to-desktop bridge, so your files are there even
with networking off. The guest also joins the desktop's virtual network with
its own DHCP lease, so several TinyEMU machines can run side by side. It also
carries a bundled **`pcctl`** for desktop control over the network — its 2018
kernel has no virtio-vsock, so `pcctl` talks to the gateway's `/Ctl` listener
over plain TCP instead of vsock, but the verbs are identical:

```
pcctl open calc         # launch a pc app
pcctl notify "hi"       # post a desktop toast
pcctl clipset "hello"   # set the desktop clipboard   (guest → desktop)
pcctl clipget           # read the desktop clipboard  (desktop → guest)
```

Guest disk writes persist in the machine's hard-disk overlay (there's no
RAM snapshot — the rootfs COW sectors flush on the same autosave / Power
Off / tab-close path as other machines). Reset Hard Disk in Settings
restores the pristine busybox image.

## Classic Mac (Mini vMac & Basilisk II)

Two 68k Macintosh engines sit next to the x86/RISC-V machines:

- **Mac OS — System 6.0.8** runs on **Mini vMac** (Macintosh Plus, 512×342
  1-bit). One floppy-sized disk; writes persist in the machine's hard-disk
  overlay. No networking or CD-ROM.
- **Mac OS — System 7.5** runs on **Basilisk II** (Quadra 650-class, color
  640×480). The engine is Infinite Mac's Wasm port of kanjitalk755/macemu.
  The first boot opens Setup to install the 8.2 MiB System 7.5 disk. Other
  System 7.5 machines reuse that download.
  Guest disk writes persist as a sparse overlay (same autosave / Power Off
  path as other machines). No RAM snapshot yet — Power Off keeps the hard
  disk; the next start cold-boots into your saved desktop.
  - **Shutting down** — choose **Special ▸ Shut Down** in the Mac. The
    machine turns off by itself and Machines saves it, just as Power Off
    would. Power Off is pulling the plug: this Mac has no power key it
    answers, so it can't tidy up first, and the next start shows System
    7.5's "not shut down properly" alert (press Return).
  - **Ethernet** bridges onto the desktop vnet LAN (DHCP on `10.0.2.0/24`).
  - **AppleShare** — this desktop is an AppleShare file server on that LAN.
    In the Mac, open **Apple menu ▸ Chooser**, click **AppleShare**, pick
    this computer's name, connect as **Guest** and choose a volume: each
    folder shared in Settings ▸ YoreNet ▸ File Sharing mounts on the Mac's
    desktop. A Mac can copy files out and drop new files in (what it may
    do, and what happens when sharing changes, is under Settings ▸ YoreNet ▸
    File Sharing in Help).
    A new System 7.5 machine starts with AppleTalk **Active**. A machine
    made before that keeps its own setting on its saved disk: if the
    Chooser shows AppleTalk **Inactive**, click **Active**, then choose
    **Special ▸ Shut Down** so the Mac saves it, and start the machine again.
    The volume is not mounted again by itself after the Mac restarts; to
    have it come back, tick its box in the Chooser's volume list ("Checked
    items will be opened at system startup time"), or pick it from **Apple
    menu ▸ Recent Servers**.
    The server checks each Mac's network hardware address when it
    connects (about a third of a second, once per connection). Each machine
    keeps its own address, so a Mac that restarts reconnects at once.
    When the desktop stops serving (File Sharing turned off, a shared
    folder added or removed, the computer renamed), each connected Mac
    shows "The file server is closing down" with the reason, then "The file
    server's connection has unexpectedly closed down" a few seconds later.
    Connect again from the Chooser.
  - **Windows / SMB** — Windows (95/98/ME/NT4/2000/XP/10/11) and Linux VMs on
    the Yore LAN see this desktop in Network Neighborhood / My Network Places
    (or `\\10.0.2.1` / `mount -t cifs //10.0.2.1/Shared /mnt -o guest`) with
    the same folders shared in Settings ▸ YoreNet ▸ File Sharing. Guests with
    File Sharing turned on also appear in **Filer ▸ Neighbors** (and open via
    `smb://` links).
  - **CD-ROM** — use the status-bar CD indicator to Insert / Eject an `.iso`
    (up to 32 MB).
  - **Audio** — Mac system beeps and sound play through the desktop mixer.
  - **Clipboard** — guest copy mirrors to the desktop; click the guest screen
    to pull the browser clipboard into Mac scrap.
  - **The Outside World** (ExtFS) seeds from `/Home/Documents` at boot and
    flushes guest writes back there on Power Off or Shut Down.

Only one classic-Mac Wasm engine runs at a time (quit Mini vMac before
starting Basilisk II, or the reverse).

## Disk images

Large operating systems (Windows 2000/98/NT, ReactOS, the BSDs, BeOS,
Haiku, …) boot from a big disk image. The first time you start one, the
machine offers to **download the image once** — with live progress and a
Cancel that keeps everything fetched so far (starting again resumes where
it left off). After that the machine boots entirely from local storage:
offline-capable, with no network stalls mid-run.

Downloaded images are **shared and pristine** — every machine that uses
the same OS image reads the same base file under
`/Home/Library/machines/<id>/disk.img`. Guest writes go into a **per-machine
sparse overlay** (`vms/<id>/disks/hda`), so installing software or saving
files inside one machine does not dirty the shared image or other
machines. The overlay is flushed while the machine runs (every ~30s), on
Power Off, and when the browser tab reloads or closes; **Reset Hard Disk**
in Settings deletes it. The toolbar's **Images** button lists downloaded bases;
deleting an image's folder there (or Remove in the Images list) uninstalls
the shared base (machines that used it will offer to download again).

### Debug Console

QEMU machines have the QEMU monitor attached at all times. Click the
toolbar's terminal button to open a console panel where you can type monitor
commands (`info status`, `info block`, `info registers`, …) and read the
emulator's replies live — the standard way to see whether a wedged guest's
CPU is running, halted, or stuck on I/O. The emulator also logs guest CPU
faults, and the machine window reports if the emulator worker stalls on a
disk fetch (naming the part it stalled on) instead of freezing silently. The
console is hidden until you open it — leaving it closed costs nothing.

## Networking & desktop integration

Machines join the desktop's virtual network automatically: each VM gets a
NIC bridged onto the LAN, with an address from DHCP. The gateway (see the
TCP/IP control panel for its IP) offers services any guest OS can use:

- **Shared files (9P, port 564)** — mount the desktop's filesystem from a
  Linux guest with the stock tcp transport:

  ```
  mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=65536 <gateway> /mnt/yore
  ```

- **Desktop control (port 1024)** — launch apps, post notifications, and
  share the clipboard from inside a guest. The protocol is plain text over
  TCP (`<VERB> <payload-length>\n<payload>`; verbs `OPEN`, `NOTIFY`,
  `CLIPGET`, `CLIPSET`), so a shell one-liner works:

  ```
  printf 'OPEN 4\ncalc' | nc <gateway> 1024      # open the Calculator
  printf 'NOTIFY 5\nhello' | nc <gateway> 1024   # post a toast
  printf 'CLIPGET 0\n' | nc <gateway> 1024       # read the clipboard
  ```

  Desktop control is **also available over virtio-vsock** — no NIC or DHCP
  needed — on guests whose kernel has vsock (the Buildroot Linux machine
  does). The same verbs, addressed to the host at CID 2, port 1024; the
  bundled `pcctl` client is the easy way:

  ```
  pcctl open calc         # open the Calculator (over vsock, network-free)
  pcctl clipset "hello"   # set the desktop clipboard   (guest → desktop)
  pcctl clipget           # print the desktop clipboard (desktop → guest)
  ```

  The clipboard works **both ways** — `clipset` copies from the guest to the
  desktop, `clipget` reads the desktop's clipboard into the guest — so a shell
  one-liner or a small resident agent can keep a graphical guest's clipboard in
  sync with the desktop.

Guests can also reach each other — every running machine (and the Linux
app's guest) sits on the same LAN.

## On Linux

Where Yore is the desktop of a Linux computer, PCs, ARM and RISC-V machines run
in the system's own QEMU, at close to full speed when their processor is the
computer's. The first start says which packages to install, if any are missing.

- A machine's image is downloaded whole before its first start.
- Machines share a private network, with a way out to the Internet. It is there
  while one runs. Rest the pointer on a machine's lamps to see what it runs on and
  which network it has.
- Any `.iso` goes into the drive, of any size.
- Files are not shared over the network with the guest yet.
