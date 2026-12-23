// The desktop picture preference: which picture file covers the desktop
// background, an optional other one for dark mode, and how it fits the
// screen. Stored as JSON under
// "yore.desktop.picture"; no picture (the default) is the shell's
// blueprint grid. The shell's background (shell/desktop/blueprint.ts)
// draws it and follows the bus property below.

import { systemPreference } from "../../../platform/system-preferences.ts";
import { property } from "../../bus.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";

/** How a desktop picture fits the screen: "fill" crops it to cover the desktop, "fit" shows all of it, "stretch" distorts it to the desktop's shape. */
export type DesktopPictureFit = "fill" | "fit" | "stretch";

/** A picture covering the desktop, with an optional other picture for dark mode. */
export interface DesktopPicture {
  /** The picture file's path (in light mode, and in dark mode when `dark` is absent). */
  readonly path: string;
  /** The picture file shown in dark mode instead, when there is one. */
  readonly dark?: string;
  /** How it fits the screen. */
  readonly fit: DesktopPictureFit;
}

/** The picture file a desktop picture shows in a colour scheme. */
export function pictureFor(picture: DesktopPicture, scheme: "light" | "dark"): string {
  return scheme === "dark" && picture.dark ? picture.dark : picture.path;
}

function samePicture(a: DesktopPicture | null, b: DesktopPicture | null): boolean {
  return a?.path === b?.path && a?.dark === b?.dark && a?.fit === b?.fit;
}

export const DESKTOP_PICTURE_KEY = systemPreference("yore.desktop.picture");
export const DESKTOP_PICTURE_FITS: readonly DesktopPictureFit[] = ["fill", "fit", "stretch"];

/** A stored or requested fit as a fit; anything unknown is "fill". */
export function parseFit(value: unknown): DesktopPictureFit {
  return DESKTOP_PICTURE_FITS.includes(value as DesktopPictureFit)
    ? (value as DesktopPictureFit)
    : "fill";
}

/** The stored JSON as a picture, or null when there is none or it is not one. */
export function parseDesktopPicture(raw: string | null): DesktopPicture | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const { path, dark, fit } = value as { path?: unknown; dark?: unknown; fit?: unknown };
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  const picture = { path, fit: parseFit(fit) };
  return typeof dark === "string" && dark.startsWith("/") ? { ...picture, dark } : picture;
}

/** The picture covering the desktop, or null for the blueprint. */
export const desktopPictureProp = property<DesktopPicture | null>(
  "yore.appearance.desktopPicture",
  null,
);

/** Reads the stored picture into the property (the shell does, at boot). */
export function restoreDesktopPicture(): DesktopPicture | null {
  const picture = parseDesktopPicture(readLocalStorage(DESKTOP_PICTURE_KEY));
  desktopPictureProp.set(picture);
  return picture;
}

function store(picture: DesktopPicture | null): void {
  if (picture) writeLocalStorage(DESKTOP_PICTURE_KEY, JSON.stringify(picture));
  else removeLocalStorage(DESKTOP_PICTURE_KEY);
  if (samePicture(desktopPictureProp.get(), picture)) return;
  desktopPictureProp.set(picture);
}

/**
 * Covers the desktop with the picture file at `path`, fitted as `fit` (else as the last picture was).
 *
 * A dark-mode picture already set stays.
 */
export function setDesktopPicture(path: string, fit?: DesktopPictureFit): void {
  if (!path) {
    store(null);
    return;
  }
  const current = desktopPictureProp.get();
  const picture = { path, fit: parseFit(fit ?? current?.fit) };
  store(current?.dark ? { ...picture, dark: current.dark } : picture);
}

/**
 * Shows the picture file at `path` on the desktop while the desktop is in dark mode.
 *
 * With no picture set yet, it becomes the picture for both modes.
 */
export function setDarkDesktopPicture(path: string): void {
  const current = desktopPictureProp.get();
  if (!current) {
    setDesktopPicture(path);
    return;
  }
  store({ path: current.path, dark: path, fit: current.fit });
}

/** Shows the same desktop picture in dark mode as in light mode. */
export function clearDarkDesktopPicture(): void {
  const current = desktopPictureProp.get();
  if (current) store({ path: current.path, fit: current.fit });
}

/** Takes the picture off the desktop (in both modes), back to the blueprint grid. */
export function clearDesktopPicture(): void {
  store(null);
}

/** Changes how the desktop picture fits the screen (nothing when there is none). */
export function setDesktopPictureFit(fit: DesktopPictureFit): void {
  const current = desktopPictureProp.get();
  if (current) store({ ...current, fit: parseFit(fit) });
}
