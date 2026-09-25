// FileList and DirList — VB6's FileListBox and DirListBox over the VFS, on
// the toolkit `SelectList`. The VFS is imported lazily (the registry, which
// form-model's tests load, stays headless); files-model.ts owns the rows.
// Drives are the VFS's mounts: a DirList's root row is "/".

import {
  Icon,
  SelectList,
  foregroundColor,
  inputColor,
  signal,
  type SelectListItem,
} from "../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { dirRows, fileRows, normalizePath, type DirRow, type FileEntry } from "./files-model.ts";
import { defineClass, method, prop } from "../../wren/bindings/define.ts";
import { t } from "../../wren/bindings/types.ts";
import {
  INPUT_EVENTS,
  VisualControl,
  made,
  pathProp,
  textProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { control, type PropValue } from "./types.ts";

async function listing(path: string): Promise<FileEntry[]> {
  try {
    const vfs = await import("../../../sdk/system/files.ts");
    return (await vfs.list(path)) as FileEntry[];
  } catch {
    // A folder that is gone lists nothing (VB6 raised "Path not found"; a
    // list that simply empties is kinder to a form mid-edit).
    return [];
  }
}

export const FileList = defineClass("FileList", {
  description: "The files in a folder, matching a pattern, for the user to pick from.",
  extends: VisualControl,
  constructors: { new: made("filelist", "FileList") },
  props: {
    path: pathProp(
      "Path",
      "The folder whose files are listed, e.g. /Home/Documents.",
      "/Home/Documents",
      "text",
    ),
    pattern: textProp(
      "Pattern",
      "Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.",
      { default: "*.*" },
    ),
    items: prop(t.list(t.string), "The names of the files listed, as a List.", {
      readOnly: true,
    }),
    selectedIndex: prop(
      t.optional(t.int),
      "Which file is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.",
    ),
    selected: prop(
      t.optional(t.text),
      "The selected file's name, or null. Setting it selects that file (it must be listed); null clears.",
    ),
  },
  methods: {
    reload: method({}, t.void, "Reads the folder again (files added or removed since show up)."),
  },
  events: {
    Click: wrenchEvent(Event, "The user selected a file."),
    DblClick: wrenchEvent(Event, "The user double-clicked a file."),
    ...INPUT_EVENTS,
  },
});

export const filelist = control(FileList, {
  type: "filelist",
  icon: "wrench-filelist",
  namePrefix: "File",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 30, height: 30 },
  list: "files",
  build: (mode, props) => {
    const items = signal<readonly SelectListItem[]>([]);
    const current = signal<string | null>(null);
    let rows: string[] = [];
    let fire: ((event: string, changes?: Record<string, PropValue>) => void) | null = null;
    let write: ((changes: Record<string, PropValue>) => void) | null = null;
    const widget = new SelectList(items, current, {
      empty: "",
      onChange: (id) => {
        if (mode !== "run") return;
        current.set(id);
        fire?.("Click", { selectedIndex: Number(id) });
      },
      onDblClick: (id) => {
        if (mode !== "run") return;
        fire?.("DblClick", { selectedIndex: Number(id) });
      },
    })
      .fill()
      .scrollY()
      .boxBorder()
      .border(foregroundColor(0.35));
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    let shown = "";
    let generation = 0;
    let wanted: number | null = null;
    const select = () => {
      const index = wanted !== null && wanted < rows.length ? wanted : null;
      current.set(index !== null ? String(index) : null);
      write?.({ selectedIndex: index });
    };
    const load = (path: string, pattern: string) => {
      const key = `${path}\n${pattern}`;
      if (key === shown) return;
      shown = key;
      const at = ++generation;
      void listing(normalizePath(path)).then((entries) => {
        if (at !== generation) return;
        rows = fileRows(entries, pattern);
        items.set(rows.map((name, index) => ({ id: String(index), label: name })));
        select();
      });
    };
    return controlInstance<typeof FileList>(
      widget,
      props,
      (values) => {
        wanted = typeof values.selectedIndex === "number" ? values.selectedIndex : null;
        const path = String(values.path ?? "/");
        const pattern = String(values.pattern ?? "*.*");
        if (`${path}\n${pattern}` === shown) select();
        else load(path, pattern);
        widget.opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (emit, store) => {
        fire = emit;
        write = store.write;
        // The files are the folder's: code reads them and the selection.
        const index = () => {
          const at = store.get("selectedIndex");
          return typeof at === "number" ? at : null;
        };
        const choose = (at: number | null, what: string, given: unknown) => {
          if (at !== null && !(Number.isInteger(at) && at >= 0 && at < rows.length))
            throw new Error(`${what}: ${String(given)} is not a listed file.`);
          current.set(at === null ? null : String(at));
          store.write({ selectedIndex: at });
        };
        return {
          members: {
            props: {
              items: { get: () => [...rows] },
              selectedIndex: {
                get: index,
                set: (at) => choose(at, "selectedIndex", at),
              },
              selected: {
                get: () => {
                  const at = index();
                  return at === null ? null : rows[at]!;
                },
                set: (name) => choose(name === null ? null : rows.indexOf(name), "selected", name),
              },
            },
            methods: {
              reload: () => {
                shown = "";
                load(String(store.get("path") ?? "/"), String(store.get("pattern") ?? "*.*"));
              },
            },
          },
        };
      },
    );
  },
});

export const DirList = defineClass("DirList", {
  description: "The folders from the root down to Path, for the user to open.",
  extends: VisualControl,
  constructors: { new: made("dirlist", "DirList") },
  props: {
    path: pathProp("Path", "The open folder. Double-clicking a folder opens it.", "/Home", "text"),
  },
  events: {
    Change: wrenchEvent(Event, "Path changed (a folder was opened)."),
    Click: wrenchEvent(Event, "The user selected a folder."),
    ...INPUT_EVENTS,
  },
});

export const dirlist = control(DirList, {
  type: "dirlist",
  icon: "wrench-dirlist",
  namePrefix: "Dir",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 30, height: 30 },
  build: (mode, props) => {
    const items = signal<readonly SelectListItem[]>([]);
    const current = signal<string | null>(null);
    let rows: DirRow[] = [];
    let fire: ((event: string, changes?: Record<string, PropValue>) => void) | null = null;
    let path = "";
    let generation = 0;
    const load = (next: string) => {
      path = normalizePath(next);
      const at = ++generation;
      void listing(path).then((entries) => {
        if (at !== generation) return;
        rows = dirRows(path, entries);
        items.set(
          rows.map((row, index) => ({
            id: String(index),
            label: row.label,
            leading: new Icon("folder").mL(row.depth * 10),
          })),
        );
        const open = rows.findIndex((row) => row.current);
        current.set(open >= 0 ? String(open) : null);
      });
    };
    const widget = new SelectList(items, current, {
      empty: "",
      onChange: (id) => {
        if (mode !== "run") return;
        current.set(id);
        fire?.("Click");
      },
      onDblClick: (id) => {
        if (mode !== "run") return;
        const row = rows[Number(id)];
        if (!row || row.path === path) return;
        load(row.path);
        fire?.("Change", { path: row.path });
      },
    })
      .fill()
      .scrollY()
      .boxBorder()
      .border(foregroundColor(0.35));
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    return controlInstance<typeof DirList>(
      widget,
      props,
      (values) => {
        const next = normalizePath(String(values.path ?? "/"));
        if (next !== path) load(next);
        widget.opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (emit) => {
        fire = emit;
      },
    );
  },
});
