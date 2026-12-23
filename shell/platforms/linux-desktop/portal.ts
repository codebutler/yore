// The desktop's half of xdg-desktop-portal: what other programs ask of any
// desktop through `org.freedesktop.portal.*` reaches Yore here. A file is
// picked in Yore's own picker, a program of its own; the look (dark or light,
// the accent colour) is told to every program that asks, as it changes.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  DBusError,
  type DBusConnection,
  type DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { PickRequest } from "../linux-programs/file-picker/index.ts";

const NAME = "org.freedesktop.impl.portal.desktop.yore";
const PATH = "/org/freedesktop/portal/desktop";
const REQUEST = "org.freedesktop.impl.portal.Request";
const SETTINGS = "org.freedesktop.impl.portal.Settings";

/** How a request ended, as the portal's callers are told. */
const DONE = 0;
const CANCELLED = 1;
const FAILED = 2;

export interface Look {
  readonly dark: boolean;
  /** The accent colour's channels, 0 to 255. */
  readonly accent: readonly [number, number, number];
  /** Whether a clock has twelve hours. */
  readonly twelveHours: boolean;
}

export interface PortalOptions {
  /** `parent` is the window of the asking program it is for, by the name that
   *  program gave it (`wayland:<handle>`), and `app` who that says it is:
   *  either may be empty. `closed`: the program wants no answer any more. */
  pick(
    request: PickRequest,
    asker: { readonly parent: string; readonly app: string },
    closed: AbortSignal,
  ): Promise<readonly string[] | null>;
  /** Keeps the screen on until released, for `app`, which says why. */
  stayAwake(app: string, why: string): () => void;
  /** Keeps the computer from sleeping until released, for `app`, which says
   *  why. */
  keepFromSleep(app: string, why: string): () => void;
  /** More the same bus name answers at the portal's place. */
  more?(bus: DBusConnection): {
    readonly interfaces: readonly DBusInterface[];
    dispose(): void;
  };
  look(): Look;
  onLook(changed: () => void): () => void;
}

const bytes = (value: DBusValue | undefined): string =>
  value instanceof Uint8Array ? (new TextDecoder().decode(value).split("\0", 1)[0] ?? "") : "";

/** Whether `name` is a file's own name, not a path. */
const isFileName = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/");

/** Whether anything is at `path`, a link that leads nowhere included. */
const isTaken = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (error: unknown) => {
      if ((error as { code?: unknown }).code === "ENOENT") return false;
      throw error;
    },
  );

/** `names` as paths in `folder`, each one that is taken with a number: the
 *  program writes over whatever is at the path it is given. */
async function freePaths(folder: string, names: readonly string[]): Promise<string[]> {
  const paths: string[] = [];
  for (const name of names) {
    const dot = name.lastIndexOf(".");
    const at = dot > 0 ? dot : name.length;
    let path = join(folder, name);
    for (let n = 2; paths.includes(path) || (await isTaken(path)); n++)
      path = join(folder, `${name.slice(0, at)} ${String(n)}${name.slice(at)}`);
    paths.push(path);
  }
  return paths;
}

const uri = (path: string): string => `file://${path.split("/").map(encodeURIComponent).join("/")}`;

/** The portal's filters: each a name, and globs (0) or MIME types (1). A glob
 *  that is no plain extension matches everything: it never hides a file. */
export function readFilters(value: DBusValue | undefined): PickRequest["filters"] {
  return list(value).map((filter) => {
    const [label, rules] = list(filter);
    const accept = list(rules).map((rule) => {
      const [kind, pattern] = list(rule);
      if (number(kind) === 1) return text(pattern);
      // GTK spells a glob that takes either case as `*.[pP][nN][gG]`.
      const plain = text(pattern).replace(/\[(.)(.)\]/g, (all, a: string, b: string) =>
        a.toLowerCase() === b.toLowerCase() ? a.toLowerCase() : all,
      );
      return /^\*(\.[\w+-]+)+$/.test(plain) ? plain.slice(1) : null;
    });
    return { label: text(label), accept: accept.includes(null) ? "" : accept.join(",") };
  });
}

