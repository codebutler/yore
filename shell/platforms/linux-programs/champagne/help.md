# Champagne

Runs programs of **Mac OS X 10.6 Snow Leopard**: TextEdit, Calculator and
Stickies. It is no Mac in a window. Champagne does itself what the kernel of a
Mac did, and Apple's own libraries run on it. Each window of a program is a
window of the desktop. Its menus are in a menu bar at the top of the desktop
while the program is in front.

The engine comes from the software repositories. If it is not installed yet,
Yore offers to install it the first time you start something. Then it offers to
download Mac OS X, which takes about 2 GB to download and 5 GB on the disk. A
download that was stopped goes on where it was.

## Programs

Start one with a double-click. They run side by side, and go on when this window
is closed. **In Start menu** puts one into the Start menu.

A program has a Mac disk of its own, with its settings and what you saved on it.
**Show Folder** shows it, once the program was started. It is in
`~/.local/share/yore/champagne/Macs`.

## Your files

Every Open and Save panel has a disk called **Home**. A program sees your
Desktop, Documents, Downloads, Music, Pictures and Videos folders there, and
nothing else of the computer. It has no network. **Save into one of these
folders.** What you save beside them stays with the program, in
`~/.local/share/yore/champagne/Homes`.

A folder that you share with neighbors is missing there, so that nothing a
program writes reaches them. If the shared one is inside another, such as
Documents, the folder in Documents that leads to it is empty for the program, and
nothing can be saved there.
What you share while a program runs, it still sees until you start it again. A
shared folder that you have since deleted still counts, and can hide the whole
folder it was in: take it off the list of shared folders.

To open a document in TextEdit, choose **Open With ▸ Champagne** in Filer. One
from another folder can be read and not changed: save it under Home to work on
it.

## Limits

- TextEdit takes a document from outside only when it starts. If it is running,
  use its own File menu.
- Only text can be copied between a Mac program and other programs. Paste what
  comes from outside with **Ctrl+V**: Paste in the program's own menu knows only
  what was copied in the program itself or pasted there before.
- There is no sound.
- **Stop** ends a program at once. Choose Quit in its own menu to be asked
  whether to save.

To free the disk of Mac OS X, throw away the folder `System` in
`~/.local/share/yore/champagne`. It is downloaded again when a program needs it.
