// The desktop picture preference: which picture file covers the desktop
// background, and how it fits the screen. Stored as JSON under
// "yore.desktop.picture"; no picture (the default) is the shell's
// blueprint grid. The shell's background (shell/desktop/blueprint.ts)
// draws it and follows the bus property below.

import { property } from "../../bus.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";

/** How a desktop picture fits the screen: "fill" crops it to cover the desktop, "fit" shows all of it, "stretch" distorts it to the desktop's shape. */
export type DesktopPictureFit = "fill" | "fit" | "stretch";

/** A picture covering the desktop. */
export interface DesktopPicture {
  /** The picture file's path. */
  readonly path: string;
  /** How it fits the screen. */
  readonly fit: DesktopPictureFit;
}

export const DESKTOP_PICTURE_KEY = "yore.desktop.picture";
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
  const { path, fit } = value as { path?: unknown; fit?: unknown };
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  return { path, fit: parseFit(fit) };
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
  const current = desktopPictureProp.get();
  if (current?.path === picture?.path && current?.fit === picture?.fit) return;
  desktopPictureProp.set(picture);
}

/** Covers the desktop with the picture file at `path`, fitted as `fit` (else as the last picture was). */
export function setDesktopPicture(path: string, fit?: DesktopPictureFit): void {
  if (!path) return store(null);
  store({ path, fit: parseFit(fit ?? desktopPictureProp.get()?.fit) });
}

/** Takes the picture off the desktop, back to the blueprint grid. */
export function clearDesktopPicture(): void {
  store(null);
}

/** Changes how the desktop picture fits the screen (nothing when there is none). */
export function setDesktopPictureFit(fit: DesktopPictureFit): void {
  const current = desktopPictureProp.get();
  if (current) store({ path: current.path, fit: parseFit(fit) });
}
