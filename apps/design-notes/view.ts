// The list of notes: a check box for done, the words, the window. Beside it the
// note's words to change and its picture. No text explains anything; what the
// buttons do is their icon, their name and their key.

import { Command } from "../../sdk/gui/commands.ts";
import { ListDetail } from "../../sdk/gui/layout.ts";
import {
  Box,
  computed,
  Icon,
  Image,
  signal,
  TextArea,
  Tree,
  type TreeNode,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { effect, onCleanup } from "../../sdk/std/signal.ts";
import {
  deleteDesignNote,
  DESIGN_NOTES_KEY,
  designNotes,
  designNotesAvailable,
  editDesignNote,
  exportDesignNotes,
  takeDesignNotes,
  watchDesignNotes,
  type SavedDesignNote,
} from "../../sdk/system/design-notes.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { readURL } from "../../sdk/system/files.ts";

export interface DesignNotesView {
  /** Resolves once an edit still being saved is. */
  settled(): Promise<void>;
  dispose(): void;
}

const row = ({ path, note }: SavedDesignNote): TreeNode => ({
  id: path,
  label: note.text.split("\n")[0] ?? "",
  check: note.done ? "on" : "off",
  muted: note.done,
  ...(note.window ? { detail: note.window } : {}),
});

function designNotesView(cx: ViewCx): { root: Window; settled(): Promise<void> } {
  const { window } = cx;
  const lifetime = new AbortController();
  onCleanup(() => {
    lifetime.abort();
  });
  const live = () => !lifetime.signal.aborted;

  const notes = signal<readonly SavedDesignNote[]>([]);
  const chosen = signal<string | null>(null);
  const current = computed(() => notes.get().find((each) => each.path === chosen.get()) ?? null);

  const failed = (title: string, message: string) => (error: unknown) => {
    console.error("[design-notes]", error);
    if (live()) void alertDialog(message, { title, parent: window });
  };

  async function load(): Promise<void> {
    const next = await designNotes();
    if (!live()) return;
    notes.set(next);
    if (!next.some((each) => each.path === chosen.get())) chosen.set(next[0]?.path ?? null);
  }
  const reload = (): void => {
    load().catch(
      failed("Notes Not Read", "The notes couldn't be read. Close this window and open it again."),
    );
  };
  reload();
  watchDesignNotes(reload, lifetime.signal);

  // ── The list ──────────────────────────────────────────────────────────
  // One change after another: each reads the file it writes.
  let saving: Promise<void> = Promise.resolve();
  const change = (path: string, what: Parameters<typeof editDesignNote>[1]): void => {
    saving = saving
      .then(() => editDesignNote(path, what))
      .catch(failed("Not Saved", "The change wasn't saved. Try again."));
  };
  const list = new Tree()
    .ariaLabel("Notes")
    .onSelect((id) => {
      chosen.set(id);
    })
    .onCheck((id, on) => {
      change(id, { done: on });
    });
  effect(() => {
    list.nodes(notes.get().map(row));
  });
  effect(() => {
    list.value(chosen.get());
  });

  // ── The note ──────────────────────────────────────────────────────────
  let edited: string | null = null;
  let editing: SavedDesignNote | null = null;
  const save = (): void => {
    const text = edited?.trim();
    edited = null;
    if (editing && text && text !== editing.note.text) change(editing.path, { text });
  };
  const words = new TextArea()
    .rows(4)
    .resizable("none")
    .ariaLabel("Note")
    .onInput((text) => {
      edited = text;
    })
    .onBlur(save);
  effect(() => {
    const saved = current.get();
    // Another note, or a change made elsewhere; never over what is being typed.
    if (saved?.path !== editing?.path) save();
    else if (edited !== null) return;
    editing = saved;
    words.value(saved?.note.text ?? "");
  });
  const picture = signal<string | null>(null);
  effect(() => {
    const path = current.get()?.picture ?? null;
    picture.set(null);
    if (path)
      readURL(path).then(
        (url) => {
          if (live() && current.get()?.picture === path) picture.set(url);
        },
        (error: unknown) => {
          console.warn("[design-notes] no picture", error);
        },
      );
  });
  const detail = new Box()
    .flexCol()
    .gap(8)
    .p(8)
    .children([
      words,
      new Image()
        .fit("contain")
        .grow()
        .minH(0)
        .bindSource(picture)
        .bindVisible(computed(() => picture.get() !== null)),
      new Icon("image-off")
        .ariaLabel("No picture")
        .bindVisible(computed(() => current.get()?.picture === null)),
    ]);

  // ── Commands ──────────────────────────────────────────────────────────
  const any = computed(() => notes.get().length > 0);
  window.addCommand(
    new Command("design-notes.new", "New Note")
      .icon("message")
      .group("Notes")
      .shortcut(DESIGN_NOTES_KEY)
      .bindEnabled(computed(() => designNotesAvailable()))
      .onRun(takeDesignNotes),
  );
  window.addCommand(
    new Command("design-notes.delete", "Delete")
      .icon("trash")
      .group("Notes")
      .bindEnabled(computed(() => current.get() !== null))
      .onRun(() => {
        const saved = current.get();
        if (!saved) return;
        edited = null;
        const all = notes.get();
        const at = all.indexOf(saved);
        chosen.set((all[at + 1] ?? all[at - 1])?.path ?? null);
        saving
          .then(() => deleteDesignNote(saved))
          .catch(failed("Not Deleted", "The note wasn't deleted. Try again."));
      }),
  );
  window.addCommand(
    new Command("design-notes.export", "Export")
      .icon("download")
      .group("Notes")
      .bindEnabled(any)
      .onRun(() => {
        save();
        saving
          .then(() => exportDesignNotes())
          .catch(failed("Not Exported", "The notes weren't exported. Try again."));
      }),
  );
  window.toolbar(["design-notes.new", "design-notes.delete", "design-notes.export"], {
    id: "main",
  });
  window.fill().child(
    new ListDetail(list, detail.bindVisible(computed(() => current.get() !== null)), {
      persistKey: "design-notes",
      slotPx: 280,
    }),
  );

  return {
    root: window,
    async settled() {
      save();
      await saving;
    },
  };
}

export function buildDesignNotesView(window: Window): DesignNotesView {
  const { handle, dispose } = mountView(window, designNotesView);
  return { settled: () => handle.settled(), dispose };
}
