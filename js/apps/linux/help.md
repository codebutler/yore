# Linux

A real Linux system running in your browser. It boots a BusyBox userland on
a genuine Linux kernel and gives you a terminal to work in.

## Using it

- Type standard shell commands at the prompt, just like any Linux terminal.
- BusyBox provides the common Unix utilities (`ls`, `cat`, `cd`, and so on).
- Use the Linux tray menu's **Memory Mode** submenu to choose **MMU** or
  **NOMMU**. MMU provides virtual memory and real `fork`; NOMMU uses the
  smaller single-address-space process model and is the default. Each mode's
  image and installed system disk are retained independently, so switching
  modes cannot boot one mode's userspace with the other mode's kernel.
- Changing mode shuts down a running guest. Open a new Linux terminal to boot
  the selected mode.

## The /mnt/yore mount

Your desktop's files are available inside Linux at `/mnt/yore`, shared over
the 9P protocol. This lets you read and work with the same files you see in
the rest of the system from the Linux command line.

This is an advanced tool aimed at people comfortable with a Unix shell.

## X11 apps (XChat, xeyes)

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
