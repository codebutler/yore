import { vfsAppDataFolder, vfsFolder } from "../../sdk/system/files/internal/vfs-folders.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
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
// Every generated class's JSDoc `@example` runs too (Help's generated
// pages are built from those): `generatedDocs()` hands them over as the
// same markdown. A ```ts `@example` is not one of them — the generator
// leaves it out, and ts-examples.test.ts compiles it instead.
//
// Host calls are answered by the real generated bindings where they are
// headless and deterministic (Time, Date, Timers, Font, Bus), and by a
// small in-memory desktop below (the VFS, dialogs, the clipboard, other
// apps), typed against the generated descriptors so it cannot drift.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installAppRuntimeFixture } from "../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createTestVM, tick } from "../../sdk/wren/test-vm.ts";
import { Color } from "../../sdk/std/color.ts";
import {
  implement,
  stub,
  type ServiceBinding,
  type ServiceDesc,
} from "../../sdk/wren/bindings/define.ts";
import { GENERATED_BINDINGS } from "../../sdk/wren/generated/host.ts";
installAppRuntimeFixture(beforeAll, afterAll);
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { generatedDocs } from "../../sdk/wren/reference.ts";
import { Prefs } from "../../sdk/wren/generated/system/prefs/Prefs.ts";
import { Clipboard } from "../../sdk/wren/generated/system/clipboard/Clipboard.ts";
import { Dialog } from "../../sdk/wren/generated/system/dialog/Dialog.ts";
import { ProgressDialog } from "../../sdk/wren/generated/system/dialog/ProgressDialog.ts";
import { CustomDialog } from "../../sdk/wren/generated/system/dialog/CustomDialog.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Identity } from "../../sdk/wren/generated/system/identity/Identity.ts";
import { Audio } from "../../sdk/wren/generated/system/audio/Audio.ts";
import { Sound } from "../../sdk/wren/generated/system/audio/Sound.ts";
import { SoundStream } from "../../sdk/wren/generated/system/audio/SoundStream.ts";
import { Synth } from "../../sdk/wren/generated/system/audio/Synth.ts";
import { Midi } from "../../sdk/wren/generated/system/midi/Midi.ts";
import { Speech } from "../../sdk/wren/generated/system/speech/Speech.ts";
import { YoreNet } from "../../sdk/wren/generated/system/yorenet/YoreNet.ts";
import { Packages } from "../../sdk/wren/generated/system/packages/Packages.ts";
import { Voice } from "../../sdk/wren/generated/system/speech/Voice.ts";
import {
  generateKeypair,
  signBytes,
  verifyBytes,
} from "../../sdk/system/identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../sdk/std/hex.ts";
import { Http } from "../../sdk/wren/generated/net/http/Http.ts";
import { createTestRoomHub } from "../../sdk/wren/runtime/test-rooms.ts";
import { createTestMailbox } from "../../sdk/wren/runtime/test-mail.ts";
import { createTestNostr } from "../../sdk/wren/runtime/test-nostr.ts";
import { createTestChatHub } from "../../sdk/wren/runtime/test-chat.ts";
import { createTestSessionHub } from "../../sdk/wren/runtime/test-session.ts";
import { createTestShelf } from "../../sdk/wren/runtime/test-shelf.ts";
import { createFakes } from "../../sdk/wren/runtime/testing/fakes.ts";
import { setTestingHost } from "../../sdk/system/testing/internal/host.ts";
import { Archive } from "../../sdk/wren/generated/lib/archive/Archive.ts";
import { Atlas } from "../../sdk/wren/generated/apps/atlas/Atlas.ts";
import { ArchiveReader } from "../../sdk/wren/generated/lib/archive/ArchiveReader.ts";
import { HttpResponse } from "../../sdk/wren/generated/net/http/HttpResponse.ts";
import { Notify } from "../../sdk/wren/generated/system/notify/Notify.ts";
import { Notification } from "../../sdk/wren/generated/system/notify/Notification.ts";
import { ProgressNotification } from "../../sdk/wren/generated/system/notify/ProgressNotification.ts";
import { Apps } from "../../sdk/wren/generated/system/scripting/apps/Apps.ts";
import { AppWindow } from "../../sdk/wren/generated/system/scripting/apps/AppWindow.ts";
import { Files } from "../../sdk/wren/generated/system/files/Files.ts";
import { createTestContacts } from "../../sdk/wren/runtime/test-contacts.ts";
import { createTestCalendar } from "../../sdk/wren/runtime/test-calendar.ts";
import { EMPTY_CONTACT_CARD } from "../../sdk/system/identity/internal/contact-card.ts";
import { FileWriter } from "../../sdk/wren/generated/system/files/FileWriter.ts";
import { FileWatch } from "../../sdk/wren/generated/system/files/FileWatch.ts";
import { FileSession } from "../../sdk/wren/generated/system/files/FileSession.ts";

