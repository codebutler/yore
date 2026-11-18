// Which edition a trip may show without asking the user anything. A trip
// that opens never installs a disc (the Setup wizard is the user's own
// choice, from Layers): it is shown on an edition only when that edition's
// disc is installed and current, or when it is the built-in map or the
// road-less one (NO_ROADS), which need no disc. Pure over
// injected seams, so it loads headless.

import { NO_ROADS } from "./catalog.ts";
import {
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
