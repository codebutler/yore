// Yore's apps as the desktop asks things of them, each in its own process:
// what the shell hands to an app (an address to open), and the file picker
// when another program wants a file.
import {
  connectDBus,
  sessionBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxRemoteApps } from "../../../sdk/platform/native/linux/scripting-bus.ts";
import { bindRemoteAppsHost } from "../../../sdk/platform/remote-apps.ts";
import type { PickRequest } from "../linux-programs/file-picker/index.ts";
import { bindSeam } from "../seams.ts";
import type { LinuxPrograms } from "./programs.ts";

const PICKER = "file-picker";

/** The picker's program, as one request needs it. */
export interface Picker {
  /** Returns once it answers. */
  start(): Promise<void>;
  choose(request: PickRequest): Promise<readonly string[] | null>;
  cancel(id: string): Promise<void>;
}

let asked = 0;

/** Has the user pick, until `closed`: a picker still starting is then not
 *  asked, and one that is open goes away. */
export async function askPicker(
  picker: Picker,
  request: PickRequest,
  closed: AbortSignal,
): Promise<readonly string[] | null> {
  await picker.start();
  if (closed.aborted) return null;
  // Its own name: the two may reach the picker in either order, and one it was
  // told to cancel must not be a later one.
  const id = `${request.id}#${String(++asked)}`;
  const cancel = () => {
    picker.cancel(id).catch((error: unknown) => {
      console.warn("[portal] the picker stays open:", String(error));
    });
  };
  closed.addEventListener("abort", cancel);
  try {
    return await picker.choose({ ...request, id });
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
  pick(
    request: PickRequest,
    asker: { readonly parent: string; readonly app: string },
    closed: AbortSignal,
  ): Promise<readonly string[] | null>;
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
  const tell = (verb: string, args: unknown, forward: boolean) =>
    apps.call(PICKER, { operation: "tell", args: [verb, args, null] }, forward);
  const picker: Picker = {
    async start() {
      if (!(await apps.running([PICKER])).has(PICKER)) await apps.start(PICKER, true);
    },
    choose: async (request) =>
      (await tell("choose", request, true)).value as readonly string[] | null,
    async cancel(id) {
      await tell("cancel", { id }, false);
    },
  };
  return {
    async pick(asked, { parent, app }, closed) {
      // A picker over no window of the asker's says whose it is instead: over
      // the one in front it would look like that program's.
      const release = options.openOver(parent, PICKER);
      const request = release
        ? asked
        : { ...asked, title: `${asked.title ?? "Pick a File"} (for ${nameOf(app)})` };
      try {
        return await askPicker(picker, request, closed);
      } finally {
        release?.();
      }
    },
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
