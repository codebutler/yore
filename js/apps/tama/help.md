# Tama

The original 1996 Tamagotchi P1 keychain pet, emulated cycle-accurately with
[TamaLIB](https://github.com/jcrona/tamalib). This is the real thing — the
actual program the device ran, not a re-creation (that's the Egg app). Open
it and the egg is already hatching; no setup.

## Caring for the pet

- **A** (left) — select an icon on the bezel.
- **B** (middle) — confirm / execute; also shows the clock from the idle
  screen.
- **C** (right) — cancel / back.

Keyboard: `A` / `S` / `D` or `←` / `↓` / `→`. Hold the on-screen buttons for
the press-and-hold interactions (setting the clock).

The bezel icons — feed, light, play, medicine on top; bathroom, meter,
discipline, attention below — light up exactly as on the device.

## Time, saving, and resets

The pet runs (and beeps — mute in the status bar) while Tama is open, and its
state is snapshotted automatically every few seconds and on quit, so closing
the app freezes time for the pet; reopening resumes where it left off. If the
window is left closed for more than a wink, the pet doesn't age — unlike 1997,
nobody dies while you're at school.

**Reset** in the status bar restarts the ROM from scratch (a new egg), same
as poking the reset hole on the back of the device.

## A different ROM

Tama ships with the P1 program and boots it automatically. If you'd rather run
a different dump, double-click a `.b` ROM file and choose _Open With ▸ Tama_ —
it's copied into `/Home/Library/Tama/` and takes over from the bundled one.
