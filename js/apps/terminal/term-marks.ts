// js/apps/terminal/term-marks.js — OSC 133 shell-integration prompt-mark
// bookkeeping (§6.1 of docs/terminal.md). Pure + dependency-light (`bun
// test`-able): the renderer wrappers feed it the FinalTerm/iTerm2 marks the
// shell emits (A = prompt start, C = command output starts, D;<status> =
// command finished) plus the absolute buffer line each landed on, and the
// app reads the list back to draw the gutter and drive prompt navigation.
//
// Lines are absolute buffer coordinates (scrollback + screen row). Marks
// whose lines scroll off the top of a full scrollback are pruned against the
// caller-reported minimum retained line — the wrappers pass
// `scrollbackLength - maxScrollback`-style floors on each change.

/**
 * @returns {{
 *   prompt: (line: number) => void,
 *   commandStart: () => void,
 *   commandEnd: (status: number) => void,
 *   prune: (minLine: number) => void,
 *   list: () => { line: number, exit: number | undefined, running: boolean }[],
 *   prev: (line: number) => number | null,
 *   next: (line: number) => number | null,
 *   onChange: (cb: () => void) => () => void,
 * }}
 */
export function createPromptMarks(): {
    prompt: (line: number) => void;
    commandStart: () => void;
    commandEnd: (status: number) => void;
    prune: (minLine: number) => void;
    list: () => { line: number; exit: number | undefined; running: boolean; }[];
    prev: (line: number) => number | null;
    next: (line: number) => number | null;
    onChange: (cb: () => void) => () => void;
} {
  /** @type {{ line: number, exit: number | undefined, running: boolean }[]} */
  let marks: { line: number; exit: number | undefined; running: boolean; }[] = [];
  const cbs = new Set<() => void>();
  const fire = () => {
    for (const cb of cbs) cb();
  };

  return {
    // A new prompt was drawn at `line`. A re-drawn prompt (Ctrl+L, resize)
    // can repeat the mark at the same or an earlier line — replace instead
    // of stacking duplicates.
    prompt(line) {
      marks = marks.filter((m) => m.line < line);
      marks.push({ line, exit: undefined, running: false });
      if (marks.length > 500) marks = marks.slice(-500); // bounded bookkeeping
      fire();
    },
    // OSC 133;C — the command at the latest prompt started producing output.
    commandStart() {
      const m = marks[marks.length - 1];
      if (m) {
        m.running = true;
        fire();
      }
    },
    // OSC 133;D;<status> — the command at the latest prompt finished.
    commandEnd(status) {
      const m = marks[marks.length - 1];
      if (m) {
        m.exit = Number.isFinite(status) ? status : 0;
        m.running = false;
        fire();
      }
    },
    // Drop marks that scrolled out of the retained buffer.
    prune(minLine) {
      const before = marks.length;
      marks = marks.filter((m) => m.line >= minLine);
      if (marks.length !== before) fire();
    },
    list: () => marks.slice(),
    // Nearest prompt line strictly above / below `line` (for jump-to-prompt).
    prev(line) {
      for (let i = marks.length - 1; i >= 0; i--) if (marks[i].line < line) return marks[i].line;
      return null;
    },
    next(line) {
      for (const m of marks) if (m.line > line) return m.line;
      return null;
    },
    onChange: (cb) => (cbs.add(cb), () => cbs.delete(cb)),
  };
}

/**
 * Parse an OSC 133 payload into an action. Payload is everything after
 * "133;": "A", "B", "C", "D" or "D;<status>" (extra `;k=v` params are
 * tolerated and ignored). Returns null for marks we don't act on.
 * @param {string} payload
 * @returns {{ kind: "prompt" } | { kind: "start" } | { kind: "end", status: number } | null}
 */
export function parseOsc133(payload: string): { kind: "prompt"; } | { kind: "start"; } | { kind: "end"; status: number; } | null {
  const parts = payload.split(";");
  switch (parts[0]) {
    case "A":
      return { kind: "prompt" };
    case "C":
      return { kind: "start" };
    case "D": {
      const status = Number(parts[1]);
      return { kind: "end", status: Number.isFinite(status) ? status : 0 };
    }
    default:
      return null; // B (prompt end) and unknown marks: no UI effect
  }
}
