// The Linux app root: one packaged app as a Wayland client, in a process of
// its own. It is the macOS app's composition (../macos-app/run.ts) with what
// a Linux session has instead: the XDG folders and Trash, Yore's own file
// picker, and a compositor that moves, resizes and places the windows from
// the frame's hit regions. Yore draws the frame itself, as on every platform.
import { linuxPtyHost } from "../../../sdk/platform/native/linux/pty.ts";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { join } from "node:path";
import { providePickerBrowseView } from "../../../sdk/system/dialog/internal/file-picker-browse.ts";
import { yoreFilePanelHost } from "../../../sdk/system/dialog/internal/file-picker.ts";
import { useComputerCalendar } from "../../../sdk/std/internal/calendar.ts";
import { bindPtyHost } from "../../../sdk/platform/pty.ts";
import { bindSeam } from "../seams.ts";
import type { StandaloneRoot } from "../macos-app/presentation.ts";
import type { PackagedAppRoot } from "../macos-app/run.ts";

/** What a Linux app has that no other standalone app does. */
export function bindLinuxAppSeams(): () => void {
  const releases = [
    useComputerCalendar(),
    bindSeam("bindPtyHost", () => bindPtyHost(linuxPtyHost)),
  ];
  return () => {
    for (const release of releases.reverse()) release();
  };
}

export function linuxAppRoot(
  folders: XdgFolders,
  uid: number,
  attach?: StandaloneRoot["attach"],
): PackagedAppRoot {
  const trash = createXdgTrash({ home: join(folders.data, "Trash"), uid });
  return {
    platformName: "linux-app",
    appData: join(folders.data, "yore/apps"),
    settings: join(folders.config, "yore"),
    bind: bindLinuxAppSeams,
    present: {
      platformName: "linux-app",
      isApple: false,
      menuBar: false,
      osFrameGestures: true,
      inputWakes: true,
      filePanels: () => {
        providePickerBrowseView(() =>
          import("../../file-manager/file-browse-view.ts").then(
            (module) => module.createPickerBrowseView,
          ),
        );
        return { ...yoreFilePanelHost, trash: (path) => trash.trash(path) };
      },
      files: {
        folders: {
          desktop: folders.user.desktop,
          documents: folders.user.documents,
          music: folders.user.music,
          movies: folders.user.movies,
          pictures: folders.user.pictures,
          games: join(folders.home, "Games"),
          trash: join(folders.data, "Trash/files"),
        },
        trash,
      },
      ...(attach ? { attach } : {}),
    },
  };
}