/** The filters with the one the caller starts on first. */
function filtersOf(options: Readonly<Record<string, DBusValue | undefined>>) {
  const filters = readFilters(options["filters"]) ?? [];
  const current = options["current_filter"];
  const first = current === undefined ? undefined : readFilters([current])?.[0];
  if (!first) return filters;
  return [
    first,
    ...filters.filter((each) => each.label !== first.label || each.accept !== first.accept),
  ];
}

/** Whether settings namespace `name` is one of those asked for: none, or an
 *  empty one, is all, and a trailing "*" is any that starts so. */
const isAsked = (name: string, asked: readonly string[]) =>
  !asked.length ||
  asked.some(
    (each) =>
      each === "" || each === name || (each.endsWith("*") && name.startsWith(each.slice(0, -1))),
  );

/** An "_Open" as the button reads it. */
const plainLabel = (label: string) => label.replaceAll(/_(.)/g, "$1");

export async function servePortal(
  bus: DBusConnection,
  options: PortalOptions,
): Promise<() => void> {
  /** Runs one request, which its caller may close while it is open. */
  const picking = async (
    handle: string,
    request: PickRequest,
    asker: { readonly parent: string; readonly app: string },
    answer: (
      paths: readonly string[],
    ) => ReadonlyMap<string, Variant> | Promise<ReadonlyMap<string, Variant>>,
  ): Promise<readonly DBusValue[]> => {
    const closed = new AbortController();
    const stop = bus.serve(handle, [
      {
        name: REQUEST,
        methods: {
          Close: {
            in: "",
            out: "",
            call() {
              closed.abort();
              return undefined;
            },
          },
        },
      },
    ]);
    try {
      const paths = await options.pick(request, asker, closed.signal);
      if (closed.signal.aborted) return [CANCELLED, new Map()];
      return paths?.length ? [DONE, await answer(paths)] : [CANCELLED, new Map()];
    } catch (error) {
      console.warn("[portal] no file was picked:", String(error));
      return [FAILED, new Map()];
    } finally {
      stop();
    }
  };
  const uris = (paths: readonly string[]) => new Map([["uris", new Variant("as", paths.map(uri))]]);
  const base = (
    handle: DBusValue | undefined,
    app: DBusValue | undefined,
    parent: DBusValue | undefined,
    title: DBusValue | undefined,
    given: DBusValue | undefined,
  ) => {
    const asked = properties(given);
    const folder = bytes(asked["current_folder"]);
    const okLabel = plainLabel(text(asked["accept_label"]));
    return {
      asked,
      asker: { app: text(app), parent: text(parent) },
      request: {
        id: text(handle),
        ...(text(title) ? { title: text(title) } : {}),
        ...(okLabel ? { okLabel } : {}),
        ...(folder ? { folder } : {}),
      },
    };
  };
  /** By namespace: what every desktop says, and what GTK 3 reads instead. */
  const settings = (): Record<string, Record<string, Variant>> => {
    const { dark, accent, twelveHours } = options.look();
    return {
      "org.freedesktop.appearance": {
        "color-scheme": new Variant("u", dark ? 1 : 2),
        "accent-color": new Variant(
          "(ddd)",
          accent.map((channel) => channel / 255),
        ),
        contrast: new Variant("u", 0),
      },
      "org.gnome.desktop.interface": {
        "color-scheme": new Variant("s", dark ? "prefer-dark" : "prefer-light"),
        "gtk-theme": new Variant("s", dark ? "Adwaita-dark" : "Adwaita"),
        "icon-theme": new Variant("s", "Adwaita"),
        "clock-format": new Variant("s", twelveHours ? "12h" : "24h"),
      },
    };
  };

  /** Ends a hold on idleness, each. */
  const holds = new Set<() => void>();
  const more = options.more?.(bus);
  const stop = bus.serve(PATH, [
    ...(more?.interfaces ?? []),
    {
      name: "org.freedesktop.impl.portal.FileChooser",
      properties: { version: { signature: "u", read: () => 4 } },
      methods: {
        OpenFile: {
          in: "osssa{sv}",
          out: "ua{sv}",
          call([handle, app, parent, title, given]) {
            const { asked, asker, request } = base(handle, app, parent, title, given);
            const filters = filtersOf(asked);
            const mode =
              asked["directory"] === true
                ? "folder"
                : asked["multiple"] === true
                  ? "files"
                  : "file";
            return picking(
              text(handle),
              { ...request, mode, ...(filters.length ? { filters } : {}) },
              asker,
              uris,
            );
          },
        },
        SaveFile: {
          in: "osssa{sv}",
          out: "ua{sv}",
          call([handle, app, parent, title, given]) {
            const { asked, asker, request } = base(handle, app, parent, title, given);
            // A file saved before says both, in one path.
            const file = bytes(asked["current_file"]);
            const slash = file.lastIndexOf("/");
            const name = text(asked["current_name"]) || file.slice(slash + 1);
            return picking(
              text(handle),
              {
                ...request,
                ...(file && !request.folder ? { folder: file.slice(0, slash) || "/" } : {}),
                ...(name ? { name } : {}),
                mode: "save",
              },
              asker,
              uris,
            );
          },
        },
        SaveFiles: {
          in: "osssa{sv}",
          out: "ua{sv}",
          call([handle, app, parent, title, given]) {
            const { asked, asker, request } = base(handle, app, parent, title, given);
            const names = list(asked["files"]).map(bytes);
            // Each is a name in the folder the user picks, and nothing that
            // leads out of it.
            if (!names.length || !names.every(isFileName)) return [FAILED, new Map()];
            return picking(
              text(handle),
              { ...request, mode: "folder" },
              asker,
              async ([folder = "/"]) => uris(await freePaths(folder, names)),
            );
          },
        },
      },
    },
    {
      name: "org.freedesktop.impl.portal.Inhibit",
      properties: { version: { signature: "u", read: () => 1 } },
      methods: {
        // Sleep (4) and idleness (8) are held off. A log off (1) asks every
        // program to close, which is when it says what is not saved.
        Inhibit: {
          in: "ossua{sv}",
          out: "",
          call([handle, app, , flags, given]) {
            const asked = number(flags);
            const why = text(properties(given)["reason"]);
            const releases = [
              ...(asked & 8 ? [options.stayAwake(text(app), why)] : []),
              ...(asked & 4 ? [options.keepFromSleep(text(app), why)] : []),
            ];
            if (!releases.length) return undefined;
            const end = () => {
              if (!holds.delete(end)) return;
              stopHold();
              for (const release of releases) release();
            };
            const stopHold = bus.serve(text(handle), [
              {
                name: REQUEST,
                methods: {
                  Close: {
                    in: "",
                    out: "",
                    call() {
                      end();
                      return undefined;
                    },
                  },
                },
              },
            ]);
            holds.add(end);
            return undefined;
          },
        },
      },
    },
    {
      name: SETTINGS,
      properties: { version: { signature: "u", read: () => 1 } },
      methods: {
        ReadAll: {
          in: "as",
          out: "a{sa{sv}}",
          call: ([namespaces]) => [
            new Map(
              Object.entries(settings())
                .filter(([name]) => isAsked(name, list(namespaces).map(text)))
                .map(([name, held]) => [name, new Map(Object.entries(held))]),
            ),
          ],
        },
        Read: {
          in: "ss",
          out: "v",
          call([namespace, key]) {
            const value = settings()[text(namespace)]?.[text(key)];
            if (!value)
              throw new DBusError(
                "org.freedesktop.portal.Error.NotFound",
                `There is no setting ${text(namespace)} ${text(key)}`,
              );
            return [value];
          },
        },
      },
      signals: { SettingChanged: "ssv" },
    },
  ]);
  let told = settings();
  const quiet = options.onLook(() => {
    const before = told;
    told = settings();
    for (const [name, held] of Object.entries(told))
      for (const [key, value] of Object.entries(held))
        if (JSON.stringify(before[name]?.[key]) !== JSON.stringify(value))
          bus.emit(PATH, SETTINGS, "SettingChanged", {
            signature: "ssv",
            body: [name, key, value],
          });
  });
  if (!(await bus.own(NAME))) {
    quiet();
    stop();
    throw new Error("Another program answers for Yore's portal");
  }
  return () => {
    bus.disown(NAME);
    quiet();
    for (const each of holds) each();
    more?.dispose();
    stop();
  };
}
