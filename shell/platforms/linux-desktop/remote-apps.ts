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
  ): Promise<readonly string[] | null>;
  cancel(id: string): Promise<void>;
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
  const picker = (verb: string, args: unknown, forward: boolean) =>
    apps.call(PICKER, { operation: "tell", args: [verb, args, null] }, forward);
  return {
    async pick(asked, { parent, app }) {
      // A picker over no window of the asker's says whose it is instead: over
      // the one in front it would look like that program's.
      const release = options.openOver(parent, PICKER);
      const request = release
        ? asked
        : { ...asked, title: `${asked.title ?? "Pick a File"} (for ${nameOf(app)})` };
      try {
        if (!(await apps.running([PICKER])).has(PICKER)) await apps.start(PICKER, true);
        return (await picker("choose", request, true)).value as readonly string[] | null;
      } finally {
        release?.();
      }
    },
    async cancel(id) {
      await picker("cancel", { id }, false);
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
