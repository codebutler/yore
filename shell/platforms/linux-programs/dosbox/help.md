# DOSBox

Runs programs for DOS. Each runs in a window of its own, with its own name
and icon, and goes on when you close this one.

DOSBox itself comes from this system's software repositories. If it is not
installed yet, Yore offers to install it the first time you start something.

## Adding a game

- **Add Game…** takes an archive (`.zip`, `.7z`, `.rar`, `.lzh`) or a program
  (`.exe`, `.com`, `.bat`). An archive is unpacked to a folder of its own in
  your Games folder.
- **Add Folder…** takes a game that is in a folder already. It stays there. The
  folder has to be the game's alone, not Downloads or the top of a USB drive.
  One that is on another computer is copied to your Games folder.
- Double-click a `.com` or `.bat` file in Filer, or use **Open With ▸ DOSBox**
  on an `.exe` or an archive: it is added and started.

A game sees one disk, `C:`, which is its own folder, and nothing else of
yours, and no network. What it saves is there. **Show Folder** opens it.

## DOS Prompt

Starts at `C:\>` with a disk that is kept. **Show Folder** opens that disk, to
put files on it.

## Settings

Pick a game to change how it runs. A game that is too fast wants a slower
computer: choose an older one under **Speed**. **Start** chooses which of a
game's programs runs; run its setup program once to choose its sound card
(address 220, interrupt 7, DMA 1 and 5). **Arguments** are what you would type
after the program's name. **Old proportions** makes the picture as tall as it
was on the 4:3 screens of the time.

New settings count from the next start.

**In Start menu** lists the game there, beside your other programs.

## Keys while a game runs

| Keys | What they do |
|---|---|
| `Alt+Enter` | Full screen, and back |
| `Ctrl+F10` | Gives the mouse back |
| `Ctrl+F11`, `Ctrl+F12` | Slower, faster |
| `Ctrl+F9` | Ends DOSBox |
