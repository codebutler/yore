// The system's Wine, as a program that is started: its environment, the script
// that runs beside every program, and the base, the drive C: as Wine makes it,
// which all places share and none changes.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  openSandbox,
  type Sandbox,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import {
  guestPrefix,
  guestUnit,
  runningGuests,
  startGuest,
  watchGuest,
} from "../../../../sdk/platform/native/linux/programs/guest-program.ts";

const WINE = "/usr/bin/wine";
const SHARE = "/usr/share/wine";
/** What a drive is made from: another one means another drive. */
const RECIPE = `${SHARE}/wine.inf`;
/** Packages of their own: what .NET programs need, and Wine's web pages. The
 *  library that would offer to download each is off where it is not there. */
const PARTS = [
  { folder: "mono", offers: "mscoree" },
  { folder: "gecko", offers: "mshtml" },
];
/** Where a sandboxed program has its prefix. */
export const PREFIX = "/windows";
/** The Windows user of every place: `users\user`. */
export const USER = "user";

/** What Wine is told, beside where its prefix is. */
export function wineEnvironment(prefix: string): Record<string, string> {
  return {
    WINEPREFIX: prefix,
    USER,
    LOGNAME: USER,
    // What it has not got yet is not worth a line; what goes wrong is.
    WINEDEBUG: "fixme-all",
    // It writes no menus of its own: menu.ts does.
    WINEDLLOVERRIDES: [
      "winemenubuilder.exe",
      ...PARTS.filter((it) => !existsSync(join(SHARE, it.folder))).map((it) => it.offers),
    ]
      .map((name) => `${name}=d`)
      .join(";"),
    // Which translator an ARM computer runs 32-bit programs with.
    ...(process.arch === "arm64" ? { HODLL: "libwow64fex.dll" } : {}),
  };
}

/** Runs a program and stays until everything has ended that runs in the
 *  prefix. Meanwhile it starts what is written to the pipe: Wine cannot run
 *  twice on one prefix from two sandboxes.
 *
 *  Its arguments: the pipe, a file for `regedit` or nothing, then a folder and
 *  the words of a Wine command. On the pipe comes how many words, and they,
 *  each with a zero after it (`request`). */
const AGENT = `
more=$1 registry=$2
shift 2
run() { cd "$1" || return; shift; wine "$@" 9>&- </dev/null; }
if [ -n "$registry" ]; then wine regedit /S "$registry" </dev/null; fi
{
  while read -r -d '' -u 9 count; do
    words=()
    while [ "\${#words[@]}" -lt "$count" ]; do
      IFS= read -r -d '' -u 9 word || exit
      words+=("$word")
    done
    run "\${words[@]}" &
  done
} 9<>"$more" &
reader=$!
run "$@"
code=$?
wineserver -w
kill "$reader"
exit "$code"
`;

/** A program and where it starts, as it sees the folder. */
export interface WineCommand {
  readonly folder: string;
  readonly words: readonly string[];
}

export function agentCommand(
  pipe: string,
  registry: string,
  { folder, words }: WineCommand,
): string[] {
  return ["bash", "-c", AGENT, "yore-wine", pipe, registry, folder, ...words];
}

/** What is written to the pipe to start another program. */
export function request({ folder, words }: WineCommand): Uint8Array {
  const all = [folder, ...words];
  return new TextEncoder().encode([String(all.length), ...all, ""].join("\0"));
}

/** `command` with what it says about errors in the file `log`: a pipe to here
 *  would break when the app ends before the program. */
export const loggedTo = (log: string, command: readonly string[]) => [
  "sh",
  "-c",
  'exec "$@" 2>"$0"',
  log,
  ...command,
];

/** What Wine said that tells the user why a program did not start; null for
 *  nothing of that kind. */
export function complaint(log: string): string | null {
  const missing = [...log.matchAll(/err:module:import_dll Library (\S+)/g)].map(
    ([, name = ""]) => name,
  );
  if (missing.includes("mscoree.dll")) return "It is a program for .NET, which is not installed.";
  if (missing.length)
    return `It needs ${[...new Set(missing)].join(", ")}, which it did not bring along.`;
  const said = [...log.matchAll(/^(?:wine|bwrap|sh|bash): (.+)$/gm)].at(-1)?.[1];
  return said ?? null;
}

