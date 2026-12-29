// What a site may only do once the user said so: open an app, send a form to
// another site. No header tells a press from a script, so a site can ask at any
// time; the question says who asks for what, a stray Enter answers Cancel, the
// button that agrees waits until the question could be read, there is one question
// at a time, and a site that was refused does not ask again soon.

import type { Window } from "../../../gui/window.ts";
import { now } from "../../../std/time.ts";

/** How long a site that was refused is not asked about again. */
export const QUIET_MS = 5 * 60_000;

let asking = false;
/** site → when the user said no */
const refused = new Map<string, number>();

export interface SiteQuestion {
  title: string;
  message: string;
  /** The button that agrees. */
  yes: string;
  /** The window the site is shown in, and until when it is. */
  parent?: Window | null;
  signal?: AbortSignal;
}

/**
 * `site` is who asks, by its key. "busy": another question is open; "refused": the
 * user said no to this site a moment ago. Neither shows anything.
 */
export async function askForSite(
  site: string,
  { title, message, yes, parent, signal }: SiteQuestion,
): Promise<"yes" | "no" | "busy" | "refused"> {
  for (const [other, at] of refused) if (Math.abs(now() - at) >= QUIET_MS) refused.delete(other);
  if (refused.has(site)) return "refused";
  if (asking) return "busy";
  asking = true;
  try {
    const { messageDialog } = await import("../../dialog.ts");
    // The first button is the one Enter presses.
    const buttons = ["Cancel", yes];
    const answer = await messageDialog(message, {
      title,
      icon: "question",
      buttons,
      agree: [yes],
      parent,
      signal,
    });
    if (answer === yes) return "yes";
    refused.set(site, now());
    return "no";
  } finally {
    asking = false;
  }
}

export function forgetAnswersForTests(): void {
  refused.clear();
}

const LONGEST = 300;

/** An address as a question shows it, nothing unseen in it; null for one too long
 *  to be shown whole, which is not asked about. */
export function shownAddress(address: string): string | null {
  const shown = Array.from(address)
    .map((char) =>
      /[^\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}]/u.test(char)
        ? char
        : encodeURIComponent(char),
    )
    .join("");
  return shown.length > LONGEST ? null : shown;
}
