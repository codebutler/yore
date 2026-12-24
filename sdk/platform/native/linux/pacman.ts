// What pacman says, read as it says it (LC_ALL=C.UTF-8, no terminal): how far a
// transaction is, what it asks, and what an update would change. Nothing here
// runs anything.
import type { PackageChange, UpdatePhase, UpdateQuestion } from "../../system-updates.ts";

/** The environment every pacman of ours runs in: its words are read. */
export const PACMAN_ENVIRONMENT = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/bin",
  LC_ALL: "C.UTF-8",
} as const;

export interface PacmanReport {
  readonly phase: UpdatePhase;
  readonly step: string;
  /** Packages changed so far. */
  readonly changed: number;
  /** What it will do (`name-version`, " [removal]" behind one that goes). */
  readonly packages: readonly string[];
  /** The packages it has begun to download, as their files are called but for
   *  the ending. */
  readonly downloads: readonly string[];
  readonly downloadBytes: number;
  readonly question: UpdateQuestion | null;
  readonly nothingToDo: boolean;
  /** What went wrong in this phase, in its words. */
  readonly errors: readonly string[];
}

const PHASES: readonly (readonly [string, UpdatePhase])[] = [
  [":: Synchronizing package databases...", "preparing"],
  [":: Starting full system upgrade...", "preparing"],
  [":: Retrieving packages...", "downloading"],
  ["checking keyring...", "checking"],
  [":: Processing package changes...", "installing"],
  [":: Running post-transaction hooks...", "finishing"],
];

const UNITS: Readonly<Record<string, number>> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
};

/** Follows one pacman from what it prints: its two outputs, as one text. Its
 *  questions are numbered on from `asked`. */
export function followPacman(asked = 0) {
  let phase: UpdatePhase = "preparing";
  let step = "";
  let changed = 0;
  let packages: readonly string[] = [];
  let downloads: readonly string[] = [];
  let downloadBytes = 0;
  let question: UpdateQuestion | null = null;
  let nothingToDo = false;
  let errors: readonly string[] = [];
  /** Where the columns of a plan in a table are (`VerbosePkgLists`). */
  let table: { readonly from: number; readonly to: number; readonly end: number } | null = null;
  /** What has no end of line yet. */
  let rest = "";
  /** The lines since the last blank one: a choice is listed above its question. */
  let above: string[] = [];

  /** A row of that table: a package with no new version goes. */
  const row = (text: string, { from, to, end }: NonNullable<typeof table>): string => {
    const name = text.slice(0, from).trim();
    const version = text.slice(to, end).trim();
    const plain = name.slice(name.lastIndexOf("/") + 1);
    return version ? `${plain}-${version}` : `${plain}-${text.slice(from, to).trim()} [removal]`;
  };

  const line = (text: string) => {
    if (!text.trim()) {
      above = [];
      // There is one under its header too.
      if (packages.length) table = null;
      return;
    }
    if (table) {
      packages = [...packages, row(text, table)];
      return;
    }
    above.push(text);
    const header = PHASES.find(([start]) => text.startsWith(start));
    if (header) {
      [, phase] = header;
      step = "";
      errors = [];
      return;
    }
    if (text.startsWith("error: ")) {
      errors = [...errors, text.slice("error: ".length)];
      return;
    }
    if (errors.length && !text.startsWith("warning: ")) {
      errors = [...errors, text];
      return;
    }
    if (text === " there is nothing to do") {
      nothingToDo = true;
      return;
    }
    const plan = /^Packages \(\d+\)\s+(.*)$/.exec(text);
    if (plan?.[1]) {
      packages = plan[1].trim().split(/\s{2,}/);
      return;
    }
    if (/^Package \(\d+\) .*New Version/.test(text)) {
      const to = text.indexOf("New Version");
      table = { from: text.indexOf("Old Version"), to, end: text.indexOf("Net Change") };
      packages = [];
      return;
    }
    const size = /^Total Download Size:\s+([\d.]+) (\w+)$/.exec(text);
    if (size?.[1] && size[2]) {
      downloadBytes = Math.round(Number(size[1]) * (UNITS[size[2]] ?? 1));
      return;
    }
    const download = /^ (\S+) downloading\.\.\.$/.exec(text);
    if (download?.[1]) {
      if (phase === "downloading") downloads = [...downloads, download[1]];
      step = `downloading ${download[1]}`;
      return;
    }
    if (phase === "installing") {
      if (!/^(installing|upgrading|reinstalling|downgrading|removing) \S+\.\.\.$/.test(text))
        return;
      changed++;
    }
    // Its own words for a step end so; a package's script says anything.
    if (text.endsWith("...")) step = text.slice(0, -3).replace(/^(:: |\(\d+\/\d+\) )/, "");
  };

  /** What it asks when it waits: a line that never ends. */
  const asks = (): Omit<UpdateQuestion, "id"> | null => {
    const yesNo = /^(?::: )?(.*) \[(Y\/n|y\/N)\] $/.exec(rest);
    if (yesNo?.[1])
      return { text: yesNo[1], kind: "yes-no", preset: yesNo[2] === "Y/n" ? "y" : "n" };
    const number = /^(?::: )?(Enter a (?:number|selection)) \(default=(\w+)\): $/.exec(rest);
    if (number?.[1] && number[2])
      return { text: [...choices, number[1]].join("\n"), kind: "number", preset: number[2] };
    return null;
  };
  let choices: string[] = [];
  let echo: string | null = null;

  return {
    /** More of what it printed. */
    feed(text: string): void {
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      for (const each of lines) {
        if (echo !== null) {
          const repeated = each === echo;
          echo = null;
          if (repeated) continue;
        }
        // The end of a line it asked on: the answer it was given (alone, when
        // that is known already), or an error where there was none.
        const answered = /^(?::: )?.* (?:\[Y\/n\]|\[y\/N\]|\(default=\w+\):) (.*)$/.exec(each);
        if (answered) question = null;
        if (answered?.[1] && !answered[1].startsWith("error: ")) continue;
        if (each.trim()) line(answered?.[1] ?? each);
        else {
          const from = above.findIndex((one) => one.startsWith(":: There "));
          if (above.length) choices = above.slice(Math.max(0, from)).map((one) => one.slice(3));
          line(each);
        }
      }
      const now = asks();
      if (now && !question) question = { id: ++asked, ...now };
    },
    /** Its question has an answer, which it has yet to read (and repeats). */
    answered(answer: string): void {
      question = null;
      rest = "";
      echo = answer;
    },
    read: (): PacmanReport => ({
      phase,
      step,
      changed,
      packages,
      downloads,
      downloadBytes,
      question,
      nothingToDo,
      errors,
    }),
  };
}

