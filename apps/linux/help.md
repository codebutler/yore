# Linux

Open Linux to boot Debian unstable (sid, aarch64) in a Terminal window. Run `sudo apt update`
before `sudo apt install <package>`: sid changes daily. Installed packages and
home files persist across shutdowns.

The tray's **Engine** menu also offers **nix-wasm (MMU)** and **nix-wasm (NOMMU)**.
MMU supports virtual memory and fork. Switching engines asks you to shut down
a running guest. Open a new terminal to boot your selection.
Debian requires WebAssembly JSPI (Chrome 137+, Firefox 153+, Safari 27+).
On an unsupported browser, **Use nix-wasm** switches to NOMMU.

**Reset Linux…** restores the selected engine's system and keeps your home by
default. Select **Also delete my home folder** to erase it. For nix-wasm, Reset
clears both MMU and NOMMU installations. **Roll Back Linux…** is available
for nix-wasm. Debian currently supports a single CPU. Wayland apps draw OpenGL on your computer's GPU. Apps that require Vulkan are unsupported.

## The /mnt/yore mount

Your desktop's files are available inside Linux at `/mnt/yore`. This lets you read and work with the same files you see in
the rest of the system from the Linux command line.

This is an advanced tool aimed at people comfortable with a Unix shell.

## nix-wasm X11 apps (XChat, xeyes)

The guest runs a rootless X11 compositor (`sommelier -X` on `DISPLAY=:1`).
The guest image exports `DISPLAY` and `GDK_USE_XSHM=0` from `/etc/profile`
(the kernel has no SysV shm, so MIT-SHM would crash GDK). `:1` is a standing
X server — Ctrl-C of `xeyes` must not take the display down with it. A bare
`xchat` just works:

    xeyes
    xchat --url=irc://irc.buzz.internal:6667/#yore

XChat talks to the **Buzz IRC proxy** on the guest LAN — the same endpoint
as mIRC/irssi: `irc.buzz.internal:6667` or `10.0.2.1:6667`. `JOIN #slug`
joins a Buzz room; `PRIVMSG` nicks are live peers. Dismiss XChat's GTK
"running as root" warning with OK before the main window appears.
