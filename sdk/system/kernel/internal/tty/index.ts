// sdk/system/kernel/internal/tty/ — the pseudo-terminal layer (§7 of docs/terminal.md). Public
// surface: a Pty pair (master/slave + winsize) cross-wired through a
// LineDiscipline (cooked/raw editing, control-char → signal mapping, echo).
// A shared service dir like js/network/ — outlives any one terminal window;
// each terminal opens its own pty on it.
export { openPty } from "./pty.ts";
export { LineDiscipline } from "./line-discipline.ts";
