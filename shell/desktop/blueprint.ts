// The desktop's blueprint: the button-coloured background and its 10px cell
// grid, drawn even with no wallpaper. It is the shell's own background, under
// every desktop visual (a wallpaper mounts after it at the same z, so it
// draws over it; a see-through made wallpaper shows it). It used to be the
// shared canvas-grid scene that wallpapers also drew into (registerLayer),
// retired in G5 once every wallpaper had its own layer.
//
// Each line is a 1px Box in the accent at half the line's opacity. The old
// canvas drew a 0.5px line centred half a pixel in, which antialiases to
// exactly that: one pixel (or, at 2x, two device pixels) at half coverage.
// Boxes keep the accent a token the renderer resolves — an accent change
// repaints them with no code here — and every renderer draws them, the
// native Skia desktop included. Dark mode lightens the lines, so a
// colour-scheme change rebuilds them; a resize does too.
//
// A desktop picture (Settings ▸ Appearance, `Appearance.desktopPicture`)
// replaces the lines: one Image the size of the desktop, fitted as the user
// chose, over the same button colour (which shows in a "fit" picture's
// margins). A picture that cannot load falls back to the lines, and so does
// one whose file is deleted; a renamed or moved /Home picture is followed.
// Desktop toys mount above this layer, so a see-through toy shows the picture.
//
// The root keeps the id "grid": e2e scripts hide `#grid` to isolate a window.

import { Box, Color, Image } from "../../sdk/gui/toolkit.ts";
import {
  desktopPictureProp,
  restoreDesktopPicture,
  setDesktopPicture,
  type DesktopPicture,
  type DesktopPictureFit,
} from "../../sdk/system/appearance/internal/desktop-picture.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { CELL } from "../../sdk/system/windows/internal/state.ts";

/** The grid's line opacity in each colour scheme (the accent at this alpha,
 *  drawn half a pixel wide). */
const LINE_ALPHA = { light: 0.12, dark: 0.09 } as const;

/** Where the grid's lines go on a width × height desktop: one every cell. */
export function blueprintLines(width: number, height: number): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = 0; x < width; x += CELL) xs.push(x);
  for (let y = 0; y < height; y += CELL) ys.push(y);
  return { xs, ys };
}

/** How the Image widget realizes each desktop picture fit. */
export const IMAGE_FIT: Readonly<Record<DesktopPictureFit, "cover" | "contain" | "fill">> = {
  fill: "cover",
  fit: "contain",
  stretch: "fill",
};

/** Mounts the blueprint behind everything; dispose takes it down. */
export function createDesktopBackground(environment: UiEnvironment): { dispose(): void } {
  const root = new Box()
    .controlId("grid")
    .fixed()
    .left(0)
    .top(0)
    .z(0)
    .noPointer()
    .clip()
    .background(Color.button);
  let lines: Box[] = [];
  let picture: { spec: DesktopPicture; image: Image } | null = null;
  // The path that failed to load (or whose file is gone): the lines show
  // until the user picks another picture.
  let failedPath: string | null = null;
  let unfollow: () => void = () => {};

  function showPicture(spec: DesktopPicture | null) {
    if (spec?.path === picture?.spec.path && spec?.fit === picture?.spec.fit) return;
    const samePath = !!spec && spec.path === picture?.spec.path;
    // Disposed once it has left the root (after the paint below).
    let retired: Image | null = null;
    if (picture && !samePath) {
      retired = picture.image;
      picture = null;
    }
    if (!samePath) {
      unfollow();
      unfollow = () => {};
      failedPath = null;
    }
    if (spec) {
      if (picture) {
        picture.image.fit(IMAGE_FIT[spec.fit]);
        picture.spec = spec;
      } else {
        const path = spec.path;
        const image = new Image()
          .alt("")
          .absolute()
          .left(0)
          .top(0)
          .fit(IMAGE_FIT[spec.fit])
          .onError(() => {
            if (disposed || picture?.image !== image) return;
            console.warn("[desktop-picture] could not load", path);
            failedPath = path;
            paint();
          })
          .file(path);
        picture = { spec, image };
        follow(path);
      }
    }
    paint();
    retired?.dispose();
  }

  // A /Home picture moves with its file (renamed, moved, put in the Trash);
  // a deleted one leaves the lines. /System pictures never move.
  function follow(path: string) {
    if (!path.startsWith("/Home/")) return;
    let active = true;
    let stop: () => void = () => {};
    unfollow = () => {
      active = false;
      stop();
    };
    void import("../../sdk/system/files.ts").then(async (files) => {
      const { followById } = await import("../../sdk/system/files/follow.ts");
      const entry = await files.stat(path).catch(() => null);
      if (!active) return;
      if (!entry?.id) {
        failedPath = path;
        paint();
        return;
      }
      stop = followById(files, entry.id, {
        onPath: (next) => {
          if (next && picture?.spec.path === path) setDesktopPicture(next, picture.spec.fit);
        },
        onGone: () => {
          failedPath = path;
          paint();
        },
      });
    });
  }

  function paint() {
    const { width, height } = environment.services.geometry.read();
    root.w(width).h(height);
    if (picture && failedPath !== picture.spec.path) {
      // Re-asking for the file's URL keeps a /Home picture's object URL
      // alive (the VFS revokes one left unasked for 5 minutes); for the same
      // URL nothing reloads.
      picture.image.w(width).h(height).file(picture.spec.path);
      for (const box of lines) box.dispose();
      lines = [];
      root.replaceChildren([picture.image]);
      return;
    }
    const dark = environment.services.preferences.read().colorScheme === "dark";
    const line = Color.accent.withOpacity((dark ? LINE_ALPHA.dark : LINE_ALPHA.light) / 2);
    const { xs, ys } = blueprintLines(width, height);
    const old = lines;
    lines = [
      ...xs.map((x) => new Box().absolute().left(x).top(0).w(1).h(height).background(line)),
      ...ys.map((y) => new Box().absolute().left(0).top(y).w(width).h(1).background(line)),
    ];
    root.replaceChildren(lines);
    for (const box of old) box.dispose();
  }

  const cleanups: (() => void)[] = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unfollow();
    const failures: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Desktop background disposal failed");
  };
  try {
    showPicture(restoreDesktopPicture());
    paint();
    cleanups.push(desktopPictureProp.on((next) => !disposed && showPicture(next)));
    // Cleanups run in reverse: the picture goes after the mount (and the
    // root with it), since a failed picture is not the root's child.
    cleanups.push(() => {
      picture?.image.dispose();
      picture = null;
    });
    const mount = environment.mount(root);
    cleanups.push(() => mount.dispose());
    cleanups.push(environment.services.preferences.subscribe(() => !disposed && paint()));
    cleanups.push(environment.services.geometry.subscribe(() => !disposed && paint()));
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
