import { promiseFrom } from "../../../std/promise.ts";
// A demo neighbor source: a few in-memory "classic Macs" that behave like
// file servers needing a session, so Filer's connect / sign-in / volume /
// eject flow can be driven and screenshotted before a real AppleTalk source
// exists. Not a product: the shell registers it only behind a dev flag
// (`?neighborsDemo=1` or localStorage["yore.neighbors.demoSource"]="1"), and
// nothing else imports it.
//
// The hosts:
//   Front Desk SE30   guest only; a read-write and a read-only volume
//   Quadra 650         registered users only (demo / yore), passwords sent
//                      in the clear; one volume has its own password (ledger)
//   Studio IIci        guest or registered; a guest sees Public
//   Lab 7100           guest or registered; a guest sees nothing
//   Basement LC        never answers
//   Classroom Classic  guest; drops the session 20 s after connecting
//
// Pure (timers only), so it loads under bun test.

import { YoreError } from "../../../std/errors.ts";
import type {
  NeighborCredentials,
  NeighborHost,
  NeighborRecord,
  NeighborSignIn,
  NeighborSource,
  NeighborSourceConnect,
  NeighborSourceMount,
  NeighborVolume,
} from "./sources.ts";

interface DemoVolume {
  readonly id: string;
  readonly name: string;
  readonly readOnly?: boolean;
  readonly password?: string;
  /** Who sees it: guests, registered users, or both. */
  readonly for: "guest" | "user" | "both";
  /** Host-relative paths ("/Projects/Notes.txt") to text, "" for a folder. */
  readonly files: Map<string, string>;
  /** Large generated files, path → size: read only in ranges. */
  readonly streams?: Record<string, number>;
}

/** The byte at `offset` of a generated stream (deterministic, so a ranged
 *  read can be checked against it). */
export function demoStreamByte(offset: number): number {
  return (offset * 31 + 7) & 255;
}

function streamBytes(offset: number, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = demoStreamByte(offset + i);
  return out;
}

