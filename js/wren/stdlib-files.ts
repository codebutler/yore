// The Wren stdlib's hand-written bootstrap files under js/wren/stdlib/, in
// load order: pure-Wren helpers compiled into every stdlib VM's "main"
// module. A leaf (no imports), so Help can list them without loading the
// stdlib's host bindings. Every generated class is a module a program
// imports instead (js/wren/stdlib.ts).

export const STDLIB_FILES = ["json.wren", "ensure.wren", "runtime.wren"] as const;

/** Hand-written Wren library modules a program imports, by module name →
 *  file. Named after the file's path, like a generated module
 *  (js/wren/gen/module-path.ts). */
export const STDLIB_MODULE_FILES: Readonly<Record<string, string>> = {
  "wren/stdlib/folder-action": "folder-action.wren",
};
