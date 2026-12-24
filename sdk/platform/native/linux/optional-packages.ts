// Packages an app needs, installed by pacman (`OptionalPackagesHost`): what it
// would take is asked of the system's own databases, as the user; the work is
// `yore-updates`'.
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  isOptionalPackage,
  OPTIONAL_PACKAGES,
  type OptionalPackage,
  type OptionalPackagesHost,
  type PackageInstallEnd,
  type PackagePlan,
} from "../../optional-packages.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import {
  hasOutdated,
  PACMAN_ENVIRONMENT,
  PRINT_FORMAT,
  PROCEED,
  readChanges,
  wasShown,
} from "./pacman.ts";
import { serviceError } from "./updates.ts";
import { openUpdatesService } from "./updates-bus.ts";

const LOOK_MS = 60_000;

/** What `pacman -S --print` says of an installation: `outdated` is what
 *  `pacman -Qu` prints. */
export function planOf(
  { status, out, err }: { readonly status: number; readonly out: string; readonly err: string },
  outdated: string,
): PackagePlan {
  const names = [...err.matchAll(/^error: target not found: (\S+)$/gm)].flatMap(([, name = ""]) =>
    isOptionalPackage(name) ? [name] : [],
  );
  // A computer whose databases were never fetched knows no package at all.
  if (names.length && !/database file for '.*' does not exist/.test(err))
    return { state: "unavailable", names };
  // What is missing for it, too, may come with an update.
  if (status !== 0 || hasOutdated(outdated)) return { state: "with-update" };
  return { state: "ready", packages: readChanges(out, "") };
}

/** Whether pacman failed because the servers no longer have the versions its
 *  databases name: they are of an earlier day. */
export function isOutdated(error: string): boolean {
  return /failed retrieving file|failed to retrieve some files|could not satisfy dependencies|database file for '.*' does not exist/.test(
    error,
  );
}

/** Whether `said`, what a program says of its version, is of one before
 *  `version`. One that says nothing is taken for old: it does not run. */
export function isBefore(said: string, version: string): boolean {
  const [is, wanted] = [/\d+(?:\.\d+)+/.exec(said)?.[0] ?? "0", version].map((it) =>
    it.split(".").map(Number),
  ) as [number[], number[]];
  for (const [at, part] of wanted.entries())
    if ((is[at] ?? 0) !== part) return (is[at] ?? 0) < part;
  return false;
}

const isHere = ({ files }: OptionalPackage) => files.every((file) => existsSync(file));

function isTooOld({ since }: OptionalPackage): boolean {
  if (!since) return false;
  const { stdout } = spawnSync(since.said, ["--version"], { encoding: "utf8", timeout: LOOK_MS });
  return isBefore(stdout, since.version);
}

const run = (args: readonly string[]) =>
  new Promise<{ status: number; out: string; err: string }>((resolve) => {
    execFile(
      "pacman",
      args,
      { env: { ...PACMAN_ENVIRONMENT }, timeout: LOOK_MS, maxBuffer: 1 << 24 },
      (error, out, err) => {
        resolve({
          status: !error ? 0 : typeof error.code === "number" ? error.code : -1,
          out,
          err,
        });
      },
    ).stdin?.end();
  });

export function linuxOptionalPackages(options: {
  system(): Promise<DBusConnection>;
  readonly pacman?: string;
}): OptionalPackagesHost {
  const { pacman = "/usr/bin/pacman" } = options;
  return {
    missing: (names) =>
      names.filter((name) => {
        const wanted = OPTIONAL_PACKAGES[name];
        return !isHere(wanted) || isTooOld(wanted);
      }),
    isOld: (name) => isHere(OPTIONAL_PACKAGES[name]) && isTooOld(OPTIONAL_PACKAGES[name]),
    async plan(names) {
      if (!existsSync(pacman)) return { state: "by-hand" };
      const [printed, outdated] = await Promise.all([
        run(["-S", "--print", "--print-format", PRINT_FORMAT, "--needed", ...names]),
        run(["-Qu"]),
      ]);
      return planOf(printed, outdated.out);
    },
    async install(names, plan, { progress, answer, signal }) {
      const bus = await options.system();
      signal?.throwIfAborted();
      let service: ReturnType<typeof openUpdatesService> | null = null;
      let stop = () => {};
      try {
        return await new Promise<PackageInstallEnd>((resolve, reject) => {
          /** Its run has begun: one that ended earlier is still told of. */
          let begun = false;
          let answered = 0;
          const failed = (error: unknown) => {
            reject(serviceError(error));
          };
          const made = (service = openUpdatesService(bus, (now) => {
            if (now?.kind !== "install") return;
            begun ||= now.outcome === null;
            if (!begun) return;
            progress(now);
            const { question, packages, outcome, error } = now;
            if (question && question.id !== answered) {
              answered = question.id;
              const agreed =
                plan.state === "ready" &&
                PROCEED.test(question.text) &&
                wasShown(packages, plan.packages);
              Promise.resolve(agreed ? "y" : answer(question, packages))
                .then((said) => (said === null ? made.cancel() : made.answer(question.id, said)))
                // Answered in Software Update meanwhile.
                .catch((reason: unknown) => {
                  console.warn("[packages] pacman was not answered:", String(reason));
                });
            }
            switch (outcome) {
              case null:
                return;
              case "done":
              case "nothing":
                resolve("done");
                return;
              case "cancelled":
                resolve("cancelled");
                return;
              case "failed":
              case "lost":
                if (plan.state === "ready" && isOutdated(error)) resolve("outdated");
                else reject(new Error(error));
            }
          }));
          const cancel = () => {
            made.cancel().catch((error: unknown) => {
              // Too late: it goes on to its end.
              console.warn("[packages]", String(error));
            });
          };
          signal?.addEventListener("abort", cancel, { once: true });
          stop = () => signal?.removeEventListener("abort", cancel);
          made.install(names, plan.state !== "ready").catch(failed);
        });
      } finally {
        stop();
        (service as ReturnType<typeof openUpdatesService> | null)?.dispose();
      }
    },
  };
}
