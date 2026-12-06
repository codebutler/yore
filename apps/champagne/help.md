# Champagne

Champagne runs programs from **Mac OS X 10.6 Snow Leopard** as ordinary
windows on your desktop. It doesn't emulate a Mac. It reimplements the Darwin
kernel underneath and runs Apple's own system libraries (Foundation, AppKit,
Core Graphics) unmodified, translating the Intel code to WebAssembly as it goes.

## Opening a program

Double-click **TextEdit**, **Calculator** or **Stickies**, or select one and
click **Open**. Each of the program's windows becomes a window of your desktop,
drawn in Snow Leopard's Aqua style. Its menu bar appears across the top of the
desktop while you work in it.

The first time, Champagne downloads the parts of Mac OS X the program needs
(about 80 MB for TextEdit). Later launches read them from your computer.
To download the whole system for offline use, open **Settings ▸ Add/Remove
Programs** and choose **Make Available Offline** next to *Mac OS X 10.6*.

## Your documents

Documents you save from a program, and its preferences, are kept in
**Home ▸ Library ▸ champagne ▸ Mac**, at the same paths the Mac uses. A
TextEdit document saved to *Documents* is in `Mac/Users/alpine/Documents`.

## Limits

- One program runs at a time.
- Opening and saving use the Mac's own panels; they don't reach your desktop's
  folders yet. Copy and paste with other programs, and the network, are not
  available yet.
- Quitting from the taskbar ends the program at once, without asking to save.
  Use the program's own **Quit** (⌘Q) to be asked.
