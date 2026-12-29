// Every wallpaper and screen saver of Yore's, as this program runs them.
interface Visual {
  readonly start: () => void;
  readonly stop: () => void;
  readonly isActive: () => boolean;
}

export const VISUALS: Readonly<Record<string, () => Promise<{ create(): Visual }>>> = {
  "bouncing-logo": () => import("../../../../apps/bouncing-logo/index.ts"),
  conway: () => import("../../../../apps/conway/index.ts"),
  crosshair: () => import("../../../../apps/crosshair/index.ts"),
  "flying-toasters": () => import("../../../../apps/flying-toasters/index.ts"),
  "hud-grid": () => import("../../../../apps/hud-grid/index.ts"),
  mandelbrot: () => import("../../../../apps/mandelbrot/index.ts"),
  matrix: () => import("../../../../apps/matrix/index.ts"),
  pipes: () => import("../../../../apps/pipes/index.ts"),
  snow: () => import("../../../../apps/snow/index.ts"),
  sonar: () => import("../../../../apps/sonar/index.ts"),
  starfield: () => import("../../../../apps/starfield/index.ts"),
  turing: () => import("../../../../apps/turing/index.ts"),
};
