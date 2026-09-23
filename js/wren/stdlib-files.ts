// The Wren stdlib's source files under js/wren/stdlib/, in load order. A leaf
// (no imports) so readers other than the VM loader — Help's generated
// Desktop Library reference — can list them without loading the stdlib's
// host bindings.

export const STDLIB_FILES = [
  "json.wren",
  "ensure.wren",
  "runtime.wren",
  "vfs.wren",
  "dialog.wren",
  "clipboard.wren",
  "time.wren",
  "app.wren",
  "bus.wren",
  "folder-action.wren",
] as const;
