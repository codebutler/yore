// The desktop's blueprint: the background and its 10px cell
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
// replaces the lines: on each screen an Image of its size, fitted as the user
// chose, over the same background (which shows in a "fit" picture's
// margins). A picture with a dark-mode file swaps to it when the colour
// scheme does. A picture that cannot load falls back to the lines, and so
// does one whose file is deleted; a renamed or moved /Home picture is followed.
// Desktop toys mount above this layer, so a see-through toy shows the picture.
//
// The root keeps the id "grid": e2e scripts hide `#grid` to isolate a window.

import { Box, Color, Image } from "../../sdk/gui/toolkit.ts";
import {
  desktopPictureProp,
  pictureFor,
  restoreDesktopPicture,
  setDarkDesktopPicture,
  setDesktopPicture,
  type DesktopPicture,
  type DesktopPictureFit,
} from "../../sdk/system/appearance/internal/desktop-picture.ts";
import { onScreensChange, ownScreens } from "../../sdk/platform/screens.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { folder } from "../../sdk/system/files.ts";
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
  const root = new Box().controlId("grid").fixed().left(0).top(0).z(0).noPointer().clip();
  let lines: Box[] = [];
  let spec: DesktopPicture | null = null;
  const currentPicture = () => spec;
  // The picture file on screen now: the light or the dark one.
  let shown: { path: string; images: Image[] } | null = null;
  // Files that failed to load (or are gone): the lines show in their place
  // until the user picks another picture.
  const failed = new Set<string>();
  // One rename/delete watch per /Home file the picture names.
  const follows = new Map<string, () => void>();

  const scheme = () =>
    environment.services.preferences.read().colorScheme === "dark" ? "dark" : "light";

  // Brings the shown picture in line with the setting and the colour scheme.
  function update() {
    const path = spec ? pictureFor(spec, scheme()) : null;
    // Disposed once it has left the root (after the paint below).
    let retired: Image[] = [];
    if (shown && shown.path !== path) {
      retired = shown.images;
      shown = null;
    }
    if (path && !shown) shown = { path, images: [] };
    syncFollows();
    paint();
    for (const image of retired) image.dispose();
  }

  function pictureImage(path: string): Image {
    const image = new Image()
      .alt("")
      .absolute()
      .onError(() => {
        if (disposed || failed.has(path) || !shown?.images.includes(image)) return;
        console.warn("[desktop-picture] could not load", path);
        failed.add(path);
        paint();
      });
    return image;
  }

  /** Where the picture shows: the whole desktop, or each of its screens. */
  function parts() {
    const own = ownScreens();
    return own.length > 1 ? own : [{ left: 0, top: 0, ...environment.services.geometry.read() }];
  }

  function syncFollows() {
    // Only the user's own pictures (under home) are followed for renames.
    const pictures = [spec?.path, spec?.dark].filter((p): p is string => !!p);
    const home = pictures.length ? `${folder("home")}/` : null;
    const wanted = new Set(pictures.filter((p) => home !== null && p.startsWith(home)));
    for (const [path, stop] of follows)
      if (!wanted.has(path)) {
        stop();
        follows.delete(path);
      }
    for (const path of failed) if (path !== spec?.path && path !== spec?.dark) failed.delete(path);
    for (const path of wanted) if (!follows.has(path)) follows.set(path, follow(path));
  }

  // A /Home picture moves with its file (renamed, moved, put in the Trash);
  // a deleted one leaves the lines. /System pictures never move.
  function follow(path: string): () => void {
    let active = true;
    let stop: () => void = () => {};
    void import("../../sdk/system/files.ts").then(async (files) => {
      const { followById } = await import("../../sdk/system/files/follow.ts");
      const entry = await files.stat(path).catch(() => null);
      if (!active) return;
      if (!entry?.id) {
        failed.add(path);
        paint();
        return;
      }
      stop = followById(files, entry.id, {
        onPath: (next) => {
          if (!next || !spec) return;
          if (spec.path === path) setDesktopPicture(next, spec.fit);
          if (currentPicture()?.dark === path) setDarkDesktopPicture(next);
        },
        onGone: () => {
          failed.add(path);
          paint();
        },
      });
    });
    return () => {
      active = false;
      stop();
    };
  }

  function paint() {
    const { width, height } = environment.services.geometry.read();
    const { palette, colorScheme } = environment.services.preferences.read();
    root
      .w(width)
      .h(height)
      .background(Color.rgb(...palette.desktop.rgb));
    if (shown && !failed.has(shown.path)) {
      // Re-asking for the file's URL keeps a /Home picture's object URL
      // alive (the VFS revokes one left unasked for 5 minutes); for the same
      // URL nothing reloads.
      const { path, images } = shown;
      const places = parts();
      const fewer = images.splice(places.length);
      for (const [at, place] of places.entries()) {
        const image = (images[at] ??= pictureImage(path));
        if (spec) image.fit(IMAGE_FIT[spec.fit]);
        image.left(place.left).top(place.top).w(place.width).h(place.height).file(path);
      }
      for (const box of lines) box.dispose();
      lines = [];
      root.replaceChildren([...images]);
      for (const image of fewer) image.dispose();
      return;
    }
    const dark = colorScheme === "dark";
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
    for (const stop of follows.values()) stop();
    follows.clear();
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
    spec = restoreDesktopPicture();
    update();
    cleanups.push(
      desktopPictureProp.on((next) => {
        if (disposed) return;
        spec = next;
        update();
      }),
    );
    // Cleanups run in reverse: the picture goes after the mount (and the
    // root with it), since a failed picture is not the root's child.
    cleanups.push(() => {
      for (const image of shown?.images ?? []) image.dispose();
      shown = null;
    });
    const mount = environment.mount(root);
    cleanups.push(() => {
      mount.dispose();
    });
    // A colour-scheme change repaints the lines and may swap the picture.
    cleanups.push(
      environment.services.preferences.subscribe(() => {
        if (!disposed) update();
      }),
    );
    cleanups.push(
      environment.services.geometry.subscribe(() => {
        if (!disposed) paint();
      }),
    );
    // The screens may change under a desktop that stays as large.
    let placed = JSON.stringify(ownScreens());
    cleanups.push(
      onScreensChange(() => {
        const now = JSON.stringify(ownScreens());
        if (disposed || now === placed) return;
        placed = now;
        if (shown) paint();
      }),
    );
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
