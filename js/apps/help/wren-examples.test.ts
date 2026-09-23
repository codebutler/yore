// Every Wren example in Help's Wren section runs — in the same VM Scribe uses
// (the real wasm, the pc stdlib loaded, so reserved class names collide
// exactly as they would in Scribe).
//
// Contract for authors (docs/wren/**/*.md):
//   ```wren        runs in a fresh VM; must finish without an error.
//   ```wren error  must end in a compile or runtime error. A `//! text`
//                  comment names text the error message must contain.
//   //> text       expected output. When a block has any, its printed lines
//                  must equal them exactly, in order (end-of-line or a line
//                  of its own).
//   ```text        illustration only (grammar, output) — not run. Rare.
//
// Host calls (VFS, dialogs, the clock, the clipboard, other apps) are
// answered by a small in-memory desktop below, so the desktop-library
// examples run their real Wren code paths without a browser.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createTestVM, tick } from "../../wren/test-vm.ts";
import { implement } from "../../wren/bindings/define.ts";
import { Clipboard } from "../../wren/stdlib/clipboard.ts";
import { Dialog } from "../../wren/stdlib/dialog.ts";
import { dateHost } from "../../wren/stdlib/date.host.ts";
import { createTimers } from "../../wren/stdlib/timer.host.ts";
import { VFS } from "../../wren/stdlib/vfs.ts";

const ROOT = join(import.meta.dir, "../../..");
const DOCS = join(ROOT, "docs/wren");

interface WrenExample {
  readonly file: string;
  readonly line: number;
  readonly source: string;
  readonly expectError: boolean;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".md") ? [path] : [];
  });
}

