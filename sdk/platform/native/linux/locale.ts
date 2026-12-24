// The computer's language and formats, by systemd-localed. It asks polkit
// before it changes them, and makes a locale that is only a name so far where
// the distribution has `locale-gen` (Arch, Debian).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { LocaleChoice, SystemLocale, SystemLocaleHost } from "../../system-locale.ts";
import { callAllowed } from "./dbus/allowed.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { list, readProperties, text } from "./dbus/objects.ts";

const LOCALE1 = "org.freedesktop.locale1";
const AT = {
  destination: LOCALE1,
  path: "/org/freedesktop/locale1",
  interface: LOCALE1,
} as const;
const SUPPORTED = "/usr/share/i18n/SUPPORTED";

/** What "formats" stands for. */
const FORMATS = ["LC_TIME", "LC_NUMERIC", "LC_MONETARY", "LC_MEASUREMENT", "LC_PAPER"] as const;

type Assignments = ReadonlyMap<string, string>;

export function readAssignments(all: readonly string[]): Assignments {
  const found = new Map<string, string>();
  for (const each of all) {
    const at = each.indexOf("=");
    if (at > 0) found.set(each.slice(0, at), each.slice(at + 1));
  }
  return found;
}

/** `de_DE.utf8`, as `locale -a` has it, is `de_DE.UTF-8`. */
const usual = (locale: string) => locale.replace(/\.utf-?8(?=@|$)/i, ".UTF-8");

export function choiceIn(all: Assignments): LocaleChoice {
  const language = usual(all.get("LC_MESSAGES") || all.get("LANG") || "C.UTF-8");
  return { language, formats: usual(all.get("LC_TIME") || all.get("LANG") || "C.UTF-8") };
}

/** `now` with `choice` in it. What it says of anything else (the order of
 *  words, say) stays. */
export function withChoice(now: Assignments, { language, formats }: LocaleChoice): string[] {
  const next = new Map(now);
  next.set("LANG", language);
  // These two would speak against it.
  next.delete("LC_MESSAGES");
  next.delete("LANGUAGE");
  for (const name of FORMATS)
    if (formats === language) next.delete(name);
    else next.set(name, formats);
  return [...next].map(([name, value]) => `${name}=${value}`);
}

/** The locales in UTF-8 that `locale -a` lists, and with `supported` (the C
 *  library's list) those that can be made. */
export function localesIn(installed: string, supported = ""): string[] {
  const found = new Set<string>();
  for (const line of installed.split("\n")) {
    const locale = usual(line.trim());
    if (locale.includes(".UTF-8") && !locale.startsWith("C.")) found.add(locale);
  }
  for (const line of supported.split("\n")) {
    const [locale = "", charset] = line.trim().split(/[\s/]+/);
    if (charset !== "UTF-8" || locale.startsWith("#") || locale.startsWith("C.")) continue;
    // Some are listed with no word of the charset, which is theirs alone.
    const [name = "", modifier] = locale.replace(".UTF-8", "").split("@");
    found.add(`${name}.UTF-8${modifier ? `@${modifier}` : ""}`);
  }
  return [...found].sort();
}

const installed = () =>
  new Promise<string>((resolve) => {
    execFile("locale", ["-a"], { timeout: 5000 }, (_error, lines) => {
      resolve(lines);
    });
  });

export function systemLocale(
  open: () => Promise<DBusConnection>,
  login: Readonly<Record<string, string | undefined>>,
): SystemLocaleHost {
  const read = async (bus: DBusConnection) => {
    const { Locale } = await readProperties(bus, LOCALE1, AT.path, LOCALE1);
    return readAssignments(list(Locale).map(text));
  };
  const has = choiceIn(
    new Map(
      Object.entries(login).flatMap(([name, value]) => (value ? [[name, value] as const] : [])),
    ),
  );
  const follow = (bus: DBusConnection, changed: (locale: SystemLocale | null) => void) => {
    let stopped = false;
    const look = () => {
      read(bus)
        .then((all): SystemLocale => {
          const now = choiceIn(all);
          return {
            ...now,
            fromNextLogin: now.language !== has.language || now.formats !== has.formats,
          };
        })
        .catch(() => null)
        .then((now) => {
          if (!stopped) changed(now);
        })
        .catch((error: unknown) => {
          console.warn("[locale]", String(error));
        });
    };
    const stop = bus.subscribe(
      { path: AT.path, interface: "org.freedesktop.DBus.Properties", member: "PropertiesChanged" },
      look,
    );
    look();
    return () => {
      stopped = true;
      stop();
    };
  };
  return {
    follow(changed) {
      let stop = () => {};
      let stopped = false;
      open().then(
        (bus) => {
          if (!stopped) stop = follow(bus, changed);
        },
        () => {
          if (!stopped) changed(null);
        },
      );
      return () => {
        stopped = true;
        stop();
      };
    },
    async choices() {
      const made = ["/usr/bin/locale-gen", "/usr/sbin/locale-gen"].some((path) => existsSync(path));
      return localesIn(
        await installed(),
        made ? await readFile(SUPPORTED, "utf8").catch(() => "") : "",
      );
    },
    async set(choice) {
      const bus = await open();
      const next = withChoice(await read(bus), choice);
      return callAllowed(bus, { ...AT, member: "SetLocale", signature: "asb", body: [next, true] });
    },
  };
}
