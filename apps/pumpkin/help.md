# Pumpkin

Palm OS running directly inside Yore via [PumpkinOS](https://github.com/migueletto/PumpkinOS) compiled to WebAssembly — complete with native Launcher, Preferences, Command shell, Graffiti Dynamic Input Area (DIA), and a Motorola 68k emulator for classic `.prc` applications.

## Display modes

Click the **Pumpkin** window titlebar (or press `Ctrl+Shift+P` / `⌘+Shift+P`) to open the command palette and switch between:

- **Desktop Mode (800×600)** — spacious multi-window Palm desktop (default). Right-click a PalmOS window to raise it to the front, and right-drag to move it around the desktop.
- **Handheld Mode (Graffiti DIA)** — classic `320×544` Palm PDA screen with the virtual Graffiti writing area and hardware buttons along the bottom.

Your mode choice is saved across launches.

## Bundled apps

On first launch, Pumpkin seeds:

- **PumpkinOS system apps (GPL v3):** Launcher, Preferences, Command shell, BOOT, and CompatDB.
- **Open-source 68k starter apps:** Vexed (`vexed-hires.prc` + `Classic Levels.pdb`, GPL v2) and EasyCalc (`calc_en.prc`, GPL v2 + `MathLib.prc`, LGPL).

*(The proprietary PalmSource classic PIM apps are not included.)*

## Installing `.prc` and `.pdb` files

- **Double-click a `.prc` file** in Filer (or use **Open With ▸ Pumpkin** for `.pdb` databases) to deploy it into PumpkinOS.
- Or choose **Install PRC / PDB…** from the window titlebar palette.

## Storage

Palm storage (`/vfs/app_storage` and `/vfs/app_card`) persists in `/Home/Library/pumpkin/`. Use **Open Palm Folder** in the titlebar palette to inspect or back up your Palm databases in Filer.
