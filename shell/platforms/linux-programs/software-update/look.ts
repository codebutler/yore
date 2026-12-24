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
    if (run.question) return { headline: "It needs an answer", detail: "" };
    const far =
      run.phase === "downloading" && run.total
        ? `${byteSize(run.done)} of ${byteSize(run.total)}`
        : run.phase === "installing" && run.total
          ? `${String(run.done)} of ${count(run.total, "package")}`
          : "";
    return {
      headline: back ? "Putting the previous Yore back…" : RUNNING[run.phase],
      detail: [far, run.step].filter(Boolean).join(" · "),
    };
  }
  const what = back
    ? "The previous version of Yore"
    : install
      ? "The software an app asked for"
      : "The update";
  switch (run.outcome) {
    case "cancelled":
      return { headline: `${what} was not installed`, detail: "No package was changed." };
    case "failed":
      return {
        headline: `${what} could not be installed`,
        detail:
          run.phase === "installing" || run.phase === "finishing"
            ? `${String(run.done)} of ${count(run.total, "package")} changed before it ended.`
            : "No package was changed.",
      };
    case "lost":
      return { headline: "It is not known how it goes on", detail: "" };
    case "nothing":
      return {
        headline: install ? `${what} was there already` : "Everything is up to date",
        detail: "",
      };
    case "done":
      return {
        headline: back ? "The previous version of Yore is back" : `${what} is installed`,
        detail:
          !back && !previous && run.packages.some((each) => each.startsWith("yore-desktop-"))
            ? "No earlier version of Yore is kept here to go back to."
            : "",
      };
  }
}

/** What the update leaves to go back to, where that is not simply here. */
export function wayBackText(wayBack: WayBack | null): string {
  if (wayBack?.from === "nowhere")
    return wayBack.older
      ? `Yore ${wayBack.version} cannot be had again: after this update, Go Back leads to Yore ${wayBack.older}.`
      : "There is nothing to go back to after this update.";
  if (wayBack?.from !== "repository") return "";
  const size = wayBack.size ? ` (${byteSize(wayBack.size)})` : "";
  return `Yore ${wayBack.version} is downloaded once more first${size}, to go back to.`;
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
      ? `Yore ${passedOver} is left out: you went back from it.`
      : "";
  if (checking) return { headline: "Looking for updates…", detail: "" };
  if (checkError) return { headline: "Updates could not be looked for", detail: when };
  if (waiting.length)
    return {
      headline: `${count(waiting.length, "update")} ${waiting.length === 1 ? "waits" : "wait"}`,
      detail: [when, left || wayBackText(state.wayBack)].filter(Boolean).join(". "),
    };
  return {
    headline: checked === null ? "Look for updates" : "Everything is up to date",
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
      ? "What it would change could not be read: Show Details has it in pacman's own words."
      : "";
  const listed = new Set(waiting.map(({ name, version }) => `${name}-${version}`));
  const more = packages.filter((each) => !listed.has(each));
  return more.length
    ? `Not in the list below: ${more.join(", ").replaceAll("[removal]", "(removed)")}`
    : "";
}

/** What went wrong in pacman's words, with what they mean for the user where
 *  that is not plain. */
export function explained(error: string): string {
  if (/required by yore-desktop$/m.test(error))
    return `${error}\n\nYore was built with the version of it that is here. All of the update waits until there is a Yore for the new one.`;
  if (signatureRefused(error, "yore"))
    return `${error}\n\nThis computer does not know the key that Yore is signed with now, or takes it no more. Until that is put right it updates nothing, neither Yore nor anything else. The package yore-repository brings the key: install it anew by hand, as the first time, and compare its fingerprint. Without Yore's entry in /etc/pacman.conf, everything else is updated meanwhile.`;
  return error;
}

/** How full the bar is, out of 1; null while there is no telling. */
export function progressOf(run: UpdateRun | null): number | null {
  if (!run?.total || (run.phase !== "downloading" && run.phase !== "installing")) return null;
  return Math.min(1, run.done / run.total);
}

export function restartText(restart: SystemUpdatesState["restart"]): string {
  return restart === "computer"
    ? "The system's kernel was updated. Restart the computer soon: until then, some devices may not work when you plug them in."
    : restart === "desktop"
      ? "The version of Yore that runs was replaced."
      : "";
}
