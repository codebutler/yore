# WASM-4

A fantasy console for playing tiny cartridge games. Cartridges are small
self-contained `.wasm` files that run in the WASM-4 runtime.

## Running it

Launch WASM-4 and load a cartridge to play. Click the window to give it
keyboard focus.

## Controls

WASM-4 games use a simple gamepad layout mapped to the keyboard:

- **Arrow keys** — directional pad.
- **X** and **Z** — the two action buttons.

Exact button use varies from game to game.

## Toolbar and commands

- **Open Cartridge…** (Ctrl/⌘+O) loads a `.wasm` from Files; **Back to
  Launcher** returns to the game list.
- **Save**, **Load** and **Restart** (keys 2, 4 and R) work while a cartridge
  plays. A game that uses one of those keys keeps it.
- Click the title for **Save Screenshot…** and the cartridge disk tools
  (**Import Disk…**, **Export Disk…**, **Clear Disk…**).

## Playing together

The title's **Host Netplay** gives a room code and **Join Netplay…** takes one:
up to four players share one game, the host's. The end of the code stands for
the host's computer, and a guest gets the game from no other. (An older Yore's
codes are shorter and have no such end.)

A guest goes on from where the host is, with the host's cartridge disk. The
guest's own saved disk stays as it was: **Restart** or opening the cartridge
again brings it back. The disk tools work on the guest's own disk meanwhile.

## Notes

- The console has a fixed low resolution with a small color palette — that
  is by design.
