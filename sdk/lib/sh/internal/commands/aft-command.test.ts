import { describe, expect, test } from "bun:test";
import {
  executeAft,
  parseAftFlags,
  resolveLocalPath,
  type AftBackend,
  type AftCtx,
} from "./aft-command.ts";

function capture(
  argv: string[],
  cwd = "/Home",
): { ctx: AftCtx; out: () => string; err: () => string } {
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];
  const dec = new TextDecoder();
  const join = (chunks: Uint8Array[]) => chunks.map((c) => dec.decode(c)).join("");
  return {
    ctx: {
      argv,
      cwd,
      tty: false,
      stdout: { write: (b) => stdoutChunks.push(b.slice()) },
      stderr: { write: (b) => stderrChunks.push(b.slice()) },
    },
    out: () => join(stdoutChunks),
    err: () => join(stderrChunks),
  };
}

function makeFakeBackend(): AftBackend & {
  localFiles: Map<string, Uint8Array>;
  mounted: Map<string, string>;
} {
  const localFiles = new Map<string, Uint8Array>([
    ["/Home/upload.txt", new TextEncoder().encode("upload body")],
  ]);
  const mounted = new Map<string, string>();
  return {
    localFiles,
    mounted,
    homeDir: () => "/Home",
    getStatus: () =>
      Promise.resolve({
        vnetEnabled: true,
        vnetCidr: "10.0.2.1/24",
        vnetPorts: 1,
        appleTalk: {
          state: "serving",
          serverName: "Yore Mac",
          address: "65280.129",
          volumes: ["Shared"],
          reason: null,
          macs: [{ session: 1, address: "65280.42", since: 1_700_000_000_000 }],
        },
        mounts: [...mounted.entries()].map(([path, vol]) => ({
          path,
          server: "Quadra 650",
          address: "65280.42",
          transport: "appletalk" as const,
          volume: vol,
          readOnly: false,
          user: null,
          mountedAt: 1_700_000_000_000,
        })),
      }),
    discover: () =>
      Promise.resolve([
        {
          object: "Quadra 650",
          type: "AFPServer",
          zone: "*",
          net: 65280,
          node: 42,
          socket: 250,
          address: "65280.42",
          isSelf: false,
        },
      ]),
    probe: (target) =>
      Promise.resolve({
        target,
        transport: "appletalk",
        address: "65280.42",
        serverName: "Quadra 650",
        machineType: "Macintosh",
        afpVersions: ["AFPVersion 2.1"],
        uams: ["No User Authent", "Cleartxt passwrd"],
      }),
    listVolumes: () =>
      Promise.resolve([
        { name: "Macintosh HD", hasPassword: false },
        { name: "Payroll", hasPassword: true },
      ]),
    listDir: () =>
      Promise.resolve([
        {
          name: "System Folder",
          path: "/System Folder",
          isDir: true,
          size: 0,
          rsrcSize: 0,
          modifiedAt: 1_700_000_000_000,
          createdAt: 1_700_000_000_000,
          macType: "",
          macCreator: "",
          mime: "inode/directory",
          offspring: 12,
        },
        {
          name: "ReadMe.txt",
          path: "/ReadMe.txt",
          isDir: false,
          size: 23,
          rsrcSize: 0,
          modifiedAt: 1_700_000_000_000,
          createdAt: 1_700_000_000_000,
          macType: "TEXT",
          macCreator: "ttxt",
          mime: "text/plain",
          offspring: 0,
        },
      ]),
    statPath: (_h, _v, path) =>
      Promise.resolve({
        name: "ReadMe.txt",
        path,
        isDir: false,
        size: 23,
        rsrcSize: 0,
        modifiedAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        macType: "TEXT",
        macCreator: "ttxt",
        mime: "text/plain",
        offspring: 0,
      }),
    readFile: () => Promise.resolve(new TextEncoder().encode("Hello from Quadra 650!\n")),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    mount(opts) {
      const path = opts.mountPath ?? `/Volumes/${opts.volume}`;
      mounted.set(path, opts.volume);
      return Promise.resolve({
        path,
        server: opts.host,
        address: "65280.42",
        transport: "appletalk",
        volume: opts.volume,
        readOnly: Boolean(opts.readOnly),
        user: opts.user ?? null,
        mountedAt: Date.now(),
      });
    },
    unmount: (mountPath) => Promise.resolve(mounted.delete(mountPath)),
    readLocalFile(path) {
      const data = localFiles.get(path);
      if (!data) return Promise.reject(new Error(`ENOENT: ${path}`));
      return Promise.resolve(data);
    },
    writeLocalFile(path, bytes) {
      localFiles.set(path, bytes);
      return Promise.resolve();
    },
  };
}

