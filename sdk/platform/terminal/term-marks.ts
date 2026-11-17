import { itemAt } from "../../std/array.ts";
// Shared OSC 133 state. Adapters report buffer positions; redraw, command
// status, ordering, retention and notifications have one implementation.
import type { TerminalMark } from "../renderer/terminal-surface-contract.ts";

export function createPromptMarks() {
  let nextId = 0;
  let marks: { id: number; line: number; exit: number | undefined; running: boolean }[] = [];
  const cbs = new Set<() => void>();
  const fire = () => {
    for (const cb of cbs) cb();
  };
  return {
    prompt(line: number): number {
      marks = marks.filter((m) => m.line < line);
      const id = ++nextId;
      marks.push({ id, line, exit: undefined, running: false });
      if (marks.length > 500) marks = marks.slice(-500);
      fire();
      return id;
    },
    commandStart() {
      const m = itemAt(marks, marks.length - 1);
      if (m) {
        m.running = true;
        fire();
      }
    },
    commandEnd(status: number) {
      const m = itemAt(marks, marks.length - 1);
      if (m) {
        m.exit = Number.isFinite(status) ? status : 0;
        m.running = false;
        fire();
      }
    },
    prune(minLine: number) {
      const before = marks.length;
      marks = marks.filter((m) => m.line >= minLine);
      if (marks.length !== before) fire();
    },
    /** Buffer reflow/trim observations. A null position means the line left
     * scrollback. IDs belong to this model, never to a vendor object. */
    relocate(positions: readonly { id: number; line: number | null }[]) {
      const change = { happened: false };
      const byId = new Map(positions.map((p) => [p.id, p.line]));
      marks = marks.filter((m) => {
        const line = byId.get(m.id);
        if (line === undefined) return true;
        if (line === null || line < 0) {
          change.happened = true;
          return false;
        }
        if (line !== m.line) {
          m.line = line;
          change.happened = true;
        }
        return true;
      });
      if (change.happened) fire();
    },
    ids: () => marks.map((m) => m.id),
    list: (): TerminalMark[] => marks.map(({ line, exit, running }) => ({ line, exit, running })),
    prev(line: number): number | null {
      for (let i = marks.length - 1; i >= 0; i--) {
        const mark = marks[i];
        if (mark && mark.line < line) return mark.line;
      }
      return null;
    },
    next(line: number): number | null {
      for (const m of marks) if (m.line > line) return m.line;
      return null;
    },
    onChange: (cb: () => void) => (cbs.add(cb), () => cbs.delete(cb)),
  };
}

/**
 * Parse an OSC 133 payload into an action. Payload is everything after
 * "133;": "A", "B", "C", "D" or "D;<status>" (extra `;k=v` params are
 * tolerated and ignored). Returns null for marks we don't act on.
 * @param {string} payload
 * @returns {{ kind: "prompt" } | { kind: "start" } | { kind: "end", status: number } | null}
 */
export function parseOsc133(
  payload: string,
): { kind: "prompt" } | { kind: "start" } | { kind: "end"; status: number } | null {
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
