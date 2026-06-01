// Mines (v2) manifest — windowed Minesweeper. The v1 fullscreen-wallpaper twin
// (kind:"game") is deferred until the visual-kind mount path exists.
export const manifest = {
  id: "mines",
  title: "Mines",
  label: "Mines",
  icon: "px-bomb",
  kind: "app" as const,
  category: "game" as const,
};
