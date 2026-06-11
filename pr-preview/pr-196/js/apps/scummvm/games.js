// The bundled freeware games. Pure data — safe to import headless.
// Each entry's files live at vendor/scummvm/games/<id>/<file>; bytes
// are fetched on launch and written into the wasm's MEMFS, then
// ScummVM is started with --auto-detect against that directory.
// `bytes` is the total download size, used for launch progress.

export const GAMES = [
  {
    id: "sky",
    label: "Beneath a Steel Sky",
    year: 1994,
    developer: "Revolution Software",
    files: ["sky.dnr", "sky.dsk"],
    bytes: 8841999,
  },
  {
    id: "queen",
    label: "Flight of the Amazon Queen",
    year: 1995,
    developer: "Interactive Binary Illusions",
    files: ["queen.1"],
    bytes: 22677657,
  },
  {
    id: "lure",
    label: "Lure of the Temptress",
    year: 1992,
    developer: "Revolution Software",
    files: ["disk1.vga", "disk2.vga", "disk3.vga", "disk4.vga"],
    bytes: 2595840,
  },
];

export function gameById(id) {
  return GAMES.find((g) => g.id === id) || null;
}