const ROOT = join(import.meta.dir, "../..");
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
    const open = /^```(\S*)\s*(.*)$/.exec(lines[i]);
    if (!open) continue;
    const lang = open[1];
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !/^```\s*$/.test(lines[j])) body.push(lines[j++]);
    if (lang === "wren")
      out.push({
        file,
        line: i + 1,
        source: body.join("\n"),
        expectError: /\berror\b/.test(open[2]),
      });
    i = j;
  }
  return out;
}

function expectedOutput(source: string): string[] | null {
  const expected: string[] = [];
  for (const line of source.split("\n")) {
    const m = /\/\/> ?(.*)$/.exec(line);
    if (m) expected.push(m[1].replace(/\s+$/, ""));
  }
  return expected.length ? expected : null;
}

function expectedError(source: string): string | null {
  const m = /\/\/! ?(.*)$/m.exec(source);
  return m ? m[1].trim() : null;
}

// ── The in-memory desktop the examples talk to ──────────────────────────

interface FakeEntry {
  id: string;
  path: string;
  name: string;
  parent: string;
  type: string;
  body?: string;
  bytes?: Uint8Array;
  target?: string;
  icon?: { base: string; inside?: string };
}

/** A service's generated host implementation, to override a few members of. */
function realImpl<D extends ServiceDesc>(desc: D): ServiceBinding<D>["impl"] {
  const found = GENERATED_BINDINGS.find((b) => b.desc === desc);
  if (!found) throw new Error(`no generated binding for ${desc.name}`);
  return found.impl as ServiceBinding<D>["impl"];
}

let releaseStorage: (() => void) | null = null;
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});

let releaseDesktopUi: (() => void) | null = null;
let desktopUiHost: ReturnType<typeof recordingEnvironment> | null = null;

afterAll(() => {
  setTestingHost(null);
  releaseStorage?.();
  releaseDesktopUi?.();
  desktopUiHost?.environment.dispose();
});

