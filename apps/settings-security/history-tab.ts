// File History tab for Settings ▸ Security: what the older versions of files
// take, which files they are of, the ones whose file is gone, and clearing
// them. (One file's versions are in its own Version History.)

import { computed, effect, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import { byteSize } from "../../sdk/std/number-format.ts";
import {
  Box,
  Button,
  Checkbox,
  Frame,
  Icon,
  Notice,
  Style,
  Text,
  accentColor as accent,
  each,
  foregroundColor as fg,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { fileContents, type TextIndexState } from "../../sdk/system/files/contents.ts";
import { alertDialog, confirmDialog, saveFileDialog } from "../../sdk/system/dialog.ts";
import {
  clearAllHistory,
  clearFileHistory,
  historyUsage,
  restoreGoneFile,
  type HistoryFile,
  type HistoryUsage,
} from "../../sdk/system/files/history.ts";
import { buildLeftoversPanel } from "./leftovers-panel.ts";

export interface FileHistoryTab {
  readonly widget: Box;
  refresh(): Promise<void>;
}

/** The files shown of each list; the rest are counted. */
const SHOWN = 50;

const count = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? "" : "s"}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** "312 MB of 2.1 GB, and 40 MB of versions with a name". */
export function usageLine(usage: HistoryUsage | null): string {
  if (!usage) return "No versions are kept here.";
  if (usage.files.length === 0) return "No older versions are kept yet.";
  const space = byteSize(usage.bytes);
  const of = usage.limit === null ? space : `${space} of ${byteSize(usage.limit)}`;
  return usage.namedBytes ? `${of}, and ${byteSize(usage.namedBytes)} of versions with a name` : of;
}

/** "12 versions, 2 named · 3 MB". */
export function fileLine({ versions, named, bytes, state }: HistoryFile): string {
  const names = named ? `, ${String(named)} named` : "";
  const away = state === "away" ? "disk not connected · " : "";
  return `${away}${count(versions, "version")}${names} · ${byteSize(bytes)}`;
}

/** "12,340 files, 81 MB; 200 still to read". */
export function wordsLine({ isOn, files, left, bytes, waits }: TextIndexState): string {
  if (!isOn) return "Off: nothing is kept.";
  if (files === null) return "";
  const all = `${files.toLocaleString("en")} ${files === 1 ? "file" : "files"}, ${byteSize(bytes)}`;
  if (waits === "stuck") return `${all}; new and changed files cannot be read now`;
  return left ? `${all}; ${left.toLocaleString("en")} still to read` : all;
}

/** Whether Find may look inside files, and what is kept for it. */
function wordsPanel(window: Window): Frame | null {
  const contents = fileContents();
  if (!contents) return null;
  const state = signal(contents.read());
  window.own(
    contents.subscribe(() => {
      state.set(contents.read());
    }),
  );
  const check = new Checkbox("Find looks inside files")
    .bindChecked(computed(() => state.get().isOn))
    .onChange((on) => {
      contents
        .switchOn(on)
        .catch((error: unknown) =>
          alertDialog(messageOf(error), { parent: window, title: "Find Looks Inside Files" }),
        )
        .finally(() => {
          state.set(contents.read());
          check.checked(state.get().isOn);
        });
    });
  const panel = new Frame("Words in Files").look("panel").padX(0).padB(8).gap(8);
  panel.titleWidget?.padX(10);
  return panel
    .child(
      new Text(
        "A list of the words in the texts and documents of your own folder, on this computer " +
          "alone. Hidden folders and the Library are left out. Switching it off deletes the list.",
      )
        .size(13)
        .lineHeight(1.45)
        .padX(10)
        .foreground(fg(0.55)),
    )
    .child(new Box().padX(10).child(check))
    .child(new Text().padX(10).bindText(computed(() => wordsLine(state.get()))));
}

/** `isOpen`: whether the tab is the one that is shown. */
export function buildFileHistoryTab(window: Window, isOpen: ReadSignal<boolean>): FileHistoryTab {
  const usage = signal<HistoryUsage | null>(null);
  const loaded = signal(false);
  const busy = signal(false);
  const failure = signal<string | null>(null);

  async function refresh(): Promise<void> {
    try {
      usage.set(await historyUsage());
      failure.set(null);
    } catch (error) {
      usage.set(null);
      failure.set(`The versions can't be read: ${messageOf(error)}`);
    }
    loaded.set(true);
  }

  /** Runs one change, and shows what there is after it. */
  async function change(title: string, run: () => Promise<unknown>): Promise<void> {
    busy.set(true);
    try {
      await run();
    } catch (error) {
      await alertDialog(messageOf(error), { parent: window, title });
    } finally {
      await refresh();
      busy.set(false);
    }
  }

  async function clearAll(): Promise<void> {
    const sure = await confirmDialog(
      "Delete every older version of every file, the named ones too? The files stay as they are now. This cannot be undone.",
      { parent: window, title: "Clear All History", okLabel: "Clear All" },
    );
    if (sure) await change("Clear All History", clearAllHistory);
  }

  async function clearFile(file: HistoryFile): Promise<void> {
    const name = nameOf(file.path);
    const sure = await confirmDialog(
      file.state === "gone"
        ? `Delete what is left of “${name}”? The file itself is gone, so this cannot be undone.`
        : `Delete every older version of “${name}”, the named ones too? This cannot be undone.`,
      { parent: window, title: "Clear History", okLabel: "Clear" },
    );
    if (sure) await change("Clear History", () => clearFileHistory(file.id));
  }

  async function restore(file: HistoryFile): Promise<void> {
    const path = await saveFileDialog({
      parent: window,
      title: "Restore",
      okLabel: "Restore",
      folder: folderOf(file.path),
      name: nameOf(file.path),
    });
    if (path !== null) await change("Restore", () => restoreGoneFile(file.id, path));
  }

  function row(file: HistoryFile): Box {
    const small = (label: string, run: () => Promise<void>) =>
      new Button(label)
        .minW(0)
        .padX(8)
        .flexNone()
        .bindEnabled(computed(() => !busy.get()))
        .onClick(() => void run());
    return new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padY(3)
      .padX(10)
      .hover(new Style().background(accent(0.08)))
      .child(new Icon("file").w(16).h(16).foreground(accent(0.8)).flexNone())
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .tooltip(file.path)
          .child(new Text(nameOf(file.path)).ellipsis().foreground(fg(0.95)))
          .child(new Text(fileLine(file)).size(13).ellipsis().foreground(fg(0.55))),
      )
      .child(
        file.state === "gone"
          ? new Box()
              .flexRow()
              .gap(4)
              .flexNone()
              .child(small("Restore…", () => restore(file)))
              .child(small("Clear…", () => clearFile(file)))
          : small("Clear…", () => clearFile(file)),
      );
  }

  function list(title: string, about: string, files: () => readonly HistoryFile[]): Frame {
    const all = computed(files);
    const panel = new Frame(title).look("panel").padX(0).padB(8).gap(4);
    panel.titleWidget?.padX(10);
    return panel
      .child(hint(about))
      .child(
        each(
          computed(() => all.get().slice(0, SHOWN)),
          row,
        ).flexCol(),
      )
      .child(
        hint("")
          .bindText(computed(() => `And ${count(all.get().length - SHOWN, "more file")}.`))
          .bindVisible(computed(() => all.get().length > SHOWN)),
      )
      .bindVisible(computed(() => all.get().length > 0));
  }

  const hint = (text: string) =>
    new Text(text).size(13).lineHeight(1.45).padX(10).foreground(fg(0.55));

  const panel = new Frame("File History").look("panel").padX(0).padB(8).gap(8);
  panel.titleWidget?.padX(10);
  panel
    .child(
      hint(
        "Older versions of a file are kept as it changes. The oldest without a name go " +
          "first when they take too much. Deleting a file for good deletes its versions too.",
      ),
    )
    .child(
      new Text().padX(10).bindText(computed(() => (loaded.get() ? usageLine(usage.get()) : ""))),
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
        .padX(10)
        .child(
          new Button("Clear All History…")
            .bindEnabled(computed(() => !busy.get() && !!usage.get()?.files.length))
            .onClick(() => void clearAll()),
        ),
    );

  // Every file's record is looked at: only for somebody who has this tab open.
  const left = buildLeftoversPanel(window);
  effect(() => {
    if (isOpen.get()) untrack(() => void left.look());
  });

  const files = () => usage.get()?.files ?? [];
  const words = wordsPanel(window);
  return {
    widget: new Box()
      .flexCol()
      .gap(10)
      .p(8)
      .grow()
      .minH(0)
      .scrollY()
      .child(panel)
      .children(words ? [words] : [])
      .child(left.widget)
      .child(
        list(
          "Files That Are Gone",
          "Deleted by another program, or moved by one to where they are not found.",
          () => files().filter(({ state }) => state === "gone"),
        ),
      )
      .child(
        list("What Fills the Space", "The files whose versions take most.", () =>
          files().filter(({ state }) => state !== "gone"),
        ),
      ),
    async refresh() {
      await Promise.all([refresh(), isOpen.get() ? left.look() : null]);
    },
  };
}