function extractExamples(file: string, markdown: string): WrenExample[] {
  const out: WrenExample[] = [];
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(\S*)\s*(.*)$/.exec(lines[i]!);
    if (!open) continue;
    const lang = open[1]!;
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !/^```\s*$/.test(lines[j]!)) body.push(lines[j++]!);
    if (lang === "wren")
      out.push({
        file,
        line: i + 1,
        source: body.join("\n"),
        expectError: /\berror\b/.test(open[2]!),
      });
    i = j;
  }
  return out;
}

function expectedOutput(source: string): string[] | null {
  const expected: string[] = [];
  for (const line of source.split("\n")) {
    const m = /\/\/> ?(.*)$/.exec(line);
    if (m) expected.push(m[1]!.replace(/\s+$/, ""));
  }
  return expected.length ? expected : null;
}

function expectedError(source: string): string | null {
  const m = /\/\/! ?(.*)$/m.exec(source);
  return m ? m[1]!.trim() : null;
}

// ── The in-memory desktop the examples talk to ──────────────────────────

function fakeDesktop() {
  const files = new Map<string, string>([
    ["/Home/Documents/hello.txt", "Hello from the VFS"],
    ["/Home/Documents/todo.txt", "water the plants\nfeed the cat"],
  ]);
  // Binary files (VFS.readBlob / writeBin). cat.png is just a PNG signature
  // and an IHDR chunk header — enough for examples that look at bytes.
  const binaries = new Map<string, Uint8Array>([
    [
      "/Home/Pictures/cat.png",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]),
    ],
  ]);
  const folders = new Set(["/Home", "/Home/Documents", "/Home/Desktop", "/Home/Pictures"]);
  let clipboard = "copied text";
  const window = {
    id: "w_1",
    app: "calc",
    label: "Calc",
    group: null,
    minimized: false,
    focused: true,
    bounds: [120, 80, 260, 320],
  };
  const ok = (v: unknown) => JSON.stringify(v ?? null);
  const appErr = (code: string, message: string) => JSON.stringify({ __appErr: { code, message } });
  const known = (id: string) => ["calc", "text"].includes(id);
  const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const methods: Record<string, (arg: string) => unknown> = {
    "time.now": () => ok(1_700_000_000_000),
    "time.sleep": () => ok(null),
    "app.list": () =>
      ok([
        {
          id: "calc",
          label: "Calc",
          kind: "app",
          category: "app",
          icon: "px-calculator",
          isRunning: true,
        },
        {
          id: "text",
          label: "Text",
          kind: "app",
          category: "app",
          icon: "px-file-text",
          isRunning: false,
        },
      ]),
    "app.exists": (j) => ok(known(JSON.parse(j) as string)),
    "app.isRunning": (j) => ok(JSON.parse(j) === "calc"),
    "app.isVisible": (j) => ok(JSON.parse(j) === "calc"),
    "app.windows": (j) => ok(JSON.parse(j) === "calc" ? [window] : []),
    "app.windowCount": (j) => ok(JSON.parse(j) === "calc" ? 1 : 0),
    "window.get": () => ok(window),
    "window.act": () => ok(null),
    "window.set": (j) => {
      const { prop, value } = JSON.parse(j) as { prop: string; value: unknown };
      if (prop === "title") window.label = String(value);
      return ok(window);
    },
    "app.tell": (j) => {
      const { app: id, verb } = JSON.parse(j) as { app: string; verb: string };
      if (!known(id)) return appErr("UNKNOWN_APP", `no app "${id}"`);
      if (id === "calc" && verb === "display") return ok("42");
      return ok(null);
    },
  };
  for (const verb of ["launch", "activate", "quit", "kill", "show", "hide"]) {
    methods[`app.${verb}`] = (j) => {
      const id = JSON.parse(j) as string;
      return known(id) ? ok(null) : appErr("UNKNOWN_APP", `no app "${id}"`);
    };
  }
  const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  const erofs = (path: string) => {
    if (!path.startsWith("/Home/"))
      throw Object.assign(new Error(`Cannot write ${path} (read-only mount)`), { code: "EROFS" });
  };
  // Typed against the same descriptors the VM's classes are generated from,
  // so this fake cannot drift from the real binding.
  const vfs = implement(VFS, {
    read: ({ path }) => {
      if (!files.has(path)) throw enoent(path);
      return files.get(path)!;
    },
    write: ({ path, body }) => {
      erofs(path);
      files.set(path, body);
      return { path, id: "f_" + files.size };
    },
    readBlob: ({ path }) => {
      const bytes =
        binaries.get(path) ?? (files.has(path) ? new TextEncoder().encode(files.get(path)) : null);
      if (!bytes) throw enoent(path);
      return bytes;
    },
    writeBin: ({ path, bytes }) => {
      erofs(path);
      files.delete(path);
      binaries.set(path, bytes);
      return { path, id: "b_" + binaries.size };
    },
    list: ({ path: dir }) =>
      [...folders, ...files.keys(), ...binaries.keys()]
        .filter((p) => parent(p) === dir && p !== dir)
        .sort()
        .map((p) => ({
          path: p,
          name: p.slice(p.lastIndexOf("/") + 1),
          type: folders.has(p) ? "folder" : binaries.has(p) ? "file" : "txt",
          id: "i_" + p.length,
        })),
    stat: ({ path }) => {
      if (folders.has(path)) return { path, type: "folder", id: "d_1" };
      if (binaries.has(path)) return { path, type: "file", id: "b_1" };
      return files.has(path) ? { path, type: "txt", id: "f_1" } : null;
    },
    exists: ({ path }) => folders.has(path) || files.has(path) || binaries.has(path),
    mkdir: ({ path }) => {
      folders.add(path);
    },
    moveToTrash: ({ path }) => {
      files.delete(path);
    },
  });
  const board = implement(Clipboard, {
    read: () => clipboard,
    write: ({ text }) => {
      clipboard = text;
    },
  });
  // The user always answers: OK, the first button, the starting text (or
  // "Ada"), the files and choices below.
  const dialog = implement(Dialog, {
    alert: () => {},
    confirm: () => true,
    prompt: ({ options }) => (typeof options === "string" ? options : options?.default) ?? "Ada",
    show: ({ options }) => options?.buttons?.[0] ?? "OK",
    openFile: ({ options }) =>
      options?.kinds?.includes("image") ? "/Home/Pictures/cat.png" : "/Home/Documents/hello.txt",
    saveFile: ({ options }) =>
      `${options?.folder ?? "/Home/Documents"}/${options?.name ?? "untitled.txt"}`,
    pickColor: () => "#4a90d9",
    pickFont: () => ({ name: "serif", size: 18, bold: true, italic: false, underline: false }),
  });
  // Timers run on the real clock, stopped when the example ends.
  const timers = createTimers({
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id) => clearTimeout(id),
  });
  return {
    methods,
    hosts: {
      bindings: [vfs, board, dialog, timers.binding, dateHost(() => 1_700_000_000_000)],
    },
    stopTimers: () => timers.cancelAll(),
  };
}

// ── The run ─────────────────────────────────────────────────────────────

const files = walk(DOCS).sort();
const examples = files.flatMap((f) => extractExamples(relative(ROOT, f), readFileSync(f, "utf8")));

describe("Wren examples in docs/wren run in Scribe's VM", () => {
  test("the section has examples to run", () => {
    // Guard against a vacuous pass: a path or fence change must not
    // silently turn this suite into zero assertions.
    expect(files.length).toBeGreaterThan(10);
    expect(examples.length).toBeGreaterThan(100);
  });

  for (const ex of examples) {
    test(`${ex.file}:${ex.line}`, async () => {
      const { stopTimers, ...desktop } = fakeDesktop();
      const vm = await createTestVM({ stdlib: true, ...desktop });
      try {
        const rc = await vm.interpret(ex.source);
        // Bus handlers and parked fibers finish on later turns.
        await tick();
        await tick();
        const errors = vm.errors();
        const report = errors.map((e) => `${e.type}:${e.line}: ${e.message}`).join("\n");
        if (ex.expectError) {
          expect(rc === 0 && errors.length === 0 ? "ran cleanly" : "failed").toBe("failed");
          const want = expectedError(ex.source);
          if (want) expect(report).toContain(want);
        } else {
          expect(report).toBe("");
          expect(rc).toBe(0);
        }
        const want = expectedOutput(ex.source);
        if (want) {
          const got = vm
            .output()
            .replace(/\n$/, "")
            .split("\n")
            .map((l) => l.replace(/\s+$/, ""));
          expect(got).toEqual(want);
        }
      } finally {
        stopTimers();
        vm.dispose();
      }
    });
  }
});