describe("aft CLI helpers", () => {
  test("resolveLocalPath expands ~, relative paths, and ..", () => {
    expect(resolveLocalPath("~/Desktop/a.txt", "/Home/Docs", "/Home")).toBe("/Home/Desktop/a.txt");
    expect(resolveLocalPath("../out.txt", "/Home/Docs", "/Home")).toBe("/Home/out.txt");
    expect(resolveLocalPath("/Volumes/HD", "/Home", "/Home")).toBe("/Volumes/HD");
  });

  test("parseAftFlags handles short, long, equals, and boolean flags", () => {
    const parsed = parseAftFlags(
      ["Quadra 650", "-u", "alice", "--password=secret", "--read-only"],
      new Set(["user", "password"]),
      new Set(["read-only"]),
      { u: "user", p: "password" },
    );
    expect(parsed.positional).toEqual(["Quadra 650"]);
    expect(parsed.opts).toEqual({ user: "alice", password: "secret", "read-only": true });
  });
});

describe("aft CLI subcommands", () => {
  test("help & status", async () => {
    const backend = makeFakeBackend();
    const h = capture(["aft", "--help"]);
    expect(await executeAft(h.ctx, backend)).toBe(0);
    expect(h.out()).toContain("aft — AfterTalk");

    const st = capture(["aft", "status"]);
    expect(await executeAft(st.ctx, backend)).toBe(0);
    expect(st.out()).toContain('serving as "Yore Mac" (65280.129)');
    expect(st.out()).toContain("65280.42");
  });

  test("talk discover & talk probe", async () => {
    const backend = makeFakeBackend();
    const d = capture(["aft", "talk", "discover"]);
    expect(await executeAft(d.ctx, backend)).toBe(0);
    expect(d.out()).toContain("Quadra 650");
    expect(d.out()).toContain("AFPServer");
    expect(d.out()).toContain("65280.42:250");

    const p = capture(["aft", "talk", "probe", "Quadra 650"]);
    expect(await executeAft(p.ctx, backend)).toBe(0);
    expect(p.out()).toContain("AFPVersion 2.1");
    expect(p.out()).toContain("No User Authent");
  });

  test("afp volumes, ls, stat, cat, get, put, mkdir, rm, mount, umount", async () => {
    const backend = makeFakeBackend();

    const vols = capture(["aft", "afp", "volumes", "Quadra 650"]);
    expect(await executeAft(vols.ctx, backend)).toBe(0);
    expect(vols.out()).toContain("Macintosh HD");
    expect(vols.out()).toContain("Payroll (password)");

    const ls = capture(["aft", "afp", "ls", "Quadra 650", "Macintosh HD"]);
    expect(await executeAft(ls.ctx, backend)).toBe(0);
    expect(ls.out()).toContain("System Folder/");
    expect(ls.out()).toContain("ReadMe.txt");

    const statRes = capture(["aft", "afp", "stat", "Quadra 650", "Macintosh HD", "/ReadMe.txt"]);
    expect(await executeAft(statRes.ctx, backend)).toBe(0);
    expect(statRes.out()).toContain("TEXT / ttxt");

    const cat = capture(["aft", "afp", "cat", "Quadra 650", "Macintosh HD", "/ReadMe.txt"]);
    expect(await executeAft(cat.ctx, backend)).toBe(0);
    expect(cat.out()).toBe("Hello from Quadra 650!\n");

    const get = capture([
      "aft",
      "afp",
      "get",
      "Quadra 650",
      "Macintosh HD",
      "/ReadMe.txt",
      "~/Desktop/ReadMe.txt",
    ]);
    expect(await executeAft(get.ctx, backend)).toBe(0);
    expect(new TextDecoder().decode(backend.localFiles.get("/Home/Desktop/ReadMe.txt"))).toBe(
      "Hello from Quadra 650!\n",
    );

    const put = capture([
      "aft",
      "afp",
      "put",
      "~/upload.txt",
      "Quadra 650",
      "Macintosh HD",
      "/upload.txt",
    ]);
    expect(await executeAft(put.ctx, backend)).toBe(0);

    const mk = capture(["aft", "afp", "mkdir", "Quadra 650", "Macintosh HD", "/NewDir"]);
    expect(await executeAft(mk.ctx, backend)).toBe(0);

    const rm = capture(["aft", "afp", "rm", "Quadra 650", "Macintosh HD", "/NewDir"]);
    expect(await executeAft(rm.ctx, backend)).toBe(0);

    const mnt = capture(["aft", "afp", "mount", "Quadra 650", "Macintosh HD"]);
    expect(await executeAft(mnt.ctx, backend)).toBe(0);
    expect(mnt.out()).toContain("/Volumes/Macintosh HD");
    expect(backend.mounted.has("/Volumes/Macintosh HD")).toBe(true);

    const umnt = capture(["aft", "afp", "umount", "/Volumes/Macintosh HD"]);
    expect(await executeAft(umnt.ctx, backend)).toBe(0);
    expect(backend.mounted.has("/Volumes/Macintosh HD")).toBe(false);
  });

  test("returns exit code 1 with clear message on unknown command or missing args", async () => {
    const backend = makeFakeBackend();
    const bad = capture(["aft", "bogus"]);
    expect(await executeAft(bad.ctx, backend)).toBe(1);
    expect(bad.err()).toContain("Unknown command 'bogus'");

    const missing = capture(["aft", "afp", "mount"]);
    expect(await executeAft(missing.ctx, backend)).toBe(1);
    expect(missing.err()).toContain("Usage: aft afp mount");
  });
});
