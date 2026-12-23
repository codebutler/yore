// Uninstalling a program that came with Flatpak, from its row in the Start menu.
import { homedir } from "node:os";
import { Box, Checkbox, Text } from "../../../sdk/gui/toolkit.ts";
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import {
  flatpakData,
  flatpakProgram,
  flatpakRunner,
  flatpakRuns,
  sizeOfFolder,
  uninstallFlatpak,
  wasNotAllowed,
  type FlatpakProgram,
} from "../../../sdk/platform/native/linux/flatpak.ts";
import { byteSize } from "../../../sdk/std/number-format.ts";
import { alertDialog, customDialog } from "../../../sdk/system/dialog.ts";
import type { AppContextItem } from "../../../sdk/system/apps/internal/app-registry-types.ts";

const TITLE = "Uninstall";
const list = new Intl.ListFormat("en", { type: "conjunction" });

export function createUninstaller(options: {
  /** The user's data folder. */
  readonly data: string;
  readonly environment: () => Record<string, string>;
  /** Every program there is. */
  readonly all: () => Iterable<DesktopEntry>;
}) {
  const run = flatpakRunner(options.environment);
  const programOf = (entry: DesktopEntry) => flatpakProgram(entry, options.data);

  async function ask(entry: DesktopEntry, program: FlatpakProgram): Promise<void> {
    if (await flatpakRuns(run, program.id)) {
      await alertDialog(`${entry.name} is running. Close it first.`, { title: TITLE });
      return;
    }
    // One package may bring several programs (an office's).
    const names = [...options.all()]
      .filter((each) => programOf(each)?.ref === program.ref)
      .map(({ name }) => name);
    const kept = await sizeOfFolder(flatpakData(homedir(), program.id));
    const data = new Checkbox(
      `Delete what it kept too (${byteSize(kept)}): its settings, and files saved in it`,
    );
    const body = new Box().flexCol().gap(8).w(360);
    body.child(
      new Text(
        `${list.format(names.length ? names : [entry.name])} will be uninstalled${
          program.scope === "system" ? ", for everybody on this computer" : ""
        }. Your documents stay.`,
      ),
    );
    if (kept) body.child(data);
    const dialog = customDialog({
      title: `${TITLE} ${entry.name}?`,
      body,
      okLabel: TITLE,
      cancelLabel: "Cancel",
    });
    if (!(await dialog.result())) return;
    // The menu follows once its file is gone.
    await uninstallFlatpak(run, program, { data: kept > 0 && data.isChecked() });
  }

  return {
    /** The rows a program's own menu has for it. */
    items(entry: DesktopEntry): readonly AppContextItem[] {
      const program = programOf(entry);
      if (!program) return [];
      return [
        {
          label: `${TITLE}…`,
          icon: "px-trash",
          action: () =>
            ask(entry, program).catch(async (error: unknown) => {
              if (wasNotAllowed(error)) return;
              await alertDialog(
                `${entry.name} was not uninstalled. ${error instanceof Error ? error.message : String(error)}`,
                { title: TITLE },
              );
            }),
        },
      ];
    },
  };
}
