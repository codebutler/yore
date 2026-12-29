// Yore's apps as the desktop asks things of them, each in its own process:
// what the shell hands to an app (an address to open), and the file picker and
// the Print dialog when another program wants a file, or prints.
import {
  connectDBus,
  sessionBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxRemoteApps } from "../../../sdk/platform/native/linux/scripting-bus.ts";
import { bindRemoteAppsHost } from "../../../sdk/platform/remote-apps.ts";
import type { PickRequest } from "../linux-programs/file-picker/index.ts";
import type { PrintAnswer, PrintRequest } from "../linux-programs/print-dialog/index.ts";
import { bindSeam } from "../seams.ts";
import type { LinuxPrograms } from "./programs.ts";

/** A program that asks the user something for others, as one request needs
 *  it. */
export interface Helper<Request, Answer> {
  /** Returns once it answers. */
  start(): Promise<void>;
  ask(request: Request): Promise<Answer | null>;
  cancel(id: string): Promise<void>;
}

export interface Asker {
  readonly parent: string;
  readonly app: string;
}

let asked = 0;

/** Has the user asked, until `closed`: a helper still starting is then not
 *  asked, and its dialog, once open, goes away. */
export async function askHelper<Request extends { readonly id: string }, Answer>(
  helper: Helper<Request, Answer>,
  request: Request,
  closed: AbortSignal,
): Promise<Answer | null> {
  await helper.start();
  if (closed.aborted) return null;
  // Its own name: the two may reach the helper in either order, and one it was
  // told to cancel must not be a later one.
  const id = `${request.id}#${String(++asked)}`;
  const cancel = () => {
    helper.cancel(id).catch((error: unknown) => {
      console.warn("[portal] a dialog stays open:", String(error));
    });
  };
  closed.addEventListener("abort", cancel);
  try {
    return await helper.ask({ ...request, id });
  } finally {
    closed.removeEventListener("abort", cancel);
  }
}

export function bindDesktopApps(options: {
  installed(): LinuxPrograms;
  /** Leave for a program to bring its window forward. */
  token(): string;
  /** Until released, `app`'s windows open over window `parent`, as the
   *  program it is of named it; null when no window has that name. */
  openOver(parent: string, app: string): (() => void) | null;
}): {
  pick(request: PickRequest, asker: Asker, closed: AbortSignal): Promise<readonly string[] | null>;
  askPrint(request: PrintRequest, asker: Asker, closed: AbortSignal): Promise<PrintAnswer | null>;
  dispose(): void;
} {
  let bus: ReturnType<typeof connectDBus> | null = null;
  const apps = linuxRemoteApps({
    bus: () => (bus ??= connectDBus(sessionBusAddress())),
    token: () => options.token(),
    place(id) {
      const entry = options.installed().entry(id);
      if (!entry) return "here";
      return entry.id.startsWith("computer.yore.") ? "elsewhere" : "program";
    },
    start: (id, told) => options.installed().start(id, {}, told),
  });
  const unbind = bindSeam("bindRemoteAppsHost", () => bindRemoteAppsHost(apps));
  const nameOf = (app: string) =>
    (app ? options.installed().identify(app, 0).label : "") || "another program";
  type Tell = (verb: string, args: unknown) => Promise<unknown>;
  /** Has helper `program` ask the user, as `ask` tells it to. */
  function asks<
    Request extends { readonly id: string; readonly title?: string | undefined },
    Answer,
  >(program: string, title: string, ask: (request: Request, tell: Tell) => Promise<Answer | null>) {
    const tell = async (verb: string, args: unknown, forward: boolean) =>
      (await apps.call(program, { operation: "tell", args: [verb, args, null] }, forward)).value;
    const helper: Helper<Request, Answer> = {
      async start() {
        if (!(await apps.running([program])).has(program)) await apps.start(program, true);
      },
      ask: (request) => ask(request, (verb, args) => tell(verb, args, true)),
      async cancel(id) {
        await tell("cancel", { id }, false);
      },
    };
    return async (request: Request, { parent, app }: Asker, closed: AbortSignal) => {
      // A dialog over no window of the asker's says whose it is instead: over
      // the one in front it would look like that program's.
      const release = options.openOver(parent, program);
      try {
        return await askHelper(
          helper,
          release
            ? request
            : { ...request, title: `${request.title ?? title} (for ${nameOf(app)})` },
          closed,
        );
      } finally {
        release?.();
      }
    };
  }
  return {
    pick: asks(
      "file-picker",
      "Pick a File",
      async (request: PickRequest, tell) =>
        (await tell("choose", request)) as readonly string[] | null,
    ),
    askPrint: asks(
      "print-dialog",
      "Print",
      async (request: PrintRequest, tell) => (await tell("ask", request)) as PrintAnswer | null,
    ),
    dispose() {
      unbind();
      bus?.then(
        (made) => {
          made.close();
        },
        () => {},
      );
    },
  };
}
