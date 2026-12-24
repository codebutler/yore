// Software of the system's that an app stands on and that is not on every
// computer (Linux: an emulator from its repositories). An app asks for it when
// it is about to need it, never before; the user presses Install. TypeScript
// only: not a Wren service.
import {
  OPTIONAL_PACKAGES,
  optionalPackagesHost,
  type OptionalPackageName,
  type PackagePlan,
} from "../platform/optional-packages.ts";
import type { UpdateRun } from "../platform/system-updates.ts";
import { errorText, YoreError } from "../std/errors.ts";
import { byteSize } from "../std/number-format.ts";
import {
  alertDialog,
  confirmDialog,
  progressDialog,
  promptDialog,
  type DialogParent,
} from "./dialog.ts";

export type { OptionalPackageName } from "../platform/optional-packages.ts";

/** Whether apps here stand on software of the system's: on Linux. Elsewhere
 *  each brings its own engine, and there is nothing to ask for. */
export function hasOptionalPackages(): boolean {
  return optionalPackagesHost() !== null;
}

function host() {
  const bound = optionalPackagesHost();
  if (!bound) throw new YoreError("The system's software cannot be installed from here", "ENOTSUP");
  return bound;
}

/** Those of `names` that are not installed, or too old. Looked up each time, and cheap. */
export function missingPackages(
  names: readonly OptionalPackageName[],
): readonly OptionalPackageName[] {
  return host().missing(names);
}

/** Names as a sentence has them: "A", "A and B", "A, B and C". */
export function listed(names: readonly string[]): string {
  const last = names.at(-1) ?? "";
  return names.length < 2 ? last : `${names.slice(0, -1).join(", ")} and ${last}`;
}

/** What is missing, in a sentence of its own. `labels`: "DOSBox", or "a newer
 *  Bubblewrap" where one is there that will not do. */
const notInstalled = (labels: readonly string[]) => {
  const what = listed(labels);
  const start = what.startsWith("a newer") ? `A${what.slice(1)}` : what;
  return `${start} ${labels.length === 1 ? "is" : "are"} not installed`;
};

/** What the user is asked before `labels` are installed as `plan` says. */
export function installQuestion(
  labels: readonly string[],
  purpose: string,
  plan: Extract<PackagePlan, { state: "ready" | "with-update" }>,
): string {
  const from = `${labels.length === 1 ? "It comes" : "They come"} from the system's own software repositories`;
  const text = `${notInstalled(labels)} on this computer. ${purpose}`;
  if (plan.state === "with-update")
    return `${text}\n\n${from}, together with every update that waits for this computer: what is new there does not fit what is old here.`;
  const count = plan.packages.length;
  const size = byteSize(plan.packages.reduce((sum, each) => sum + each.size, 0));
  return `${text}\n\n${from}: ${String(count)} package${count === 1 ? "" : "s"}, ${size} to download.`;
}

/** What the user is told of `labels` that no repository of this computer has. */
export function notPublished(labels: readonly string[], purpose: string): string {
  return `${notInstalled(labels)}. ${purpose}\n\nNot published for this kind of computer yet: the software repositories it uses do not have ${labels.length === 1 ? "it" : "them"}.`;
}

const PHASES: Readonly<Record<UpdateRun["phase"], string>> = {
  preparing: "Preparing…",
  downloading: "Downloading…",
  checking: "Checking the packages…",
  installing: "Installing…",
  finishing: "Finishing…",
};

export interface WantPackagesOptions {
  /** What they are for, a sentence: "Games for DOS run in it." */
  readonly purpose: string;
  /** The window that needs them. */
  readonly parent?: DialogParent;
  /** The app's lifetime. */
  readonly signal?: AbortSignal;
}

/** Where its dialogs go, and how long they may stay. */
type Dialogs = Pick<WantPackagesOptions, "parent" | "signal">;

/**
 * Makes sure that `names` are installed: asks the user to install what is
 * missing, and does it. True once all are there; false when the user would
 * rather not, or it could not be done, which has then been said.
 */
export async function wantPackages(
  names: readonly OptionalPackageName[],
  { purpose, ...dialogs }: WantPackagesOptions,
): Promise<boolean> {
  const packages = host();
  const missing = packages.missing(names);
  if (!missing.length) return true;
  const labelOf = (name: OptionalPackageName) =>
    (packages.isOld(name) ? "a newer " : "") + OPTIONAL_PACKAGES[name].label;
  const labels = missing.map(labelOf);
  const what = listed(labels);
  const dialog = { title: `Install ${what}`, ...dialogs };
  let plan = await packages.plan(missing);
  for (;;) {
    if (dialogs.signal?.aborted) return false;
    if (plan.state === "by-hand") {
      await alertDialog(
        `${notInstalled(labels)}. ${purpose}\n\nUse this computer's own package manager to install what is missing.`,
        dialog,
      );
      return false;
    }
    if (plan.state === "unavailable") {
      await alertDialog(
        notPublished(plan.names.map(labelOf), purpose),
        // It offers nothing to install.
        { ...dialog, title: what },
      );
      return false;
    }
    const agreed = await confirmDialog(installQuestion(labels, purpose, plan), {
      ...dialog,
      okLabel: "Install",
      cancelLabel: "Not Now",
    });
    if (!agreed) return false;
    const ended = await install(missing, plan, what, dialogs);
    if (ended !== "outdated") return ended;
    plan = { state: "with-update" };
  }
}

async function install(
  names: readonly OptionalPackageName[],
  plan: PackagePlan,
  what: string,
  dialogs: Dialogs,
): Promise<boolean | "outdated"> {
  const { signal } = dialogs;
  const title = `Installing ${what}`;
  const stop = new AbortController();
  const abort = () => {
    stop.abort();
  };
  signal?.addEventListener("abort", abort, { once: true });
  const shown = progressDialog(
    { title, message: PHASES.preparing, ...(signal ? { signal } : {}) },
    abort,
  );
  try {
    const ended = await host().install(names, plan, {
      signal: stop.signal,
      progress({ phase, step, done, total }) {
        shown.setMessage(step ? `${PHASES[phase]}\n${step}` : PHASES[phase]);
        const counts = phase === "downloading" || phase === "installing";
        shown.setProgress(counts && total ? Math.min(1, done / total) : null);
      },
      async answer(question, packages) {
        const text = [question.text, packages.join(", ")].filter(Boolean).join("\n\n");
        if (question.kind === "number")
          return promptDialog(text, { title, ...dialogs, defaultValue: question.preset });
        const yes = await confirmDialog(text, {
          title,
          ...dialogs,
          okLabel: "Yes",
          cancelLabel: "No",
        });
        return yes ? "y" : "n";
      },
    });
    if (ended !== "done") return ended === "outdated" && ended;
  } catch (error) {
    if (signal?.aborted) return false;
    shown.close();
    await alertDialog(errorText(error), { title: `${what} was not installed`, ...dialogs });
    return false;
  } finally {
    shown.close();
    signal?.removeEventListener("abort", abort);
  }
  return !host().missing(names).length;
}
