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
    "vfs.read": (j) => {
      const path = JSON.parse(j) as string;
      if (!files.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return ok(files.get(path));
    },
    "vfs.write": (j) => {
      const { path, body } = JSON.parse(j) as { path: string; body: string };
      if (!path.startsWith("/Home/"))
        throw Object.assign(new Error(`Cannot write ${path} (read-only mount)`), {
          code: "EROFS",
        });
      files.set(path, body);
      return ok({ path, id: "f_" + files.size });
    },
    "vfs.list": (j) => {
      const dir = JSON.parse(j) as string;
      const entries = [...folders, ...files.keys(), ...binaries.keys()]
        .filter((p) => parent(p) === dir && p !== dir)
        .sort()
        .map((p) => ({
          path: p,
          name: p.slice(p.lastIndexOf("/") + 1),
          type: folders.has(p) ? "folder" : binaries.has(p) ? "file" : "txt",
          id: "i_" + p.length,
        }));
      return ok(entries);
    },
    "vfs.stat": (j) => {
      const path = JSON.parse(j) as string;
      if (folders.has(path)) return ok({ path, type: "folder", id: "d_1" });
      if (binaries.has(path)) return ok({ path, type: "file", id: "b_1" });
      return ok(files.has(path) ? { path, type: "txt", id: "f_1" } : null);
    },
    "vfs.exists": (j) => {
      const path = JSON.parse(j) as string;
      return ok(folders.has(path) || files.has(path) || binaries.has(path));
    },
    "vfs.mkdir": (j) => {
      folders.add(JSON.parse(j) as string);
      return ok(null);
    },
    "vfs.moveToTrash": (j) => {
      files.delete(JSON.parse(j) as string);
      return ok(null);
    },
    "dialog.alert": () => ok(null),
    "dialog.confirm": () => ok(true),
    "dialog.prompt": (j) => ok((JSON.parse(j) as { default?: string }).default ?? "Ada"),
    "clipboard.read": () => ok(clipboard),
    "clipboard.write": (j) => {
      clipboard = JSON.parse(j) as string;
      return ok(null);
    },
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
  const text = new TextDecoder();
  const binMethods: Record<string, (arg: Uint8Array) => unknown> = {
    "vfs.readBlob": (arg) => {
      const path = text.decode(arg);
      const bytes =
        binaries.get(path) ?? (files.has(path) ? new TextEncoder().encode(files.get(path)) : null);
      if (!bytes) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return bytes;
    },
    "vfs.writeBin": (arg) => {
      const nl = arg.indexOf(0x0a);
      const path = JSON.parse(text.decode(arg.subarray(0, nl))) as string;
      if (!path.startsWith("/Home/"))
        throw Object.assign(new Error(`Cannot write ${path} (read-only mount)`), {
          code: "EROFS",
        });
      files.delete(path);
      binaries.set(path, arg.slice(nl + 1));
      return JSON.stringify({ path, id: "b_" + binaries.size });
    },
  };
  return { methods, binMethods };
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
      const vm = await createTestVM({ stdlib: true, ...fakeDesktop() });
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
        vm.dispose();
      }
    });
  }
});
