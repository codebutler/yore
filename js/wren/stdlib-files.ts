// The Wren stdlib's hand-written source files under js/wren/stdlib/, in load
// order. A leaf (no imports) so readers other than the VM loader — Help's
// generated Desktop Library reference — can list them without loading the
// stdlib's host bindings. The generated classes (VFS, Clipboard, Dialog,
// Timer, TimerHandle, Date) are not files: see stdlib/services.ts.

export const STDLIB_FILES = [
  "json.wren",
  "ensure.wren",
  "runtime.wren",
  "font.wren",
  "time.wren",
  "app.wren",
  "bus.wren",
  "folder-action.wren",
] as const;
