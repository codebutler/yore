// Which edition a trip may show without asking the user anything. A trip
// that opens never installs a disc (the Setup wizard is the user's own
// choice, from Layers): it is shown on an edition only when that edition's
// disc is installed and current, or when it is the built-in map or the
// road-less one (NO_ROADS), which need no disc. Pure over
// injected seams, so it loads headless.

import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { editionsOf, NO_ROADS } from "./catalog.ts";
import {
  choiceFromEdition,
  editionInEffect,
  shownEdition,
  type MapChoice,
  type PublishedLookup,
} from "./map-choice.ts";

export interface ShowEditionSeams<T> {
  /** Whether the edition's disc is installed and current (a stale disc
   *  would open the Setup wizard to update it). */
  installed(id: string): Promise<boolean>;
  /** Loads an installed edition (mounting its disc, which is instant). */
  load(id: string): Promise<T>;
}

/** The edition's data when it may be shown without installing anything,
 *  else null. */
export async function loadShownEdition<T>(
  id: string,
  seams: ShowEditionSeams<T>,
): Promise<T | null> {
  if (id !== "base" && id !== NO_ROADS && !(await seams.installed(id))) return null;
  return seams.load(id);
}

/** What showing a choice does: install the edition in effect first (only
 *  when the user asked, `install`, and only when it is not installed and
 *  current), else show what map-choice.ts `shownEdition` says. */
export type ChoiceStep =
  | { readonly kind: "install"; readonly edition: string }
  | { readonly kind: "show"; readonly edition: string };

export function choiceStep(
  c: MapChoice,
  current: (id: string) => boolean,
  published: PublishedLookup,
  install: boolean,
): ChoiceStep {
  const inEffect = editionInEffect(c, published);
  if (install && inEffect !== null && inEffect !== "base" && !current(inEffect))
    return { kind: "install", edition: inEffect };
  return { kind: "show", edition: shownEdition(c, current, published) };
}

export interface ChoiceLoadSeams<T> {
  /** Installs (Setup) or updates the edition, then loads it. */
  install(id: string): Promise<T>;
  /** Loads an installed edition, or "base" / NO_ROADS. */
  load(id: string): Promise<T>;
}

/** What loading a choice's step gave. A failure carries the map to put up in
 *  its place, if any: a year whose disc cannot be read is road-less, never
 *  the map shown before (it may be a newer edition's, or the built-in
 *  highways). */
export type ChoiceLoad<T> =
  | { readonly kind: "shown"; readonly data: T; readonly choice?: MapChoice }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly error: unknown; readonly fallback: T | null };

/**
 * Loads what `step` says for choice `c`, the map now showing `onMap`. On a
 * failure (not a cancel) under a year, the road-less map is loaded in its
 * place unless it is already up; Detailed and the built-in map keep what
 * they have.
 */
export async function loadChoice<T>(
  c: MapChoice,
  step: ChoiceStep,
  onMap: string,
  seams: ChoiceLoadSeams<T>,
): Promise<ChoiceLoad<T>> {
  try {
    if (step.kind === "show") return { kind: "shown", data: await seams.load(step.edition) };
    try {
      return { kind: "shown", data: await seams.install(step.edition) };
    } catch (error) {
      if (!(error instanceof CancelError)) throw error;
      // Grouped Setup may finish with a different year's disc. Only a disc
      // installed by this wizard in the requested region can change the map.
      const other =
        c.region && [...editionsOf(c.region)].reverse().find((e) => error.installed.includes(e.id));
      if (!other) return { kind: "cancelled" };
      return {
        kind: "shown",
        data: await seams.load(other.id),
        choice: choiceFromEdition(other.id, c.year),
      };
    }
  } catch (error) {
    if (error instanceof CancelError) return { kind: "cancelled" };
    let fallback: T | null = null;
    if (c.map === "year" && onMap !== NO_ROADS)
      try {
        fallback = await seams.load(NO_ROADS);
      } catch (e) {
        console.warn("atlas: the road-less map failed to load", e);
      }
    return { kind: "failed", error, fallback };
  }
}
