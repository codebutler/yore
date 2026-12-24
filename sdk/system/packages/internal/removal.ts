// What the user is asked before a package is removed. Pure, so it runs under
// bun test; manage.ts says what uses the package.

import { byteSize } from "../../../std/number-format.ts";

/** An app that runs out of a package. */
export interface PackageUse {
  /** Its id. */
  readonly owner: string;
  /** Its name. */
  readonly title: string;
  /** What it runs out of the package, by name; none when it does not say. */
  readonly runs: readonly string[];
}

/** What the user was told would shut down. */
export interface RemovalTold {
  readonly use: PackageUse | null;
}

/** What there is to ask before a package is removed. */
export interface RemovalQuestion extends RemovalTold {
  readonly title: string;
  readonly kind: string;
  readonly bytes: number;
  /** What goes with this package. */
  readonly note?: string | undefined;
}

/** “a”, “b” and “c”. */
function named(names: readonly string[]): string {
  const quoted = names.map((name) => `“${name}”`);
  const last = quoted.pop() ?? "";
  return quoted.length ? `${quoted.join(", ")} and ${last}` : last;
}

export function removalText({ title, kind, bytes, note, use }: RemovalQuestion): {
  message: string;
  okLabel: string;
} {
  const size = bytes ? ` ${byteSize(bytes)}` : "";
  const goes =
    note ??
    (kind === "files"
      ? `Its${size && `${size} of`} downloaded files will be deleted.`
      : `Its${size} disc image will be moved to the Trash.`);
  if (!use) return { message: `Remove ${title}? ${goes}`, okLabel: "Remove" };
  const running = `${use.title} is running${use.runs.length ? ` ${named(use.runs)}` : ""}.`;
  return {
    message: [`Remove ${title}?`, note, running].filter(Boolean).join(" "),
    okLabel: "Shut Down & Remove",
  };
}
