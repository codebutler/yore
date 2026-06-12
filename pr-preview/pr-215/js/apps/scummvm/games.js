// The bundled freeware games. Pure data — safe to import headless.
// Each entry's files live at vendor/scummvm/games/<id>/<file>; bytes
// are fetched at boot, written into the wasm's MEMFS at /games/<id>,
// and registered in the seeded scummvm.ini so ScummVM's launcher
// lists them (id doubles as engineid/gameid/ini section).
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