function fakeDesktop() {
  // `Fake.*` examples run inside a "test" of their own: fresh fakes each
  // example, and no project to start (the TestRun examples sit under
  // `if (false)`).
  const exampleContext = {
    fakes: createFakes({ strictDialogs: false, strictHttp: false }),
    start: () => Promise.reject(new Error("no project in the examples")),
    open: () => Promise.reject(new Error("no project in the examples")),
    terminal: () => Promise.reject(new Error("no project in the examples")),
    snapshot: () => Promise.reject(new Error("no project in the examples")),
  };
  setTestingHost(() => exampleContext);
  // A floating surface an example opens (a listbox) mounts into a recording
  // UI environment: the one desktop environment, installed once. A window an
  // example builds and shows goes to its recorded window host, and no further.
  if (!desktopUiHost) {
    desktopUiHost = recordingEnvironment();
    releaseDesktopUi = installDesktopEnvironment(desktopUiHost.environment);
  }
  const enc = new TextEncoder();
  // cat.png/dot.png are just a PNG signature and the start of a 16 × 16
  // IHDR chunk — enough for examples that look at bytes or a Bitmap's size.
  const png = () =>
    new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 16, 0, 0, 0, 16,
    ]);
  const entries = new Map<string, FakeEntry>();
  // A burst of writes keeps no version in the fake; checkpoints keep one.
  type FakeVersion = { vid: number; ts: number; size: number; type: string; label: string | null };
  const versions = new Map<string, FakeVersion[]>();
  type FakeSession = {
    sid: string;
    path: string;
    app: string;
    writes: number;
    endedAt: number | null;
  };
  const sessions: FakeSession[] = [];
  let nextVid = 1;
  let nextId = 1;
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const put = (path: string, fields: Omit<FakeEntry, "id" | "path" | "name" | "parent">) => {
    const old = entries.get(path);
    const e: FakeEntry = {
      id: old?.id ?? `i_${String(nextId++)}`,
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      parent: parentOf(path),
      ...fields,
    };
    entries.set(path, e);
    return e;
  };
  for (const f of [
    "/Home",
    "/Home/Documents",
    "/Home/Desktop",
    "/Home/Downloads",
    "/Home/Music",
    "/Home/Pictures",
    "/Home/Trash",
  ])
    put(f, { type: "folder" });
  put("/Home/Documents/hello.txt", { type: "note", body: "Hello from the VFS" });
  put("/Home/Documents/todo.txt", { type: "note", body: "water the plants\nfeed the cat" });
  put("/Home/Pictures/cat.png", { type: "Image", bytes: png() });
  put("/Home/Pictures/dot.png", { type: "Image", bytes: png() });
  // A WAV's and a MIDI file's signatures: the Audio stub plays anything.
  put("/Home/Music/chime.wav", { type: "file", bytes: new Uint8Array([82, 73, 70, 70]) });
  put("/Home/Music/theme.mid", { type: "file", bytes: new Uint8Array([77, 84, 104, 100]) });
  // A zip's signature: the Archive stub below lists the same two notes
  // whatever bytes it is given (the real backends need a Worker).
  put("/Home/Downloads/notes.zip", { type: "file", bytes: new Uint8Array([80, 75, 3, 4]) });

  const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  const writable = (path: string) => path.startsWith("/Home/");
  const erofs = (path: string) => {
    if (!writable(path))
      throw Object.assign(new Error(`Cannot write ${path} (read-only mount)`), { code: "EROFS" });
  };
  const get = (path: string) => {
    const e = entries.get(path);
    if (!e) throw enoent(path);
    return e;
  };
  const byId = (id: string) => {
    for (const e of entries.values()) if (e.id === id) return e;
    throw enoent(id);
  };
  const bytesOf = (e: FakeEntry) => e.bytes ?? enc.encode(e.body ?? "");
  const view = (e: FakeEntry) => ({
    id: e.id,
    path: e.path,
    name: e.name,
    parent: e.parent,
    type: e.type,
    size: bytesOf(e).length,
    ...(e.body !== undefined ? { body: e.body } : {}),
    ...(e.target !== undefined ? { target: e.target } : {}),
    ...(e.icon !== undefined ? { icon: e.icon } : {}),
  });
  const text = (path: string, body: string, session?: string) => {
    erofs(path);
    const s = sessions.find((x) => x.sid === session && x.path === path && x.endedAt === null);
    if (s) s.writes++;
    return view(put(path, { type: "note", body }));
  };
  const keep = (path: string, label?: string | null) => {
    const e = get(path);
    const v = {
      vid: nextVid++,
      ts: 0,
      size: bytesOf(e).length,
      type: e.type,
      label: label ?? null,
    };
    versions.set(path, [v, ...(versions.get(path) ?? [])]);
    return v;
  };
  const move = (from: string, to: string) => {
    const e = get(from);
    entries.delete(from);
    const moved = { ...e, path: to, name: to.slice(to.lastIndexOf("/") + 1), parent: parentOf(to) };
    entries.set(to, moved);
    return moved;
  };

  const vfs = stub(Files, {
    folder: ({ name }) => vfsFolder(name),
    appDataFolder: ({ id }) => vfsAppDataFolder(id),
    isEjectable: () => false,
    listMounts: () => [
      { path: "/", backend: "system", writable: "partial" },
      { path: "/Home", backend: "user", writable: "yes" },
    ],
    list: ({ path }) =>
      [...entries.values()]
        .filter((e) => e.parent === path && e.path !== path)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(view),
    stat: ({ path }) => {
      const e = entries.get(path);
      return e ? view(e) : null;
    },
    exists: ({ path }) => entries.has(path),
    isWritablePath: ({ path }) => writable(path),
    isSharedPath: () => false,
    isUserReadOnly: ({ path }) => !writable(path),
    read: ({ path }) => view(get(path)),
    write: ({ path, record }) => {
      erofs(path);
      return view(put(path, { type: record.type ?? "file", body: record.body ?? "" }));
    },
    patch: ({ path, partial }) => {
      const e = get(path);
      return view(put(path, { type: e.type, body: partial.body ?? e.body ?? "" }));
    },
    openWrite: ({ path }) => {
      erofs(path);
      let body = "";
      let size = 0;
      return implement(FileWriter, {
        props: { path: { get: () => path }, size: { get: () => size } },
        methods: {
          write: ({ data }) => {
            const chunk = typeof data === "string" ? data : new TextDecoder().decode(data);
            body += chunk;
            size += enc.encode(chunk).length;
          },
          truncate: () => {},
          flush: () => {},
          close: () => void put(path, { type: "note", body }),
          abort: () => {},
        },
      });
    },
    storageQuotaShortfall: () => null,
    // A watch that reports nothing: the fake's writes notify no one.
    watch: () => {
      let active = true;
      return implement(FileWatch, {
        props: { active: { get: () => active } },
        methods: { cancel: () => void (active = false) },
      });
    },
    mkdir: ({ path, opts }) => {
      erofs(path);
      return view(put(path, { type: "folder", ...(opts?.icon ? { icon: opts.icon } : {}) }));
    },
    appFolderIcon: ({ inside }) => ({ base: "px-folder", inside }),
    copy: ({ srcPath, dstPath }) => {
      erofs(dstPath);
      const e = get(srcPath);
      return view(put(dstPath, { type: e.type, body: e.body, bytes: e.bytes }));
    },
    move: ({ srcPath, dstPath }) => view(move(srcPath, dstPath)),
    rename: ({ srcPath, dstPath }) => view(move(srcPath, dstPath)),
    readBlob: ({ path }) => bytesOf(get(path)),
    size: ({ path }) => bytesOf(get(path)).length,
    readText: ({ path }) => {
      const e = get(path);
      return e.body ?? new TextDecoder().decode(bytesOf(e));
    },
    readTexts: ({ paths }) =>
      paths.map((path) => {
        const e = entries.get(path);
        return e ? (e.body ?? new TextDecoder().decode(bytesOf(e))) : null;
      }),
    writeText: ({ path, text: body, opts }) => text(path, body, opts?.session),
    writeBlob: ({ path, bytes }) => {
      erofs(path);
      return view(put(path, { type: "file", bytes }));
    },
    remove: ({ path }) => void entries.delete(get(path).path),
    statById: ({ id }) => view(byId(id)),
    readById: ({ id }) => view(byId(id)),
    pathFor: ({ id }) => byId(id).path,
    renameById: ({ id, options }) => {
      const e = byId(id);
      return view(move(e.path, `${e.parent}/${options.name ?? e.name}`));
    },
    listVersions: ({ path }) => versions.get(path) ?? [],
    checkpoint: ({ path, opts }) => keep(path, opts?.label),
    labelVersion: ({ path, vid, label }) => {
      const v = (versions.get(path) ?? []).find((x) => x.vid === vid);
      if (!v) throw enoent(`version ${String(vid)}`);
      v.label = label || null;
      return v;
    },
    beginSession: ({ path, opts }) => {
      const e = get(path);
      const s: FakeSession = {
        sid: `s${String(sessions.length + 1)}`,
        path,
        app: opts?.app ?? "script",
        writes: 0,
        endedAt: null,
      };
      sessions.push(s);
      return implement(FileSession, {
        props: {
          id: { get: () => s.sid },
          fileId: { get: () => e.id },
          open: { get: () => s.endedAt === null },
        },
        methods: {
          checkpoint: ({ opts: o }) => keep(path, o?.label),
          addParticipants: () => {},
          end: () => void (s.endedAt = 1),
        },
      });
    },
    listSessions: ({ path }) =>
      sessions
        .filter((s) => s.path === path)
        .reverse()
        .map((s) => ({
          sid: s.sid,
          recordId: get(path).id,
          app: s.app,
          implicit: false,
          startedAt: 0,
          endedAt: s.endedAt,
          lastWriteAt: null,
          writes: s.writes,
          openVid: null,
          closeVid: null,
          participants: [],
        })),
    mkAlias: ({ path, target }) => {
      erofs(path);
      return view(put(path, { type: "alias", target }));
    },
    resolveAlias: ({ path }) => {
      const e = get(path);
      return view(e.type === "alias" && e.target ? get(e.target) : e);
    },
    uniqueName: ({ parent, base }) => {
      if (!entries.has(`${parent}/${base}`)) return base;
      const dot = base.lastIndexOf(".");
      const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
      for (let n = 2; ; n++)
        if (!entries.has(`${parent}/${stem} (${String(n)})${ext}`))
          return `${stem} (${String(n)})${ext}`;
    },
    moveToTrash: ({ path }) => move(path, `/Home/Trash/${get(path).name}`).path,
  });

  let clipboard = "copied text";
  let lastCopied = "";
  let clipboardImage: Uint8Array | null = null;
  const board = stub(Clipboard, {
    read: () => clipboard,
    write: ({ text: t }) => {
      clipboard = t;
      lastCopied = t;
    },
    lastCopied: () => lastCopied,
    writeImage: ({ png }) => void (clipboardImage = png),
    readImage: () => clipboardImage,
  });

  // The user always answers: OK, the first button, the starting text (or
  // "Ada"), the files and choices below.
  const dialog = stub(Dialog, {
    alert: () => {},
    confirm: () => true,
    show: ({ opts }) => opts?.buttons?.[0] ?? "OK",
    prompt: ({ opts }) => opts?.defaultValue ?? "Ada",
    promptDate: ({ opts }) => opts?.defaultValue ?? "2003-06-30",
    pickColor: ({ color }) => color ?? Color.hex("#4a90d9"),
    progress: () =>
      implement(ProgressDialog, {
        methods: { setMessage: () => {}, setProgress: () => {}, close: () => {} },
      }),
    pickFont: ({ font }) =>
      font ?? { name: "serif", size: 18, bold: true, italic: false, underline: false },
    openFile: ({ opts }) =>
      opts?.kinds?.includes("image") ? "/Home/Pictures/cat.png" : "/Home/Documents/hello.txt",
    saveFile: ({ opts }) => `${opts?.folder ?? "/Home/Documents"}/${opts?.name ?? "untitled.txt"}`,
    openFolder: ({ opts }) => opts?.folder ?? "/Home/Documents",
    custom: () =>
      implement(CustomDialog, {
        methods: {
          result: () => true,
          setPrimaryEnabled: () => {},
          accept: () => {},
          dismiss: () => {},
        },
      }),
  });

  const stored = new Map<string, Map<string, unknown>>();
  const bucket = (app: string) =>
    stored.get(app) ??
    requiredFixtureValue(
      stored.set(app, new Map()).get(app),
      "apps/help/wren-examples.test.ts requires stored.set(app, new Map()).get(app)",
    );
  const prefs = stub(Prefs, {
    get: ({ app, key }) => (bucket(app).get(key) ?? null) as never,
    set: ({ app, key, value }) => void bucket(app).set(key, value),
    remove: ({ app, key }) => void bucket(app).delete(key),
    keys: ({ app }) => [...bucket(app).keys()].sort(),
  });

  // A throwaway key: sign and verify run the real Schnorr code, headless
  // and with no permission prompt.
  const keys = generateKeypair();
  const card = {
    pubkey: keys.nostrPubkey,
    screenName: "Ada",
    profile: "",
    card: EMPTY_CONTACT_CARD,
  };
  const identity = stub(Identity, {
    me: () => card,
    current: () => card,
    setCard: ({ card: next }) => {
      card.card = { ...EMPTY_CONTACT_CARD, ...next };
    },
    sign: async ({ message }) =>
      bytesToHex(await signBytes(keys.nostrPrivKey, new Uint8Array(message))),
    verify: async ({ pubkey, message, signature }) => {
      try {
        return await verifyBytes(pubkey, new Uint8Array(message), hexToBytes(signature));
      } catch {
        return false;
      }
    },
  });

  const note = () => implement(Notification, { methods: { dismiss: () => {} } });
  const notify = stub(Notify, {
    show: () => note(),
    progress: () =>
      implement(ProgressNotification, {
        methods: { update: () => {}, done: () => {}, dismiss: () => {} },
      }),
  });

  const known = (id: string) => ["calc", "text"].includes(id);
  const unknownApp = (id: string) =>
    Object.assign(new Error(`no app "${id}"`), { code: "UNKNOWN_APP" });
  const state = { label: "Calculator", bounds: [120, 80, 260, 320] };
  const calcWindow = implement(AppWindow, {
    props: {
      app: { get: () => "calc" },
      id: { get: () => "w_1" },
      label: { get: () => state.label },
      group: { get: () => null },
      minimized: { get: () => false },
      focused: { get: () => true },
      bounds: { get: () => state.bounds },
    },
    methods: {
      refresh: () => {},
      setTitle: ({ title }) => void (state.label = title),
      setBounds: ({ bounds }) => void (state.bounds = bounds),
      close: () => {},
      focus: () => {},
      minimize: () => {},
      restore: () => {},
    },
  });
  const lifecycle = ({ id }: { id: string }) => {
    if (!known(id)) throw unknownApp(id);
  };
  const app = stub(Apps, {
    list: () => [
      {
        id: "calc",
        label: "Calculator",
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
    ],
    exists: ({ id }) => known(id),
    isRunning: ({ id }) => id === "calc",
    isVisible: ({ id }) => id === "calc",
    launch: lifecycle,
    activate: lifecycle,
    quit: lifecycle,
    kill: lifecycle,
    show: lifecycle,
    hide: lifecycle,
    windows: ({ id }) => (id === "calc" ? [calcWindow] : []),
    windowCount: ({ id }) => (id === "calc" ? 1 : 0),
    tell: ({ id, verb }) => {
      if (!known(id)) throw unknownApp(id);
      return id === "calc" && verb === "display" ? "42" : null;
    },
  });

  // Sound with no speakers: the clock stands still, tones and notes go
  // nowhere, a sound "plays" until stopped, a voice says nothing at once.
  type Fire = (args: Record<string, unknown>) => void;
  const sound = () => {
    let playing = true;
    const fires: Fire[] = [];
    return implement(Sound, {
      props: { duration: { get: () => 1.5 }, playing: { get: () => playing } },
      methods: {
        stop: () => {
          playing = false;
          for (const fire of fires.splice(0)) fire({ e: {} });
        },
      },
      events: { Ended: (fire) => void fires.push(fire) },
    });
  };
  const synth = () => {
    let song = 0;
    return implement(Synth, {
      props: {
        playing: { get: () => song > 0 },
        position: { get: () => 0 },
        duration: { get: () => song },
      },
      methods: {
        noteOn: () => {},
        noteOff: () => {},
        program: () => {},
        allNotesOff: () => {},
        playSong: () => void (song = 60),
        pauseSong: () => {},
        resumeSong: () => {},
        stopSong: () => void (song = 0),
        close: () => {},
      },
      events: { SongEnded: () => {} },
    });
  };
  const audio = stub(Audio, {
    // The desktop's own volume, mute, beep and SoundFont answer as they do.
    ...realImpl(Audio),
    now: () => 0,
    tone: () => {},
    spectrum: () => Array.from({ length: 64 }, () => 0),
    waveform: () => Array.from({ length: 2048 }, () => 128),
    play: () => sound(),
    stream: ({ sampleRate, channels }) =>
      implement(SoundStream, {
        props: { sampleRate: { get: () => sampleRate }, channels: { get: () => channels } },
        methods: { write: () => {}, close: () => {} },
      }),
    synth: () => synth(),
  });
  // The vendored @tonejs/midi global isn't loaded headless, so a fake but
  // shaped result stands in for a real parse (docs/wren.md § "One public
  // API": every real path is generated, only the vendor call is faked).
  const midi = stub(Midi, {
    parse: () => ({
      duration: 1.5,
      tracks: [
        {
          name: "Theme",
          instrument: 0,
          instrumentName: "Acoustic Grand Piano",
          percussion: false,
          notes: [{ time: 0, duration: 0.5, note: 60, name: "C4", velocity: 0.8 }],
        },
      ],
    }),
  });
  const voice = () => {
    let id = "espeak";
    let rate = 1;
    const starts: Fire[] = [];
    return implement(Voice, {
      props: {
        voice: { get: () => id, set: (v) => void (id = v) },
        rate: { get: () => rate, set: (v) => void (rate = Math.min(2, Math.max(0.5, v))) },
        speaking: { get: () => false },
      },
      methods: {
        speak: ({ text }) => {
          for (const fire of starts) fire({ e: { duration: text.length / 12 } });
          return text.trim() !== "";
        },
        unlock: () => {},
        stop: () => {},
        progress: () => 1,
        waveform: () => [],
        dispose: () => {},
      },
      events: {
        Prepare: () => {},
        Start: (fire) => void starts.push(fire),
        End: () => {},
      },
    });
  };
  const speech = stub(Speech, {
    // The voice list, preferences and chunking are pure: the real ones.
    ...realImpl(Speech),
    say: ({ text }) => text.trim() !== "",
    createVoice: () => voice(),
  });

  // A web of small fixtures, never the network or the checkout: a relative
  // URL is the page's origin, and anything not here is a 404. The icon
  // catalogue is a stand-in the size of an example (the real one is 60 KB,
  // and a reply that large takes seconds to cross into the VM as text).
  const web = new Map<string, string>([
    [
      "img/icons/manifest.json",
      JSON.stringify({
        pixelarticons: Array.from({ length: 120 }, (_, i) => `glyph-${String(i)}.svg`),
        yore: ["menu-caret.svg"],
      }),
    ],
  ]);
  const reply = (url: string) => {
    const found = web.get(url.replace(/^\.?\//, ""));
    const body = found === undefined ? null : new TextEncoder().encode(found);
    const type = url.endsWith(".json") ? "application/json" : "text/plain";
    const headers: Record<string, string> = body ? { "content-type": type } : {};
    const bytes = body ?? new TextEncoder().encode("Not found");
    return implement(HttpResponse, {
      props: {
        status: { get: () => (body ? 200 : 404) },
        statusText: { get: () => (body ? "OK" : "Not Found") },
        ok: { get: () => !!body },
        url: { get: () => url },
        redirected: { get: () => false },
      },
      methods: {
        header: ({ name }) => headers[name.toLowerCase()] ?? null,
        headerNames: () => Object.keys(headers).sort(),
        text: () => new TextDecoder().decode(bytes),
        json: (): unknown => JSON.parse(new TextDecoder().decode(bytes)),
        bytes: () => bytes,
      },
    });
  };
  const http = stub(Http, {
    fetch: ({ url }) => reply(url),
    upload: ({ url }) => reply(url),
  });

  // A YoreNet that comes online at once and has nobody else on it.
  let netState: "offline" | "connecting" | "online" = "offline";
  const netWatchers: ((args: { e: { value: string; previous: string | null } }) => void)[] = [];
  const setNet = (next: typeof netState) => {
    const previous = netState;
    netState = next;
    for (const fire of netWatchers) fire({ e: { value: next, previous } });
  };
  const stats = { peerCount: 0, roomCount: 0, txBytes: 0, rxBytes: 0, txMsgs: 0, rxMsgs: 0 };
  // A catalog of two: one installed, one not (the real one reads IndexedDB).
  const packages = stub(Packages, {
    packages: () => [
      {
        id: "omnia",
        title: "Omnia Reference",
        icon: "px-book",
        kind: "disc",
        bytes: 180_000_000,
        version: "4",
        state: "current",
        installedVersion: "4",
        owner: "omnia",
        ownerTitle: "Omnia",
        running: false,
      },
      {
        id: "linux",
        title: "Linux",
        icon: "px-cd",
        kind: "disc",
        bytes: 420_000_000,
        version: "abc",
        state: "missing",
        installedVersion: null,
        owner: "linux",
        ownerTitle: "Linux",
        running: false,
      },
    ],
  });
  const yorenet = stub(YoreNet, {
    ...realImpl(YoreNet),
    props: { networkState: { get: () => netState }, peerStats: { get: () => stats } },
    onNetworkStateChange: ({ fn }) => void netWatchers.push(fn),
    onPeerStatsChange: () => {},
    getState: () => netState,
    getLastError: () => null,
    ensureOnline: () => {
      if (netState === "online") return;
      setNet("connecting");
      setNet("online");
    },
    disconnect: () => {
      setNet("offline");
    },
    getRelayCount: () => 0,
    getConnections: () => [],
    getMessageLog: () => [],
    clearMessageLog: () => {},
  });

  // A mailbox in memory, with the welcome letter in it.
  const mailbox = createTestMailbox(card);
  mailbox.receive({ fromName: "Yore", subject: "Welcome to Yore Mail", body: "Hello." });

  const zipped = new Map([
    ["notes/a.txt", "first note"],
    ["notes/b.txt", "second note"],
  ]);
  const zip = implement(ArchiveReader, {
    methods: {
      entries: () =>
        [...zipped].map(([path, body]) => ({
          name: path.slice(path.lastIndexOf("/") + 1),
          size: body.length,
          mtime: 0,
          dir: path.slice(0, path.lastIndexOf("/")),
          path,
          glyph: "file-text",
          typeName: "TXT File",
        })),
      read: ({ path }) => {
        const body = zipped.get(path);
        if (body === undefined) throw new Error(`No file "${path}" in the archive.`);
        return enc.encode(body);
      },
      resourceFork: () => null,
      icon: () => null,
      url: ({ path }) => `blob:${path}`,
      isEncrypted: () => false,
      unlock: () => {},
      extract: async ({ folder, options, onProgress }) => {
        const paths = options?.paths ?? [...zipped.keys()];
        // As the real one, between two waits: the script hears it while it waits.
        await Promise.resolve();
        for (const [i, path] of paths.entries())
          onProgress?.({ progress: { done: i + 1, total: paths.length, path } });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return { folder, extracted: paths.length, failed: 0, cancelled: false };
      },
      extractBeside: ({ archivePath }) => ({
        folder: archivePath.slice(0, archivePath.lastIndexOf("/")),
        extracted: zipped.size,
        failed: 0,
        cancelled: false,
      }),
      cancel: () => {},
      close: () => {},
    },
  });
  const archive = stub(Archive, { open: () => zip, openFile: () => zip });

  // Atlas with one trip window: Denver to Cheyenne on the built-in map, and
  // one pushpin.
  const step = (text: string, heading: string, miles: number, totalMiles: number) => ({
    text,
    heading,
    miles,
    totalMiles,
    clock: "8:00 AM",
  });
  const denverToCheyenne = (stops: string[]) => ({
    stops,
    edition: "base",
    miles: 101,
    minutes: 95,
    approximate: false,
    steps: [
      step("Depart Denver", "N", 101, 0),
      step("Enter Wyoming", "", 0, 92.3),
      step("Arrive at Cheyenne", "", 0, 101),
    ],
  });
  let atlasPins = [{ id: "pin-1", label: "Union Station", lon: -104.99, lat: 39.75 }];
  const atlas = stub(Atlas, {
    props: { shownRoute: { get: () => denverToCheyenne(["Denver", "Cheyenne"]) } },
    onShownRouteChange: () => {},
    find: ({ query }) => {
      if (query === "Denver")
        return [
          {
            name: "Denver",
            detail: "CO · 715k",
            lon: -104.99,
            lat: 39.74,
            kind: "city",
            years: [],
          },
        ];
      if (query === "rest areas")
        return [
          {
            name: "Hilltop Rest Area",
            detail: "Rest area · CT",
            lon: -72.6,
            lat: 41.7,
            kind: "place",
            years: [],
          },
        ];
      if (query === "restaurants")
        return [
          {
            name: "Elm Diner",
            detail: "Restaurants · Middletown, CT",
            lon: -72.65,
            lat: 41.55,
            kind: "business",
            years: [1995, 1998],
          },
        ];
      return [];
    },
    route: ({ stops }) => denverToCheyenne([...stops]),
    pins: () => atlasPins,
    addPin: ({ lon, lat, label }) => {
      const pin = { id: `pin-${String(atlasPins.length + 1)}`, label, lon, lat };
      atlasPins = [...atlasPins, pin];
      return pin;
    },
    removePin: ({ id }) => {
      atlasPins = atlasPins.filter((p) => p.id !== id);
    },
    edition: () => "base",
  });

  return {
    hosts: {
      bindings: [
        vfs,
        board,
        dialog,
        prefs,
        identity,
        notify,
        app,
        http,
        archive,
        atlas,
        audio,
        midi,
        speech,
        yorenet,
        packages,
        // An empty address book (the real one is a file in the Library).
        createTestContacts().binding,
        // A calendar in memory (the real one is files in the Library).
        createTestCalendar(() => Date.UTC(2003, 5, 9, 16), {
          pubkey: card.pubkey,
          name: card.screenName,
        }).binding,
        // One synced folder (the real list reads IndexedDB).
        createTestShelf().bindings[1],
        // A YoreNet with this desktop alone on it.
        createTestRoomHub().peer("me"),
        // A virtual network whose connections loop back to this desktop: the
        // fakes' own, so FakeNet.sockets serves what the examples connect to.
        exampleContext.fakes.sockets.binding,
        // YoreNews over a room of its own: the fakes' own, so FakeNet.news
        // brings desktops into the room the examples' reader is in.
        exampleContext.fakes.hubs.news.binding,
        mailbox.binding,
        createTestNostr(card.pubkey),
        createTestChatHub().user({ pubkey: card.pubkey, screenName: card.screenName }),
        createTestSessionHub().user({ pubkey: card.pubkey, screenName: card.screenName }),
      ],
    },
  };
}

// ── The run ─────────────────────────────────────────────────────────────

const files = walk(DOCS).sort();
const examples = [
  ...files.flatMap((f) => extractExamples(relative(ROOT, f), readFileSync(f, "utf8"))),
  ...generatedDocs().flatMap((d) => extractExamples(`@example ${d.name}`, d.markdown)),
];

describe("Wren examples in docs/wren run in Scribe's VM", () => {
  test("the section has examples to run", () => {
    // Guard against a vacuous pass: a path or fence change must not
    // silently turn this suite into zero assertions.
    expect(files.length).toBeGreaterThan(10);
    expect(examples.length).toBeGreaterThan(100);
    expect(examples.filter((e) => e.file.startsWith("@example")).length).toBeGreaterThan(60);
  });

  for (const ex of examples) {
    test(`${ex.file}:${String(ex.line)}`, async () => {
      const vm = await createTestVM({ stdlib: true, ...fakeDesktop() });
      try {
        const rc = await vm.interpret(ex.source);
        // Bus handlers and parked fibers finish on later turns.
        await tick();
        await tick();
        const errors = vm.errors();
        const report = errors
          .map((e) => `${String(e.type)}:${String(e.line)}: ${e.message}`)
          .join("\n");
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
        // Disposing ends the VM's lifetime, which cancels its timers.
        await vm.dispose();
      }
    });
  }
});
