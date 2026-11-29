// A terminal tab attached directly to a command. The tab owns the process's
// input and output, so desktop launches need no shell or startup banner.

import type { ShellSession } from "./terminal-window.ts";

export interface CommandContext {
  stdin: { read(): Promise<Uint8Array | null> };
  stdout: { write(bytes: Uint8Array): void };
  stderr: { write(bytes: Uint8Array): void };
  signal: AbortSignal;
}

export type CommandRunner = (context: CommandContext) => Promise<number>;

const encoder = new TextEncoder();

export function createCommandSession(run: CommandRunner): ShellSession {
  const abort = new AbortController();
  const queued: Uint8Array[] = [];
  const readers: Array<(chunk: Uint8Array | null) => void> = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const pending: Uint8Array[] = [];
  const inputDecoder = new TextDecoder();
  const outputDecoder = new TextDecoder();
  let line = "";
  let closed = false;
  let escape: "none" | "start" | "csi" = "none";

  function emit(text: string): void {
    const bytes = encoder.encode(text);
    if (listeners.size) for (const listener of listeners) listener(bytes);
    else pending.push(bytes);
  }
  function enqueue(bytes: Uint8Array): void {
    const reader = readers.shift();
    if (reader) reader(bytes);
    else queued.push(bytes);
  }
  function eof(): void {
    if (closed) return;
    closed = true;
    for (const reader of readers.splice(0)) reader(null);
  }
  const stdin = {
    read(): Promise<Uint8Array | null> {
      const next = queued.shift();
      if (next) return Promise.resolve(next);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => readers.push(resolve));
    },
  };
  const sink = {
    write(bytes: Uint8Array) {
      emit(outputDecoder.decode(bytes, { stream: true }).replace(/\r?\n/g, "\r\n"));
    },
  };

  void run({ stdin, stdout: sink, stderr: sink, signal: abort.signal })
    .then(
      (code) => {
        emit(`\r\n[Process exited with status ${String(code)}]\r\n`);
      },
      (error: unknown) => {
        emit(`\r\n[Process failed: ${error instanceof Error ? error.message : String(error)}]\r\n`);
      },
    )
    .finally(eof);

  return {
    onData(listener) {
      listeners.add(listener);
      for (const bytes of pending.splice(0)) listener(bytes);
    },
    write(bytes) {
      if (closed) return;
      const text = inputDecoder.decode(bytes, { stream: true });
      for (const char of text) {
        if (escape === "start") {
          escape = char === "[" ? "csi" : "none";
          continue;
        }
        if (escape === "csi") {
          if (char >= "@" && char <= "~") escape = "none";
          continue;
        }
        if (char === "\x1b") {
          escape = "start";
          continue;
        }
        if (char === "\r" || char === "\n") {
          emit("\r\n");
          enqueue(encoder.encode(line + "\n"));
          line = "";
        } else if (char === "\x7f" || char === "\b") {
          if (line) {
            line = line.slice(0, -1);
            emit("\b \b");
          }
        } else if (char === "\x03") {
          emit("^C\r\n");
          abort.abort();
          eof();
        } else if (char === "\x04") {
          if (!line) eof();
        } else if (char >= " ") {
          line += char;
          emit(char);
        }
      }
    },
    resize() {},
    kill() {
      abort.abort();
      eof();
      listeners.clear();
      pending.length = 0;
    },
  };
}