interface DemoHost {
  readonly id: string;
  readonly name: string;
  readonly signIn: readonly NeighborSignIn[];
  readonly notice?: string;
  readonly users?: Record<string, string>;
  readonly unreachable?: string;
  readonly dropAfterMs?: number;
  readonly volumes: DemoVolume[];
  state: "available" | "needs-sign-in" | "connected" | "error";
  message?: string;
  as: NeighborSignIn | null;
  mounted: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface DemoSourceOptions {
  /** Simulated network latency per request, in ms (default 300). */
  latencyMs?: number;
  /** Overrides each host's drop-after (tests). */
  dropAfterMs?: number;
}

function files(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

function makeHosts(opts: DemoSourceOptions): DemoHost[] {
  const host = (h: Omit<DemoHost, "state" | "as" | "mounted" | "timer" | "message">): DemoHost => ({
    ...h,
    state: "available",
    as: null,
    mounted: new Set(),
    timer: null,
  });
  return [
    host({
      id: "se30",
      name: "Front Desk SE30",
      signIn: ["guest"],
      volumes: [
        {
          id: "fd",
          name: "Front Desk",
          for: "both",
          files: files({
            "/Front Desk/Visitors.txt": "Sign in at the front desk.\n",
            "/Front Desk/Badges": "",
            "/Front Desk/Badges/Template.txt": "NAME:\nHOST:\n",
          }),
          streams: { "/Front Desk/Lobby Tour.mov": 3 * 1024 * 1024 },
        },
        {
          id: "forms",
          name: "Forms",
          for: "both",
          readOnly: true,
          files: files({ "/Forms/Leave Request.txt": "Dates:\nReason:\n" }),
        },
      ],
    }),
    host({
      id: "q650",
      name: "Quadra 650",
      signIn: ["password"],
      notice: "Quadra 650 sends passwords unencrypted.",
      users: { demo: "yore" },
      volumes: [
        {
          id: "proj",
          name: "Projects",
          for: "user",
          files: files({
            "/Projects/Newsletter.txt": "Spring issue: the new laser printer.\n",
            "/Projects/Budget": "",
            "/Projects/Budget/1994.txt": "Paper 120\nToner 300\n",
          }),
        },
        {
          id: "arch",
          name: "Archive",
          for: "user",
          readOnly: true,
          files: files({ "/Archive/Read Me.txt": "Old projects. Look, do not touch.\n" }),
        },
        {
          id: "pay",
          name: "Payroll",
          for: "user",
          password: "ledger",
          files: files({ "/Payroll/March.txt": "Totals only.\n" }),
        },
      ],
    }),
    host({
      id: "iici",
      name: "Studio IIci",
      signIn: ["guest", "password"],
      users: { demo: "yore" },
      volumes: [
        {
          id: "pub",
          name: "Public",
          for: "both",
          files: files({ "/Public/Drop Box": "", "/Public/Price List.txt": "Prints: $4\n" }),
        },
        {
          id: "studio",
          name: "Studio",
          for: "user",
          files: files({ "/Studio/Shoot Plan.txt": "Tuesday, north light.\n" }),
        },
      ],
    }),
    host({
      id: "lab",
      name: "Lab 7100",
      signIn: ["guest", "password"],
      users: { demo: "yore" },
      volumes: [
        {
          id: "lab",
          name: "Lab",
          for: "user",
          files: files({ "/Lab/Results.txt": "Run 3: 42\n" }),
        },
      ],
    }),
    host({
      id: "lc",
      name: "Basement LC",
      signIn: ["guest"],
      unreachable: "It does not answer. It may be turned off.",
      volumes: [],
    }),
    host({
      id: "classic",
      name: "Classroom Classic",
      signIn: ["guest"],
      dropAfterMs: opts.dropAfterMs ?? 20_000,
      volumes: [
        {
          id: "class",
          name: "Classroom",
          for: "both",
          files: files({ "/Classroom/Homework.txt": "Chapter 4, all odd problems.\n" }),
        },
      ],
    }),
  ];
}

/** A demo source over its own in-memory hosts. */
export function createDemoSource(opts: DemoSourceOptions = {}): NeighborSource {
  const latency = opts.latencyMs ?? 300;
  const hosts = makeHosts(opts);
  const listeners = new Set<(host?: string) => void>();
  const prefix = "demo:";
  const wait = () => new Promise<void>((r) => setTimeout(r, latency));
  const emit = (host: string) => {
    for (const fn of listeners) fn(host);
  };
  const find = (id: string) => hosts.find((h) => h.id === id) ?? null;
  const visible = (h: DemoHost) =>
    h.volumes.filter((v) => v.for === "both" || v.for === (h.as === "guest" ? "guest" : "user"));
  const volumeFor = (h: DemoHost, remote: string) => {
    const name = remote.split("/")[1];
    return visible(h).find((v) => v.name === name && h.mounted.has(v.id)) ?? null;
  };

  function endSession(h: DemoHost) {
    if (h.timer) clearTimeout(h.timer);
    h.timer = null;
    h.state = "available";
    h.as = null;
    h.mounted.clear();
  }

  function record(id: string, remote: string, text: string): NeighborRecord {
    const name = remote.slice(remote.lastIndexOf("/") + 1);
    return text === ""
      ? { id: prefix + id + ":" + remote, name, type: "folder", path: remote }
      : {
          id: prefix + id + ":" + remote,
          name,
          type: "file",
          path: remote,
          body: text,
          size: text.length,
          mime: "text/plain",
        };
  }

  function streamRecord(id: string, remote: string, size: number): NeighborRecord {
    return {
      id: prefix + id + ":" + remote,
      name: remote.slice(remote.lastIndexOf("/") + 1),
      type: "file",
      path: remote,
      size,
      mime: "video/quicktime",
    };
  }

  function checkOnline(h: DemoHost | null): asserts h is DemoHost {
    if (!h || h.state !== "connected") throw new YoreError("Not connected", "EOFFLINE");
  }

  return {
    id: "demo",
    idPrefix: prefix,
    idFor: (host, remote) => prefix + host + ":" + (remote || "/"),
    parseId(id) {
      const rest = id.slice(prefix.length);
      const colon = rest.indexOf(":");
      return colon < 0
        ? null
        : { host: rest.slice(0, colon), remote: rest.slice(colon + 1) || "/" };
    },

    hosts(): NeighborHost[] {
      return hosts.map((h) => ({
        id: h.id,
        name: h.name,
        icon: "px-retro-pc",
        state: h.state,
        ...(h.message ? { message: h.message } : {}),
        signIn: h.signIn,
      }));
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async connect(id: string, creds?: NeighborCredentials): Promise<NeighborSourceConnect> {
      const h = find(id);
      if (!h) return { error: "Unknown host." };
      await wait();
      if (h.unreachable) {
        h.state = "error";
        h.message = h.unreachable;
        emit(id);
        return { error: h.unreachable };
      }
      h.message = undefined;
      const askAgain = (refused?: string): NeighborSourceConnect => {
        if (h.state !== "needs-sign-in") {
          h.state = "needs-sign-in";
          emit(id);
        }
        return {
          needs: "sign-in",
          methods: h.signIn,
          ...(h.notice ? { message: h.notice } : {}),
          ...(refused ? { refused } : {}),
        };
      };
      if (!creds) return askAgain();
      if (creds.method === "guest" && !h.signIn.includes("guest"))
        return askAgain("This computer does not allow guests.");
      if (creds.method === "password") {
        const ok = h.users && creds.user !== undefined && h.users[creds.user] === creds.password;
        if (!ok) return askAgain("The name or password is not correct.");
      }
      h.state = "connected";
      h.as = creds.method;
      // Volumes without a password of their own mount on connect.
      for (const v of visible(h)) if (!v.password) h.mounted.add(v.id);
      if (h.dropAfterMs) {
        h.timer = setTimeout(() => {
          endSession(h);
          h.message = "It closed the connection.";
          emit(id);
        }, h.dropAfterMs);
      }
      emit(id);
      return { ok: true };
    },

    disconnect(id: string) {
      return promiseFrom(() => {
        const h = find(id);
        if (!h) return;
        endSession(h);
        emit(id);
      });
    },

    async volumes(id: string): Promise<NeighborVolume[]> {
      const h = find(id);
      if (!h || h.state !== "connected") return [];
      await wait();
      return visible(h).map((v) => ({
        id: v.id,
        name: v.name,
        ...(v.readOnly ? { readOnly: true } : {}),
        ...(v.password ? { needsPassword: true } : {}),
        mounted: h.mounted.has(v.id),
      }));
    },

    async mountVolume(id: string, volume: string, password?: string): Promise<NeighborSourceMount> {
      const h = find(id);
      checkOnline(h);
      await wait();
      const v = visible(h).find((x) => x.id === volume);
      if (!v) return { error: "No such volume." };
      if (v.password && password !== v.password)
        return password === undefined
          ? { needs: "password" }
          : { needs: "password", refused: "That is not the volume's password." };
      h.mounted.add(v.id);
      emit(id);
      return { ok: true };
    },

    unmountVolume(id: string, volume: string) {
      return promiseFrom(() => {
        const h = find(id);
        if (!h) return;
        h.mounted.delete(volume);
        emit(id);
      });
    },

    fs: {
      async list(id: string, remote: string) {
        const h = find(id);
        if (!h || h.state !== "connected") return [];
        await wait();
        const v = volumeFor(h, remote);
        if (!v) return [];
        const dir = remote.endsWith("/") ? remote : remote + "/";
        const out: NeighborRecord[] = [];
        for (const [path, text] of v.files) {
          if (!path.startsWith(dir) || path.slice(dir.length).includes("/")) continue;
          out.push(record(id, path, text));
        }
        for (const [path, size] of Object.entries(v.streams ?? {})) {
          if (!path.startsWith(dir) || path.slice(dir.length).includes("/")) continue;
          out.push(streamRecord(id, path, size));
        }
        return out;
      },
      stat(id: string, remote: string) {
        return promiseFrom(() => {
          const h = find(id);
          if (!h || h.state !== "connected") return null;
          const v = volumeFor(h, remote);
          const size = v?.streams?.[remote];
          if (size !== undefined) return streamRecord(id, remote, size);
          const text = v?.files.get(remote);
          return text === undefined ? null : record(id, remote, text);
        });
      },
      readBlob(id: string, remote: string) {
        return promiseFrom(() => {
          const h = find(id);
          checkOnline(h);
          const v = volumeFor(h, remote);
          const size = v?.streams?.[remote];
          if (size !== undefined)
            return new Blob([streamBytes(0, size)], { type: "video/quicktime" });
          const text = v?.files.get(remote);
          if (text === undefined || text === "")
            throw new YoreError(`No such file: ${remote}`, "ENOENT");
          return new Blob([text], { type: "text/plain" });
        });
      },
      openReadSource(id: string, remote: string) {
        return promiseFrom(() => {
          const h = find(id);
          checkOnline(h);
          const v = volumeFor(h, remote);
          const size = v?.streams?.[remote];
          if (size === undefined) {
            const text = v?.files.get(remote) ?? "";
            const bytes = new TextEncoder().encode(text);
            return {
              size: bytes.length,
              read: (offset: number, length: number) =>
                promiseFrom(() => bytes.slice(offset, offset + length)),
              close: () => Promise.resolve(),
            };
          }
          return {
            size,
            async read(offset: number, length: number) {
              await wait();
              return streamBytes(offset, Math.max(0, Math.min(length, size - offset)));
            },
            async close() {},
          };
        });
      },
      write(id: string, remote: string, rec: object) {
        return promiseFrom(() => {
          const h = find(id);
          checkOnline(h);
          const v = volumeFor(h, remote);
          if (!v || v.readOnly) throw new YoreError(`Read-only path: ${remote}`, "EROFS");
          const body = (rec as { body?: unknown }).body;
          const text = typeof body === "string" ? body : "";
          v.files.set(remote, text || " ");
          return record(id, remote, text || " ");
        });
      },
      // Inside a mounted, writable volume (the composite has already
      // checked mounted and read-only; this is the shape rule).
      isWritablePath(remote: string) {
        return remote.split("/").filter(Boolean).length >= 2;
      },
    },
  };
}
