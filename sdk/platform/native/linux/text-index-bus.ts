// The words in the user's files on the session bus (`computer.yore.Search`):
// what `yore-search` offers, and how an app sees it.
//
// Whether it is on is a file, so that it is known, and changed, without that
// process: it is started by whoever looks for something, and by a timer
// (yore-search.timer), and ends when there is nothing to do.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TextHit, TextIndexHost, TextIndexState } from "../../text-index.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { list, number, readProperties, text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { followFile } from "./kept-file.ts";
import { isYoreProgram } from "./scripting-bus.ts";

export const SEARCH_BUS_NAME = "computer.yore.Search";
const PATH = "/computer/yore/Search";
const PROPERTIES = "org.freedesktop.DBus.Properties";
/** Files on a slow disk are read again to show their words. */
const ASKED_MS = 60_000;

/** There while it is on. The units ask for it, too (ConditionPathExists). */
export const searchSwitchFile = (config: string): string => join(config, "yore/search-in-files");

export interface TextIndexService {
  state(): TextIndexState;
  find: TextIndexHost["find"];
  switchOn(on: boolean): Promise<void>;
  /** Looks for what changed. */
  look(): void;
}

const STATE = "(buuts)";

/** Serves it; null when another process has the name. */
export async function serveTextIndex(
  bus: DBusConnection,
  service: TextIndexService,
): Promise<{ changed(): void; stop(): void } | null> {
  const wire = (): DBusValue => {
    const { isOn, files, left, bytes, waits } = service.state();
    return [isOn, files ?? 0, left, BigInt(bytes), waits];
  };
  // The words of files that a program may not open itself (one in a sandbox) are
  // not for it, nor is the switch. (Look is the timer's.)
  const trusted = async ({ sender }: { readonly sender?: string }) => {
    if (!(await isYoreProgram(bus, sender))) throw new Error("This program may not ask that");
  };
  const stop = bus.serve(PATH, [
    {
      name: SEARCH_BUS_NAME,
      methods: {
        Find: {
          in: "ssu",
          out: "a(ss)",
          call: async ([words, folder, most], from) => {
            await trusted(from);
            const hits = await service.find(text(words), text(folder), number(most));
            return [hits.map(({ path, around }) => [path, around])];
          },
        },
        Switch: {
          in: "b",
          out: "",
          call: async ([on], from) => {
            await trusted(from);
            await service.switchOn(on === true);
            return undefined;
          },
        },
        Look: {
          in: "",
          out: "",
          call: () => {
            service.look();
            return undefined;
          },
        },
      },
      properties: { State: { signature: STATE, read: wire } },
    },
  ]);
  if (!(await bus.own(SEARCH_BUS_NAME))) {
    stop();
    return null;
  }
  return {
    changed() {
      bus.emit(PATH, PROPERTIES, "PropertiesChanged", {
        signature: "sa{sv}as",
        body: [SEARCH_BUS_NAME, new Map([["State", new Variant(STATE, wire())]]), []],
      });
    },
    stop() {
      bus.disown(SEARCH_BUS_NAME);
      stop();
    },
  };
}

const OFF: TextIndexState = { isOn: false, files: null, left: 0, bytes: 0, waits: "" };

function readState(said: DBusValue | undefined): TextIndexState {
  const [isOn, files, left, bytes, waits] = list(said);
  const why = text(waits);
  return {
    isOn: isOn === true,
    files: number(files),
    left: number(left),
    bytes: Number(bytes ?? 0),
    waits: why === "battery" || why === "busy" || why === "stuck" ? why : "",
  };
}

/** The words in the user's files as an app sees them. */
export function linuxTextIndex(options: {
  readonly bus: () => Promise<DBusConnection>;
  readonly config: string;
  /** The user's own folder. */
  readonly home: string;
}): TextIndexHost & { dispose(): void } {
  const file = searchSwitchFile(options.config);
  const listeners = new Set<() => void>();
  let state: TextIndexState = OFF;
  let stops: (() => void)[] | null = null;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const failed = (error: unknown) => {
    console.warn("[search] what is read is not known:", String(error));
  };
  const readAll = async () => {
    if (!existsSync(file)) return;
    const said = await readProperties(await options.bus(), SEARCH_BUS_NAME, PATH, SEARCH_BUS_NAME);
    state = readState(said["State"]);
    tell();
  };
  const follow = () => {
    if (stops) return;
    const mine: (() => void)[] = (stops = [
      followFile(file, () => {
        state = OFF;
        tell();
        readAll().catch(failed);
      }),
    ]);
    options
      .bus()
      .then(async (bus) => {
        if (stops !== mine) return;
        mine.push(
          bus.subscribe(
            { sender: SEARCH_BUS_NAME, path: PATH, interface: PROPERTIES },
            ({ body }) => {
              const said = (body?.[1] as ReadonlyMap<string, Variant> | undefined)?.get("State");
              if (!said) return;
              state = readState(said.value);
              tell();
            },
          ),
        );
        await readAll();
      })
      .catch(failed);
  };
  const ask = async (member: string, signature: string, body: readonly DBusValue[]) =>
    (await options.bus()).call({
      destination: SEARCH_BUS_NAME,
      path: PATH,
      interface: SEARCH_BUS_NAME,
      member,
      signature,
      body,
      timeout: ASKED_MS,
    });
  return {
    folder: options.home,
    read: () => ({ ...state, isOn: existsSync(file) }),
    subscribe(listener) {
      listeners.add(listener);
      follow();
      return () => {
        listeners.delete(listener);
      };
    },
    async find(words, folder, most) {
      if (!existsSync(file)) return [];
      const [hits] = await ask("Find", "ssu", [words, folder, most]);
      return list(hits).map((each): TextHit => {
        const [path, around] = list(each).map(text);
        return { path: path ?? "", around: around ?? "" };
      });
    },
    async switchOn(on) {
      await ask("Switch", "b", [on]);
    },
    dispose() {
      listeners.clear();
      for (const stop of stops ?? []) stop();
      stops = [];
    },
  };
}