/** How `--print` writes each package of an update. */
export const PRINT_FORMAT = "%n %v %s";

/** What an update changes: `printed` by `pacman -Su --print` in
 *  {@link PRINT_FORMAT}, `outdated` by `pacman -Qu`. */
export function readChanges(printed: string, outdated: string): PackageChange[] {
  const from = new Map<string, string>();
  for (const line of outdated.split("\n")) {
    const match = /^(\S+) (\S+) -> \S+$/.exec(line.trim());
    if (match?.[1] && match[2]) from.set(match[1], match[2]);
  }
  return printed
    .split("\n")
    .flatMap((line): PackageChange[] => {
      const match = /^(\S+) (\S+) (\d+)$/.exec(line.trim());
      if (!match?.[1] || !match[2]) return [];
      const [, name, version] = match;
      return [{ name, version, from: from.get(name) ?? null, size: Number(match[3]) }];
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Whether `outdated`, by `pacman -Qu`, names a package that an update would
 *  change. One the user has set aside (`IgnorePkg`) stays as it is. */
export function hasOutdated(outdated: string): boolean {
  return outdated.split("\n").some((line) => / -> \S+$/.test(line.trim()));
}

/** Whether `packages`, what pacman is about to do, is no more than `shown`: the
 *  user agreed to those. One it would remove was never shown. */
export function wasShown(packages: readonly string[], shown: readonly PackageChange[]): boolean {
  const known = new Set(shown.map(({ name, version }) => `${name}-${version}`));
  return packages.length > 0 && packages.every((each) => known.has(each));
}

/** Whether pacman takes what a repository says no more, by its words: a key that
 *  is not known, has ended or was revoked, a signature that is gone. Nothing is
 *  updated until somebody does something about it, unlike when a server cannot
 *  be reached. `repository` is only that one; any without it. */
export function signatureRefused(error: string, repository?: string): boolean {
  return error.split("\n").some((line) => {
    const [, name] =
      /(?:^|: )([\w@.+-]+): (?:key ".*" is |signature from ".*" is |missing required signature)/.exec(
        line,
      ) ??
      /failed retrieving file '(.+)\.db\.sig' .*returned error: 4/.exec(line) ??
      [];
    return name !== undefined && (repository === undefined || name === repository);
  });
}

/** The files of packages that a server did not go on with where a download
 *  stopped: it knows no byte ranges, or has another file by that name now.
 *  pacman keeps what is there and asks for the rest again, so with no other
 *  server it would fail for good. */
export function cannotResume(text: string): readonly string[] {
  const at =
    /failed retrieving file '([\w@.+:~-]+\.pkg\.tar[\w.]*)' from .*(?:Cannot resume|returned error: 416)/g;
  return [...new Set([...text.matchAll(at)].map(([, name = ""]) => name))];
}

/** pacman's last question before it changes anything. */
export const PROCEED = /^Proceed with (installation|download)\?$/;
