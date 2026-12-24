// What the window says of each state.
import type {
  SystemUpdatesState,
  UpdateRun,
  WayBack,
} from "../../../../sdk/platform/system-updates.ts";
import { PROCEED, signatureRefused } from "../../../../sdk/platform/native/linux/pacman.ts";
import { byteSize } from "../../../../sdk/std/number-format.ts";

const MINUTE = 60_000;
/** Before this, it is looked for again when the window opens. */
export const FRESH_MS = 60 * MINUTE;

const count = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? "" : "s"}`;

export function ago(then: number, now: number): string {
  const minutes = Math.floor((now - then) / MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${count(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${count(hours, "hour")} ago` : `${count(Math.floor(hours / 24), "day")} ago`;
}

export interface UpdateLook {
  readonly headline: string;
  readonly detail: string;
}

const RUNNING: Readonly<Record<UpdateRun["phase"], string>> = {
  preparing: "Working out what changes…",
  downloading: "Downloading…",
  checking: "Checking the packages…",
  installing: "Installing…",
  finishing: "Finishing…",
};

function runLook(run: UpdateRun, previous: string | null): UpdateLook {
  const back = run.kind === "go-back";
  const install = run.kind === "install";
  if (run.outcome === null) {
    if (run.question) return { headline: "Waiting for your answer", detail: "" };
    const far =
      run.phase === "downloading" && (run.total || run.done)
        ? byteSize(run.done) + (run.total ? ` of ${byteSize(run.total)}` : "")
        : run.phase === "installing" && run.total
          ? `${String(run.done)} of ${count(run.total, "package")}`
          : "";
    return {
      headline: back ? "Putting the previous Yore back…" : RUNNING[run.phase],
      detail: [far, run.step].filter(Boolean).join(" · "),
    };
  }
  const what = back ? "Going back" : install ? "The installation" : "The update";
  switch (run.outcome) {
    case "cancelled":
      return { headline: `${what} was cancelled`, detail: "Nothing was changed." };
    case "failed":
      return run.phase === "installing" || run.phase === "finishing"
        ? {
            headline: `${what} didn't finish`,
            detail: `${String(run.done)} of ${count(run.total, "package")} changed.`,
          }
        : { headline: `${what} failed`, detail: "Nothing was changed." };
    case "lost":
      return { headline: "Lost contact with the update", detail: "" };
    case "nothing":
      return {
        headline: install ? "Already installed" : "Everything is up to date",
        detail: "",
      };
    case "done":
      return {
        headline: back ? "Yore is back to the previous version" : `${what} is complete`,
        detail:
          !back && !previous && run.packages.some((each) => each.startsWith("yore-desktop-"))
            ? "You can't go back to an earlier Yore."
            : "",
      };
  }
}

/** What the update leaves to go back to, where that is not simply here. */
export function wayBackText(wayBack: WayBack | null): string {
  if (wayBack?.from === "nowhere")
    return wayBack.older
      ? `After this update you can only go back to Yore ${wayBack.older}, not ${wayBack.version}.`
      : "After this update you can't go back to the Yore you have now.";
  if (wayBack?.from !== "repository") return "";
  const size = wayBack.size ? ` (${byteSize(wayBack.size)})` : "";
  return `Also downloads Yore ${wayBack.version}${size}, so you can go back.`;
}

/** `dismissed` is the end of a run the user has seen: what waits is said
 *  instead. */
export function updateLook(state: SystemUpdatesState, dismissed: boolean, now: number): UpdateLook {
  const { run, waiting, checked, checking, checkError, passedOver } = state;
  if (run && (run.outcome === null || !dismissed)) return runLook(run, state.previous);
  const when = checked === null ? "Not checked yet" : `Checked ${ago(checked, now)}`;
  // Once a newer one waits, the version itself is no more to be had.
  const left =
    passedOver && !waiting.some(({ name }) => name === "yore-desktop")
      ? `Skipping Yore ${passedOver}, because you went back from it.`
      : "";
  if (checking) return { headline: "Checking for updates…", detail: "" };
  if (checkError) return { headline: "Couldn't check for updates", detail: when };
  if (waiting.length)
    return {
      headline: `${count(waiting.length, "update")} available`,
      detail: [when, left || wayBackText(state.wayBack)].filter(Boolean).join(". "),
    };
  return {
    headline: checked === null ? "Check for updates" : "Everything is up to date",
    detail: [when, left].filter(Boolean).join(". "),
  };
}

/** What pacman is about to do that is not in the list the user agreed to, as
 *  one line; "" when that is all of it. */
export function notShown(
  { packages, question }: Pick<UpdateRun, "packages" | "question">,
  waiting: SystemUpdatesState["waiting"],
): string {
  if (!packages.length)
    return question && PROCEED.test(question.text)
      ? "Couldn't read what will change. See Show Details."
      : "";
  const listed = new Set(waiting.map(({ name, version }) => `${name}-${version}`));
  const more = packages.filter((each) => !listed.has(each));
  return more.length ? `Also changes: ${more.join(", ").replaceAll("[removal]", "(removed)")}` : "";
}

export interface UpdateProblem {
  readonly says: string;
  /** pacman's own words, where `says` is not them. */
  readonly more: string;
  /** Help tells what to do. */
  readonly hasHelp: boolean;
}

/** What went wrong: in words the user knows where pacman's are not plain. */
export function explained(error: string): UpdateProblem {
  if (/required by yore-desktop$/m.test(error))
    return {
      says: "These updates need a newer Yore, which isn't out yet. Try again in a few days.",
      more: error,
      hasHelp: false,
    };
  if (signatureRefused(error, "yore"))
    return {
      says: "Updates are blocked: Yore's signature can't be verified.",
      more: error,
      hasHelp: true,
    };
  return { says: error, more: "", hasHelp: false };
}

/** How full the bar is, out of 1; null while there is no telling. */
export function progressOf(run: UpdateRun | null): number | null {
  if (!run?.total || (run.phase !== "downloading" && run.phase !== "installing")) return null;
  return Math.min(1, run.done / run.total);
}

export function restartText(restart: SystemUpdatesState["restart"]): string {
  return restart === "computer"
    ? "Restart the computer to finish updating. Until then, devices you plug in may not work."
    : restart === "desktop"
      ? "Restart Yore to finish updating."
      : "";
}
