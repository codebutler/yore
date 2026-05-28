// Optional Wren standard library — loaded into a VM at create time when
// `createVM({ stdlib: true })`. Default off so existing apps (slide,
// buzz, surf, weave) that register their own `__Host.call` methods stay
// unchanged.
//
// What ships:
//   Host.callJSON  — typed-arg variant of the foreign Host.call
//   JSON           — pure-Wren parser + stringifier (brandly/wren-json, MIT)
//   Ensure         — argument validators (wren-console, MIT)
//   Runtime        — version + capability metadata
//   VFS            — read/write/list/stat/mkdir/moveToTrash, text-only
//   Dialog         — alert/confirm/prompt, suspends the fiber
//   Clipboard      — read/write
//   Time           — now (epoch ms), sleep (suspends the fiber)
//
// Every typed call funnels through Host.callJSON(name, arg) → the JS
// method registered under the same dotted name (e.g. "vfs.read") does
// JSON.parse(arg), does its work, returns JSON.stringify(result). The
// existing raw-string Host.call path is untouched.
//
// The Wren sources are static files under stdlib/, fetched once on first
// VM creation and cached. There's no module loader on the C side, so all
// stdlib classes are interpreted into the VM's "main" module before the
// caller's source runs — concretely that means stdlib class names
// (Host, JSON, Ensure, Runtime, VFS, Dialog, Clipboard, Time) are
// reserved in any script that opts in.

import { stat, readBlob, write, list, mkdir, moveToTrash } from "../vfs/index.js";
import { alertDialog, confirmDialog, promptDialog } from "../dialog.js";

const STDLIB_FILES = [
  "host.wren",
  "json.wren",
  "ensure.wren",
  "runtime.wren",
  "vfs.wren",
  "dialog.wren",
  "clipboard.wren",
  "time.wren",
];

let cachedSource = null;

export async function loadStdlibSource() {
  if (cachedSource) return cachedSource;
  const base = new URL("./stdlib/", import.meta.url);
  const parts = await Promise.all(
    STDLIB_FILES.map((f) =>
      fetch(new URL(f, base)).then((r) => {
        if (!r.ok) throw new Error(`wren stdlib: ${f} ${r.status}`);
        return r.text();
      }),
    ),
  );
  cachedSource = parts.join("\n");
  return cachedSource;
}

// Each method receives a string (the JSON-encoded arg from Host.callJSON)
// and returns a string (the JSON-encoded result Wren will parse). For VFS
// reads we always go through readBlob().text() — binary records would
// stringify as base64 garbage. See FUTURE.md for the planned callBin path.
export function stdlibMethods() {
  return {
    "vfs.read": async (json) => {
      const path = JSON.parse(json);
      const blob = await readBlob(path);
      return JSON.stringify(await blob.text());
    },
    "vfs.write": async (json) => {
      const { path, body } = JSON.parse(json);
      const entry = await write(path, { type: "txt", creator: "script", body });
      return JSON.stringify({ path: entry.path, id: entry.id });
    },
    "vfs.list": async (json) => {
      const path = JSON.parse(json);
      const entries = await list(path);
      return JSON.stringify(
        entries.map((e) => ({ path: e.path, name: e.name, type: e.type, id: e.id })),
      );
    },
    "vfs.stat": async (json) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(s ? { path: s.path, type: s.type, id: s.id } : null);
    },
    "vfs.exists": async (json) => {
      const path = JSON.parse(json);
      const s = await stat(path).catch(() => null);
      return JSON.stringify(!!s);
    },
    "vfs.mkdir": async (json) => {
      const path = JSON.parse(json);
      await mkdir(path);
      return JSON.stringify(null);
    },
    "vfs.moveToTrash": async (json) => {
      const path = JSON.parse(json);
      await moveToTrash(path);
      return JSON.stringify(null);
    },

    "dialog.alert": async (json) => {
      const { message, title } = JSON.parse(json);
      await alertDialog(message, title ? { title } : undefined);
      return JSON.stringify(null);
    },
    "dialog.confirm": async (json) => {
      const { message, title } = JSON.parse(json);
      const ok = await confirmDialog(message, title ? { title } : undefined);
      return JSON.stringify(!!ok);
    },
    "dialog.prompt": async (json) => {
      const { message, default: def, title } = JSON.parse(json);
      const opts = {};
      if (def != null) opts.defaultValue = def;
      if (title) opts.title = title;
      const r = await promptDialog(message, Object.keys(opts).length ? opts : undefined);
      return JSON.stringify(r);
    },

    "clipboard.read": async () => {
      const t = await navigator.clipboard.readText();
      return JSON.stringify(t);
    },
    "clipboard.write": async (json) => {
      const text = JSON.parse(json);
      await navigator.clipboard.writeText(String(text));
      return JSON.stringify(null);
    },

    "time.now": async () => JSON.stringify(Date.now()),
    "time.sleep": async (json) => {
      const ms = JSON.parse(json);
      await new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
      return JSON.stringify(null);
    },
  };
}
