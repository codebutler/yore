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

A window's yellow button (or **Window ▸ Minimize**, ⌘M) minimizes it to the
taskbar, like any window of your desktop; click it there to bring it back.

The first time, Champagne downloads the parts of Mac OS X the program needs
(about 80 MB for TextEdit). Later launches read them from your computer.
To download the whole system for offline use, open **Settings ▸ Add/Remove
Programs** and choose **Make Available Offline** next to *Mac OS X 10.6*.

## Your files

Your whole desktop's files are a disk on the Mac named **Yore**, under
*Devices* in every Open and Save panel (`/Volumes/Yore`). Its *Home* folder is
your Home: a TextEdit document saved to **Yore ▸ Home ▸ Documents** is in your
Documents folder, where Filer and your other programs see it. Saving keeps
the file the same file, so its name, icon, place on the desktop and version
history stay. Only what your desktop lets programs change can be changed;
the rest of the disk is read-only.

To open a file of yours in TextEdit, right-click it and choose **Open With ▸
Champagne** (plain text, RTF, HTML, Word and OpenDocument files).

Documents saved inside the Mac itself (its own *Documents* folder), and the
programs' preferences, are kept in **Home ▸ Library ▸ champagne ▸ Mac**, at
the same paths the Mac uses.

## Limits

- One program runs at a time, and **Open With** can't hand a program that is
  already running another document: quit it first.
- A file you have open in one of your desktop's own editors doesn't show what
  TextEdit saved until you open it again.
- Copy and paste with other programs, and the network, are not available yet.
- Quitting from the taskbar ends the program at once, without asking to save.
  Use the program's own **Quit** (⌘Q) to be asked.
