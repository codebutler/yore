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
} from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { dirRows, fileRows, normalizePath, type DirRow, type FileEntry } from "./files-model.ts";
import { controlInstance, dimmed } from "./instance.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  numberSpec,
  commonDefaults,
  type ControlType,
  type PropSpec,
  type PropValue,
} from "./types.ts";

async function listing(path: string): Promise<FileEntry[]> {
  try {
    const vfs = await import("../../../vfs/index.ts");
    return (await vfs.list(path)) as FileEntry[];
  } catch {
    // A folder that is gone lists nothing (VB6 raised "Path not found"; a
    // list that simply empties is kinder to a form mid-edit).
    return [];
  }
}

const pathSpec = (description: string): PropSpec => ({
  key: "path",
  label: "Path",
  kind: "text",
  description,
});

export const filelist: ControlType = {
  type: "filelist",
  label: "FileList",
  icon: "wrench-filelist",
  namePrefix: "File",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 30, height: 30 },
  props: [
    ...COMMON_PROPS,
    pathSpec("The folder whose files are listed, e.g. /Home/Documents."),
    {
      key: "pattern",
      label: "Pattern",
      kind: "text",
      description: "Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.",
    },
    numberSpec(
      "listIndex",
      "ListIndex",
      "Which file is selected, counting from 0; -1 selects none.",
      {
        min: -1,
      },
    ),
    {
      key: "fileName",
      label: "FileName",
      kind: "text",
      description: "The selected file's name. Setting it selects that file.",
    },
  ],
  events: [
    { name: "Click", params: [], description: "A file was selected (by the user or by code)." },
    { name: "DblClick", params: [], description: "The user double-clicked a file." },
    { name: "PathChange", params: [], description: "Path changed." },
    ...INPUT_EVENTS,
  ],
  methods: [
    { name: "listCount", params: [], getter: true, description: "How many files are listed." },
    { name: "item", params: ["index"], description: "The name of the file at index (from 0)." },
  ],
  firesOnSet: [
    { prop: "path", event: "PathChange" },
    { prop: "listIndex", event: "Click" },
  ],
  visual: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    path: "/Home/Documents",
    pattern: "*.*",
    listIndex: -1,
    fileName: "",
  }),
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
        fire?.("Click", { listIndex: Number(id), fileName: rows[Number(id)] ?? "" });
      },
      onDblClick: (id) => {
        if (mode !== "run") return;
        fire?.("DblClick", { listIndex: Number(id), fileName: rows[Number(id)] ?? "" });
      },
    })
      .fill()
      .scrollY()
      .boxBorder()
      .border(foregroundColor(0.35));
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    let shown = "";
    let generation = 0;
    let wanted: { index: number; name: string } = { index: -1, name: "" };
    const select = () => {
      // FileName wins over ListIndex when it names a listed file.
      const byName = wanted.name ? rows.indexOf(wanted.name) : -1;
      const index = byName >= 0 ? byName : wanted.index < rows.length ? wanted.index : -1;
      current.set(index >= 0 ? String(index) : null);
      write?.({ listIndex: index, fileName: index >= 0 ? rows[index]! : "" });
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
    return controlInstance(
      widget,
      props,
      (values) => {
        wanted = {
          index: Number(values.listIndex ?? -1),
          name: typeof values.fileName === "string" ? values.fileName : "",
        };
        const path = String(values.path ?? "/");
        const pattern = String(values.pattern ?? "*.*");
        if (`${path}\n${pattern}` === shown) select();
        else load(path, pattern);
        widget.opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (emit, record) => {
        fire = (event, changes) => emit(event, [], changes);
        write = record;
        return {
          call: (name, args, values) => {
            if (name === "refresh") {
              shown = "";
              load(String(values.path ?? "/"), String(values.pattern ?? "*.*"));
              return {};
            }
            if (name === "listCount") return { result: rows.length };
            if (name === "item") {
              const i = Number(args[0]);
              if (!Number.isInteger(i) || i < 0 || i >= rows.length)
                throw new Error(`item: index ${String(args[0])} is not in the list.`);
              return { result: rows[i]! };
            }
            throw new Error(`FileList has no method ${name}.`);
          },
        };
      },
    );
  },
};

export const dirlist: ControlType = {
  type: "dirlist",
  label: "DirList",
  icon: "wrench-dirlist",
  namePrefix: "Dir",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 30, height: 30 },
  props: [...COMMON_PROPS, pathSpec("The open folder. Double-clicking a folder opens it.")],
  events: [
    { name: "Change", params: [], description: "Path changed (a folder was opened)." },
    { name: "Click", params: [], description: "The user selected a folder." },
    ...INPUT_EVENTS,
  ],
  firesOnSet: [{ prop: "path", event: "Change" }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), path: "/Home" }),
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
    return controlInstance(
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
        fire = (event, changes) => emit(event, [], changes);
        return {
          call: (name) => {
            if (name === "refresh") {
              load(path);
              return {};
            }
            throw new Error(`DirList has no method ${name}.`);
          },
        };
      },
    );
  },
};
