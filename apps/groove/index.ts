import {
  documentSaves,
  isUndecidedSave,
  type DocumentSaves,
} from "../../sdk/system/documents/saves.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
// One MIDI document per inode. The shared document service owns drafts,
// Save/Export, recents, close confirmation, history and rename/move policy.
import type { Window } from "../../sdk/gui/toolkit.ts";
import * as files from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import {
  createDraft,
  restoreDrafts,
  markDocumentEdited,
  setDocumentHistory,
  setDocumentRevert,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import { openFileDialog, alertDialog } from "../../sdk/system/dialog.ts";
import { signal } from "../../sdk/std/signal.ts";
import { createEditor, type Editor } from "./model.ts";
import { createTransport, type Transport } from "./transport.ts";
import { blankSong, parseSong, encodeSong, nextId, type Song } from "./midi-file.ts";
import { buildGrooveView } from "./view.ts";
import { loadState } from "./store.ts";

function record(song: Song) {
  const data = encodeSong(song);
  return {
    type: "music",
    creator: "groove",
    mime: "audio/midi",
    blob: new Blob([data.slice().buffer]),
    size: data.length,
  };
}
function newSong(): Song {
  const song = blankSong();
  const old = loadState();
  const micros = Math.round(60e6 / old.bpm);
  const firstTrack = song.tracks[0];
  const tempo = firstTrack?.[0];
  if (!tempo) throw new Error("New MIDI song is missing its tempo event");
  tempo.data = [(micros >> 16) & 255, (micros >> 8) & 255, micros & 255];
  let id = nextId(song);
  const drums = [
    {
      id: id++,
      tick: 0,
      status: 0xff,
      meta: 3,
      data: Array.from(new TextEncoder().encode("Drums")),
    },
    { id: id++, tick: 0, status: 0xc9, data: [0] },
  ];
  const pitches = [36, 38, 42, 46, 39, 45, 75, 51];
  old.pattern.forEach((row, v) => {
    row.forEach((on, step) => {
      const pitch = pitches[v];
      if (pitch === undefined) throw new Error(`Missing drum pitch for row ${String(v)}`);
      if (on)
        drums.push(
          { id: id++, tick: step * 120, status: 0x99, data: [pitch, 100] },
          { id: id++, tick: step * 120 + 100, status: 0x89, data: [pitch, 0] },
        );
    });
  });
  song.tracks.push(drums);
  return song;
}
interface Entry {
  win: Window;
  editor: Editor;
  transport: Transport;
  flush(): Promise<void>;
}
export function create() {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<void>>();
  let restored = false;
  let retired = false;
  const readRetired = () => retired;
  function report(error: unknown) {
    if (!retired)
      void alertDialog(error instanceof Error ? error.message : String(error), { title: "Groove" });
  }
  const config: DocumentCfg = {
    app: "groove",
    type: "music",
    appLabel: "Groove",
    fileIcon: "px-keyboard-music",
    folderIcon: "px-keyboard-music",
    draftBody: () => record(newSong()),
    open: (path) => show(path).catch(report),
    exporter: {
      formats: ["mid"],
      build(win) {
        return promiseFrom(() => {
          const entry = [...entries.values()].find((e) => e.win === win);
          return entry ? encodeSong(entry.editor.song.get()) : null;
        });
      },
    },
    save: (win) => [...entries.values()].find((e) => e.win === win)?.flush(),
    beforeClose: (win) => {
      [...entries.values()].find((e) => e.win === win)?.transport.stop();
    },
  };
  async function library(win?: Window) {
    try {
      const path = await openFileDialog({
        title: "Open MIDI in Groove",
        folder: files.folder("music"),
        fileAccept: ".mid,.midi,.rmi",
        parent: win,
      });
      if (path && !retired) await show(path);
    } catch (error) {
      report(error);
    }
  }
  async function open(path: string) {
    const stat = await files.stat(path);
    if (!stat?.id) throw new Error("That MIDI file is no longer available.");
    const existing = entries.get(stat.id);
    if (existing) {
      showWindowGroup(existing.win);
      return;
    }
    const data = new Uint8Array(await (await files.readBlob(path)).arrayBuffer());
    const song = parseSong(data);
    if (retired) return;
    if (!files.isWritablePath(path)) {
      const copy = await createDraft({ ...config, draftBody: record(song) });
      await show(copy);
      return;
    }
    const id = stat.id;
    const saveStatus = signal("Saved");
    let win: Window | undefined;
    let transport: Transport | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    let closed = false;
    let saves: DocumentSaves<ReturnType<typeof record>> | null = null;
    const write = async (payload: ReturnType<typeof record>, to: files.WriteOptions) => {
      const {
        file: _file,
        body: _body,
        blob: _blob,
        id: _id,
        name: _name,
        path: _path,
        parent: _parent,
        parentId: _parentId,
        modifiedAt: _modifiedAt,
        writable: _writable,
        ...metadata
      } = await files.readById(id);
      return files.writeById(id, { ...metadata, ...payload }, to);
    };
    const editor = createEditor(song, () => {
      transport?.stop();
      dirty = true;
      if (win) markDocumentEdited(win);
      saveStatus.set("Saving…");
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void flush().catch((error: unknown) => {
          // (The user has just been asked about it.)
          if (!isUndecidedSave(error)) report(error);
        });
      }, 250);
    });
    transport = createTransport(editor);
    function flush(): Promise<void> {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!saves) return Promise.resolve();
      if (!dirty) return saves.settled();
      dirty = false;
      return saves.save(record(editor.song.get()));
    }
    try {
      const mounted = await mountToolkitInstanceWindow(
        {
          app: "groove",
          instanceKey: id,
          title: `groove:${id}`,
          label: path.slice(path.lastIndexOf("/") + 1),
          document: config,
          minimized: true,
          isolated: true,
          width: 1120,
          height: 650,
          minWidth: 760,
          minHeight: 470,
        },
        (window) =>
          buildGrooveView(window, {
            editor,
            transport: transport,
            saveStatus,
            library: () => void library(window),
            report,
          }),
      );
      win = mounted.win;
      if (readRetired()) {
        transport.dispose();
        editor.dispose();
        mounted.value.dispose();
        await closeWindow(win);
        return;
      }
      const player = transport;
      const saving = documentSaves(win, write, {
        saved: () => {
          if (!dirty) saveStatus.set("Saved");
        },
        failed: (error) => {
          dirty = true;
          saveStatus.set(isUndecidedSave(error) ? "Not saved" : "Save failed");
        },
        file: id,
        // (What plays is played to its end.)
        isBusy: () => player.playing.get(),
      });
      saves = saving;
      saving.loaded(stat, record(song));
      const entry: Entry = { win, editor, transport, flush };
      entries.set(id, entry);
      setDocumentHistory(win, editor.history);
      setDocumentRevert(win, {
        enabled: () => !closed,
        flush,
        apply: async ({ ifUnedited, replacing } = {}) => {
          const shown = editor.song.get();
          const current = await files.statById(id);
          if (!current?.path) return;
          const now = parseSong(
            new Uint8Array(await (await files.readBlob(current.path)).arrayBuffer()),
          );
          if (ifUnedited) {
            // (What was edited is saved in a moment, and that asks whose stays.)
            if (dirty || timer || editor.song.get() !== shown) return;
            if (JSON.stringify(now) === JSON.stringify(shown)) {
              saving.loaded(current, record(shown));
              return;
            }
          }
          if (replacing?.() === false) return;
          if (timer) clearTimeout(timer);
          timer = null;
          dirty = false;
          transport?.stop();
          saving.loaded(current, record(now));
          editor.song.set(now);
          editor.selection.set([]);
          editor.history.sync();
        },
      });
      const unfollow = followById(files, id, {
        onPath: (newPath) => {
          if (newPath) win?.title(newPath.slice(newPath.lastIndexOf("/") + 1));
        },
        onGone: () => {
          if (win) void closeWindow(win);
        },
      });
      win.own(() => {
        closed = true;
        if (timer) clearTimeout(timer);
        unfollow();
        transport.dispose();
        editor.dispose();
        mounted.value.dispose();
        entries.delete(id);
      });
      showWindowGroup(win);
    } catch (error) {
      transport.dispose();
      editor.dispose();
      throw error;
    }
  }
  async function show(path?: string): Promise<void> {
    if (retired) return;
    if (!path) {
      if (entries.size) {
        for (const e of entries.values()) showWindowGroup(e.win);
        return;
      }
      if (!restored) {
        restored = true;
        if (await restoreDrafts(config)) return;
      }
      path = await createDraft(config);
    }
    if (readRetired()) return;
    const key = path;
    const current = pending.get(key);
    if (current) return current;
    const task = open(key).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }
  return {
    show,
    openFile: (entry: { path?: string } | null) =>
      entry?.path ? show(entry.path) : Promise.resolve(),
    hide: () => {
      for (const entry of entries.values()) hideWindowGroup(entry.win);
    },
    isVisible: () => [...entries.values()].some((e) => !e.win.isClosed() && !e.win.isMinimized()),
    async onQuit() {
      retired = true;
      for (const entry of entries.values()) entry.transport.dispose();
      await Promise.all([...entries.values()].map((entry) => entry.flush()));
    },
  };
}