const BASE = /^base-[0-9a-f]+$/;
const BASE_GUEST = "berrrywine.base";

/** The shared drive for the Wine that is installed now. */
export class WineBase {
  #making: Promise<string> | null = null;
  constructor(private readonly folder: string) {}

  /** The name of its folder: it changes with every other Wine. */
  async key(): Promise<string> {
    const [{ stdout }, recipe, ...parts] = await Promise.all([
      promisify(execFile)(WINE, ["--version"], { timeout: 60_000 }),
      stat(RECIPE),
      ...PARTS.map((it) => readdir(join(SHARE, it.folder)).catch(() => [])),
    ]);
    const of = [stdout.trim(), recipe.size, Math.trunc(recipe.mtimeMs), ...parts.flat()].join(" ");
    return `base-${createHash("sha256").update(of).digest("hex").slice(0, 16)}`;
  }

  /** The name of its folder, made if it is not there: that takes a minute. */
  make(progress: (doing: string) => void): Promise<string> {
    return (this.#making ??= this.#make(progress).finally(() => {
      this.#making = null;
    }));
  }

  async #make(progress: (doing: string) => void): Promise<string> {
    const key = await this.key();
    const path = join(this.folder, key);
    // One that a run of the app before this one still makes.
    for (const unit of runningGuests(guestPrefix(BASE_GUEST))) await watchGuest(unit);
    if (await stat(path).catch(() => null)) return key;
    progress("Preparing Windows. This takes a minute or two, once.");
    const next = join(this.folder, "base.new");
    await rm(next, { recursive: true, force: true });
    await mkdir(next, { recursive: true });
    // The home folder in there is empty, so Documents and the others are plain
    // folders, not links into the user's.
    const log = join(this.folder, "base.log");
    const { code, said } = await runBeside(
      BASE_GUEST,
      openSandbox(
        {
          folder: "/",
          folders: [{ from: next, to: PREFIX, writable: true }],
          environment: wineEnvironment(PREFIX),
          traces: true,
        },
        ["bash", "-c", "wineboot -i && wineserver -w"],
      ),
      log,
    );
    if (code !== 0 || !(await stat(join(next, "system.reg")).catch(() => null)))
      throw new Error(`Wine could not make its drive C:. ${said}`.trim());
    await rename(next, path);
    return key;
  }

  /** Deletes the drives of other versions of Wine that no place stands on. */
  async dropOthers(used: ReadonlySet<string>): Promise<void> {
    for (const name of await readdir(this.folder))
      if (BASE.test(name) && !used.has(name))
        await rm(join(this.folder, name), { recursive: true, force: true });
  }
}

/** Runs something of Wine's own in a sandbox, to its end. */
export async function runBeside(
  id: string,
  sandbox: Sandbox,
  log: string,
): Promise<{ readonly code: number | null; readonly said: string }> {
  try {
    const guest = await startGuest({
      unit: guestUnit(id),
      description: "Wine",
      command: loggedTo(log, sandbox.command),
      folder: "/",
      environment: sessionEnvironment(),
      files: sandbox.files,
    });
    sandbox.close();
    const { code } = await guest.ended;
    return { code, said: code ? (complaint(await tail(log)) ?? "") : "" };
  } finally {
    sandbox.close();
  }
}

/** What `systemd-run` itself needs to reach the user's services. */
export function sessionEnvironment(): Record<string, string> {
  const of = (name: string) => {
    const value = process.env[name];
    return value === undefined ? {} : { [name]: value };
  };
  return {
    PATH: "/usr/local/bin:/usr/bin",
    ...of("XDG_RUNTIME_DIR"),
    ...of("DBUS_SESSION_BUS_ADDRESS"),
  };
}

/** The end of a log. */
export async function tail(path: string): Promise<string> {
  const BYTES = 16 * 1024;
  const file = await open(path).catch(() => null);
  if (!file) return "";
  try {
    const { size } = await file.stat();
    const bytes = new Uint8Array(Math.min(size, BYTES));
    await file.read(bytes, 0, bytes.length, size - bytes.length);
    return new TextDecoder().decode(bytes);
  } finally {
    await file.close();
  }
}
