# Filer

Filer browses every file Yore can reach: your Home folder, the apps, the
system, mounted volumes, and the computers around you under **Neighbors**.

## Neighbors

**Neighbors** lists the computers you can reach: YoreNet peers, and file
servers that ask you to sign in. They all work the same way. You connect to
a computer, it shows the folders it shares as **volumes**, and you mount the
ones you open. A computer is not contacted until you open it.

Your own computer is listed too while file sharing is on. It is always
connected and its shared folders are always there; nothing on it needs to be
mounted or ejected.

### Connecting

Opening a computer (double-click, **Enter**, choosing it in the sidebar, or
clicking it in column view) connects to it. A YoreNet peer asks for no
sign-in, so opening it is all it takes. Looking at the Neighbors folder or the
sidebar never opens a connection by itself. While a computer is not connected,
its folder says so and offers the one thing to do next:

| You see                          | What it means                                  |
| -------------------------------- | ---------------------------------------------- |
| Connecting to …                  | Filer is reaching it now                       |
| … is not connected (Connect)     | It is there; open it or press Connect          |
| … needs you to sign in (Sign In…) | It asked for a name and password               |
| … could not be reached (Try Again) | It did not answer; the reason is shown below |
| … is not sharing anything        | Connected, but it offers no volumes            |

### Signing in

When a computer asks, a sheet opens on the window you were working in.
Choose **Guest** or **Registered User** (only the ways that computer offers
are shown), enter your name and password, and press **Connect**. If the
password is refused, the sheet says so and keeps your name. A computer that
lets guests in is tried as a guest first, quietly; you are asked to sign in
only when a guest would see nothing there.

Passwords are kept only while you stay connected, never saved, and are
forgotten when you disconnect. To sign in as someone else, right-click the
computer and choose **Sign In As…**.

### Volumes

A connected computer lists its **volumes** (a YoreNet peer's are its shared
folders). A volume you can open is **mounted**; one that is not is drawn
dimmed, and opening it mounts it (asking for its own password if it has one).
A volume with a lock can be read but not changed. On a YoreNet peer you can
add new files directly inside a shared folder; the peer keeps what it has.

A mounted volume also appears in the sidebar beside your other volumes.
That row is a shortcut to the same place under Neighbors, not a copy.

Following a `yfp://` link, or opening an alias, a desktop icon or a startup
item that points into Neighbors, connects and mounts what it needs on its
own. Recent documents on a share are listed only while it is mounted, like
those on a disc. If the computer cannot be reached, Filer opens its folder instead, which
says why. A program that reads Neighbors without you asking (a script, a
guest computer, the Terminal's `ls`) sees an unmounted volume as empty and
never contacts the computer.

Mounts last for the session: after you reload, nothing is mounted until you
open it again.

### Ejecting and disconnecting

- **Eject** a volume from its right-click menu, in the folder or in the
  sidebar. Ejecting the last mounted volume of a computer disconnects it.
- **Disconnect** a computer from its right-click menu to eject all of its
  volumes at once.
- If a computer closes the connection itself, its volumes disappear from
  the sidebar and a notice tells you which ones.

In a Terminal, `mount /Neighbors/<computer>/<volume>` mounts a volume
(connecting first when the computer needs no sign-in), `mount` alone lists
what is mounted, and `umount` ejects it. The Terminal never shows a sign-in
sheet; sign in from Filer first.

Calendar keeps the shares of your subscriptions mounted while it runs (they
show in the sidebar), and lets go when it quits. Ejecting one stops its
updates until you open Calendar or choose **Refresh** again.
