// FileList and DirList — the toolkit's FileList and FolderList, which read
// the VFS through the toolkit's file source (installed by sdk/system/files).
// Drives are the VFS's mounts: a DirList's root row is "/".

import {
  FileList as FileListWidget,
  FolderList,
  foregroundColor,
  inputColor,
} from "../../../gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { defineClass, method, prop } from "../../bindings/define.ts";
import { t } from "../../bindings/types.ts";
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
    const folder = () => String(props.path ?? "/");
    const widget = new FileListWidget(folder(), String(props.pattern ?? "*.*")).fill();
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    let write: ((changes: Record<string, PropValue>) => void) | null = null;
    // SelectedIndex set before the folder is read waits for it.
    let wanted: number | null = null;
    let shown = `${folder()}\n${String(props.pattern ?? "*.*")}`;
    const select = () => {
      const files = widget.getFiles();
      const index = wanted !== null && wanted < files.length ? wanted : null;
      widget.value(index === null ? null : files[index]!);
      write?.({ selectedIndex: index });
    };
    widget.onLoad(() => select());
    const indexOf = (name: string | null) => {
      const at = name === null ? -1 : widget.getFiles().indexOf(name);
      return at >= 0 ? at : null;
    };
    return controlInstance<typeof FileList>(
      widget,
      props,
      (values) => {
        wanted = typeof values.selectedIndex === "number" ? values.selectedIndex : null;
        const path = String(values.path ?? "/");
        const pattern = String(values.pattern ?? "*.*");
        const key = `${path}\n${pattern}`;
        if (key === shown) select();
        else {
          shown = key;
          widget.folder(path).pattern(pattern);
        }
        widget.opacity(dimmed(values));
        if (mode === "run") widget.enabled(values.enabled !== false);
        look(values);
      },
      (fire, store) => {
        write = store.write;
        widget.onChange((name) => {
          if (mode === "run") fire("Click", { selectedIndex: indexOf(name) });
        });
        widget.onItemDoubleClick((name) => {
          if (mode === "run") fire("DblClick", { selectedIndex: indexOf(name) });
        });
        // The files are the folder's: code reads them and the selection.
        const index = () => {
          const at = store.get("selectedIndex");
          return typeof at === "number" ? at : null;
        };
        const choose = (at: number | null, what: string, given: unknown) => {
          const files = widget.getFiles();
          if (at !== null && !(Number.isInteger(at) && at >= 0 && at < files.length))
            throw new Error(`${what}: ${String(given)} is not a listed file.`);
          widget.value(at === null ? null : files[at]!);
          store.write({ selectedIndex: at });
        };
        return {
          members: {
            props: {
              items: { get: () => widget.getFiles() },
              selectedIndex: {
                get: index,
                set: (at) => choose(at, "selectedIndex", at),
              },
              selected: {
                get: () => {
                  const at = index();
                  return at === null ? null : (widget.getFiles()[at] ?? null);
                },
                set: (name) =>
                  choose(name === null ? null : widget.getFiles().indexOf(name), "selected", name),
              },
            },
            methods: {
              reload: () => void widget.reload(),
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
    const widget = new FolderList(String(props.path ?? "/")).fill();
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    return controlInstance<typeof DirList>(
      widget,
      props,
      (values) => {
        widget.folder(String(values.path ?? "/"));
        widget.opacity(dimmed(values));
        if (mode === "run") widget.enabled(values.enabled !== false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => {
          if (mode === "run") fire("Click");
        });
        widget.onChange((path) => {
          if (mode === "run") fire("Change", { path });
        });
      },
    );
  },
});
