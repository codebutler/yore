// monitor-text.ts — pure text shaping for the QEMU human-monitor debug
// console (vm-view's Debug Console panel). The monitor speaks through a
// readline(3)-style frontend, so the byte stream is littered with terminal
// control noise: ANSI CSI sequences (cursor movement, erase-line), BEL beeps,
// and bare-\r "redraw this line from column 0" updates. This module folds
// that stream into clean scrollback lines + a live partial line (the
// "(qemu) " prompt never ends in \n, so the partial IS the prompt).
//
// Pure + stateful-per-parser (no DOM, no worker types) so it's bun-testable
// and legal under the no-DOM gate; index.ts feeds it decoded chunks and
// mirrors the result into vm-view's signals.

export interface MonitorParseResult {
  /** Lines completed by this chunk, in order (scrollback appends). */
  lines: string[];
  /** The current unterminated line (readline prompt / mid-echo input). */
  partial: string;
}

export interface MonitorParser {
  push(chunk: string): MonitorParseResult;
}

// These patterns intentionally match terminal control bytes (ESC 0x1b, BEL
// 0x07) — that's the whole job of stripping readline's escape noise — so the
// no-control-regex lint is disabled for each.
// A COMPLETE escape we strip: a CSI sequence (ESC [ params final-letter) or
// any other two-char ESC sequence readline emits (ESC c, ESC ( B, …).
// eslint-disable-next-line no-control-regex
const ANSI_COMPLETE = /\x1b(?:\[[0-9;?]*[A-Za-z]|[^[])/g;
// An INCOMPLETE escape at the very end of a chunk (ESC alone, or ESC [ with
// params but no final letter yet) — carried into the next push so a sequence
// split across chunk boundaries still strips cleanly.
// eslint-disable-next-line no-control-regex
const ANSI_TRAILING = /\x1b(?:\[[0-9;?]*)?$/;
// BEL (0x07) — the monitor rings it on some inputs; drop it.
// eslint-disable-next-line no-control-regex
const BEL = /\x07/g;

export function createMonitorParser(): MonitorParser {
  let partial = "";
  // Escape bytes carried across a chunk boundary (see ANSI_TRAILING).
  let escCarry = "";
  // A chunk-final \r: whether it was "\r\n" (newline) or a bare-\r redraw is
  // unknowable until the next chunk's first char arrives.
  let pendingCR = false;

  return {
    push(chunk: string): MonitorParseResult {
      const lines: string[] = [];
      let text = escCarry + chunk;
      escCarry = "";
      const trailing = text.match(ANSI_TRAILING);
      if (trailing) {
        escCarry = trailing[0];
        text = text.slice(0, -escCarry.length);
      }
      text = text.replace(ANSI_COMPLETE, "").replace(BEL, "");

      for (const ch of text) {
        if (pendingCR) {
          pendingCR = false;
          if (ch === "\n") {
            lines.push(partial);
            partial = "";
            continue;
          }
          partial = ""; // bare CR: readline redraws from column 0
        }
        if (ch === "\r") {
          pendingCR = true;
          continue;
        }
        if (ch === "\n") {
          lines.push(partial);
          partial = "";
          continue;
        }
        partial += ch;
      }
      return { lines, partial };
    },
  };
}
