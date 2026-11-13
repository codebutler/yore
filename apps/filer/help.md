# Filer

Filer browses every file Yore can reach: your Home folder, the apps, the
system, mounted volumes, and the computers around you under **Neighbors**.

## Neighbors

**Neighbors** lists the computers you can reach. Some are always ready:
a YoreNet peer shows its shared folders as soon as you open it. Others are
file servers that need a connection first.

### Connecting

Opening a computer (double-click, **Enter**, or choosing it in the sidebar)
connects to it. Nothing else does: looking at the Neighbors folder, the
sidebar or a link never opens a connection by itself. While a computer is
not connected, its folder says so and offers the one thing to do next:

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

A connected file server lists its **volumes**. A volume you can open is
**mounted**; one that is not is drawn dimmed, and opening it mounts it
(asking for its own password if it has one). A volume with a lock can be
read but not changed.

A mounted volume also appears in the sidebar beside your other volumes.
That row is a shortcut to the same place under Neighbors, not a copy.

### Ejecting and disconnecting

- **Eject** a volume from its right-click menu, in the folder or in the
  sidebar. Ejecting the last mounted volume of a computer disconnects it.
- **Disconnect** a computer from its right-click menu to eject all of its
  volumes at once.
- If a computer closes the connection itself, its volumes disappear from
  the sidebar and a notice tells you which ones.

In a Terminal, `mount /Neighbors/<computer>/<volume>` mounts a volume of a
computer you are already signed in to, and `umount` ejects it. The Terminal
never shows a sign-in sheet; sign in from Filer first.
