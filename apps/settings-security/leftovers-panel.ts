// "Left Over from Deleted Folders" on the File History tab: how much there is,
// on a press what it is, and what to do with it. It is not there when nothing
// is left over, which is so on every disk and in most browsers.

import { computed, signal } from "../../sdk/std/signal.ts";
import { byteSize } from "../../sdk/std/number-format.ts";
import {
  Box,
  Button,
  Frame,
  Icon,
  Notice,
  Text,
  accentColor as accent,
  each,
  foregroundColor as fg,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import {
  deleteLeftovers,
  leftovers,
  trashLeftovers,
  type Leftover,
} from "../../sdk/system/files/leftovers.ts";
import { dateTimeText } from "../../sdk/system/time-format.ts";

export interface LeftoversPanel {
  readonly widget: Frame;
  /** Looks at what there is. */
  look(): Promise<void>;
}

/** The items shown at first, and with each "Show More". */
const SHOWN = 50;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const filesText = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "file" : "files"}`;

/** "214 files, 1.3 GB". */
export function leftoversLine(items: readonly Leftover[]): string {
  const files = items.reduce((sum, item) => sum + item.files, 0);
  const bytes = items.reduce((sum, item) => sum + item.bytes, 0);
  if (files > 0) return `${filesText(files)}, ${byteSize(bytes)}`;
  return `${String(items.length)} empty ${items.length === 1 ? "folder" : "folders"}`;
}

/** "folder with 12 files · 3 MB · 12.03.2026, 14:05", and without the first for a
 *  file. `date` writes when it last changed. */
export function leftoverLine(item: Leftover, date: (ms: number) => string): string {
  const last = date(item.modifiedAt);
  if (item.type !== "folder") return `${byteSize(item.bytes)} · ${last}`;
  if (item.files === 0) return `empty folder · ${last}`;
  return `folder with ${filesText(item.files)} · ${byteSize(item.bytes)} · ${last}`;
}

const APP_FILES_QUESTION =
  "Delete these app files for good? Some may be documents from an old Mac in Machines.";

/** "App files: 3 files, 2.1 GB": of what an app kept for itself no more is said. */
export const appFilesLine = (items: readonly Leftover[]) => `App files: ${leftoversLine(items)}`;

/** Where they went: “Left over from deleted folders” in the Trash. */
export const wentLine = (path: string) =>
  `They are in the Trash, in “${path.slice(path.lastIndexOf("/") + 1)}”.`;

export function buildLeftoversPanel(window: Window): LeftoversPanel {
  const all = signal<readonly Leftover[]>([]);
  const items = computed(() => all.get().filter((item) => !item.isApps));
  const apps = computed(() => all.get().filter((item) => item.isApps));
  const failure = signal<string | null>(null);
  /** The folder in the Trash where they were put last. */
  const went = signal<string | null>(null);
  const isOpen = signal(false);
  const shown = signal(SHOWN);
  const busy = signal(false);

  async function look(): Promise<void> {
    went.set(null);
    try {
      all.set((await leftovers()) ?? []);
      failure.set(null);
    } catch (error) {
      all.set([]);
      failure.set(`Couldn’t read these files: ${messageOf(error)}`);
    }
  }

  async function change(title: string, run: () => Promise<unknown>): Promise<void> {
    busy.set(true);
    try {
      await run();
    } catch (error) {
      await alertDialog(messageOf(error), { parent: window, title });
    } finally {
      await look();
      busy.set(false);
    }
  }

  const ids = () => items.get().map(({ id }) => id);

  async function trash(): Promise<void> {
    let folder: string | null = null;
    await change("Put in the Trash", async () => {
      folder = await trashLeftovers(ids());
    });
    went.set(folder);
  }

  async function remove(chosen: readonly Leftover[], question: string): Promise<void> {
    const these = chosen.map(({ id }) => id);
    const sure = await confirmDialog(`${question} You can’t undo this.`, {
      parent: window,
      title: "Delete Files",
      okLabel: "Delete",
      destructive: true,
    });
    if (sure) await change("Delete Files", () => deleteLeftovers(these));
  }

  const button = (label: string) => new Button(label).bindEnabled(computed(() => !busy.get()));
  const row = (item: Leftover) =>
    new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padY(3)
      .padX(10)
      .child(
        new Icon(item.type === "folder" ? "folder" : "file")
          .w(16)
          .h(16)
          .foreground(accent(0.8))
          .flexNone(),
      )
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .child(new Text(item.name).ellipsis().foreground(fg(0.95)))
          .child(
            new Text(leftoverLine(item, dateTimeText)).size(13).ellipsis().foreground(fg(0.55)),
          ),
      );

  const widget = new Frame("Left Over from Deleted Folders").look("panel").padX(0).padB(8).gap(8);
  widget.titleWidget?.padX(10);
  widget
    .bindVisible(
      computed(() => all.get().length > 0 || failure.get() !== null || went.get() !== null),
    )
    .child(
      new Text()
        .padX(10)
        .bindText(computed(() => wentLine(went.get() ?? "")))
        .bindVisible(computed(() => went.get() !== null)),
    )
    .child(
      new Notice()
        .mL(10)
        .mR(10)
        .bindText(computed(() => failure.get() ?? ""))
        .bindVisible(computed(() => failure.get() !== null)),
    )
    .child(
      new Box()
        .flexRow()
        .items("center")
        .gap(10)
        .padX(10)
        .bindVisible(computed(() => items.get().length > 0))
        .child(
          new Text()
            .grow()
            .minW(0)
            .bindText(computed(() => leftoversLine(items.get()))),
        )
        .child(
          new Button()
            .flexNone()
            .bindText(computed(() => (isOpen.get() ? "Hide" : "Show…")))
            .onClick(() => {
              shown.set(SHOWN);
              isOpen.set(!isOpen.get());
            }),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .gap(8)
        .bindVisible(computed(() => isOpen.get() && items.get().length > 0))
        .child(
          each(
            computed(() => items.get().slice(0, shown.get())),
            row,
          ).flexCol(),
        )
        .child(
          new Box()
            .flexRow()
            .padX(10)
            .bindVisible(computed(() => items.get().length > shown.get()))
            .child(
              new Button()
                .bindText(
                  computed(
                    () => `Show More (${(items.get().length - shown.get()).toLocaleString("en")})`,
                  ),
                )
                .onClick(() => {
                  shown.set(shown.get() + SHOWN);
                }),
            ),
        )
        .child(
          new Box()
            .flexRow()
            .gap(8)
            .padX(10)
            .child(button("Put in the Trash").onClick(() => void trash()))
            .child(
              button("Delete…").onClick(
                () => void remove(items.get(), `Delete ${leftoversLine(items.get())} for good?`),
              ),
            ),
        ),
    )
    .child(
      new Box()
        .flexRow()
        .items("center")
        .gap(10)
        .padX(10)
        .bindVisible(computed(() => apps.get().length > 0))
        .child(
          new Text()
            .grow()
            .minW(0)
            .bindText(computed(() => appFilesLine(apps.get()))),
        )
        .child(
          button("Delete…")
            .flexNone()
            .onClick(() => void remove(apps.get(), APP_FILES_QUESTION)),
        ),
    );
  return { widget, look };
}
