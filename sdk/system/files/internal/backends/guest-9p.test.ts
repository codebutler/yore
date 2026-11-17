// guest-9p.test.js — the reverse-9P client + /Linux backend (issue #472),
// looped headless against the VENDORED 9P2000.L server (the same codec+server
// the engine uses host→guest) over an in-memory "vsock" pipe. This proves the
// whole host-side request path — framing, tags, walk/readdir/read, and the
// symlink-splice resolution that the Nix guest tree lives or dies by —
// without a running guest.

import { afterEach, describe, expect, test } from "bun:test";
import { createNinePServer } from "../../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { MemVfs } from "../../../../../vendor/linux-wasm/runtime/ninep/mem-vfs.ts";
import { createNinePClient, createGuest9pFs } from "./guest-9p.ts";

// A fake stream connection: each write is one request frame → server.handle →
// the reply is delivered SPLIT INTO TWO CHUNKS to exercise frame reassembly.
function loopbackConn(server: {
  handle: (bytes: Uint8Array, cid?: number) => Promise<Uint8Array>;
  msize?: number;
  stats?: () => { fids: number; qids: number; conns: number };
}) {
  let onData = (_b: Uint8Array) => {};
  let onClose = () => {};
  const pending: Promise<void>[] = [];
  const failures: unknown[] = [];
  return {
    onData: (cb: (_b: Uint8Array) => void) => {
      onData = cb;
    },
    onClose: (cb: () => void) => {
      onClose = cb;
    },
    write: (bytes: Uint8Array) => {
      const reply = server.handle(bytes).then(
        (bytes) => {
          const mid = Math.max(1, Math.floor(bytes.length / 2));
          onData(bytes.subarray(0, mid));
          onData(bytes.subarray(mid));
        },
        (error: unknown) => {
          onClose();
          failures.push(error);
        },
      );
      pending.push(reply);
    },
    close: () => {},
    flush: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0));
      if (failures.length > 0) throw failures[0];
    },
  };
}

const pendingFlushes: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(pendingFlushes.splice(0).map((flush) => flush()));
});

const DESKTOP = `[Desktop Entry]
Type=Application
Name=Mahjongg
Exec=gnome-mahjongg
Categories=Game;
`;

async function makeWorld(opts: { msize?: number } = {}) {
  // A miniature Nix system: the interesting paths only exist through symlink
  // chains, exactly like the real guest.
  const fs = MemVfs.from({
    nix: {
      store: {
        "abc-gnome-mahjongg": {
          share: { applications: { "gnome-mahjongg.desktop": DESKTOP } },
        },
        "xyz-system": { sw: {} },
      },
    },
    run: {},
    "big.bin": new Uint8Array(200_000).fill(7),
  });
  // /run/current-system → absolute symlink; sw/share → relative symlink chain.
  await fs.write("/run/current-system", { type: "alias", target: "/nix/store/xyz-system" });
  await fs.write("/nix/store/xyz-system/sw/share", {
    type: "alias",
    target: "../../abc-gnome-mahjongg/share",
  });
  // A dangling symlink next to the good entry.
  await fs.write("/nix/store/abc-gnome-mahjongg/share/applications/broken.desktop", {
    type: "alias",
    target: "/nix/store/gone",
  });
  const server = createNinePServer({ vfs: fs, msize: opts.msize || 65536 });
  const connection = loopbackConn(server);
  pendingFlushes.push(connection.flush);
  const client = createNinePClient(connection, { msize: opts.msize || 65536 });
  await client.start();
  const backend = createGuest9pFs({ client });
  return { fs, server, client, backend };
}

describe("guest9pFS over the vendored 9P server", () => {
  test("stat / is the Linux root folder", async () => {
    const { backend } = await makeWorld();
    const root = (await backend.stat("/")) as { type: string; name: string; icon?: string } | null;
    expect(root?.type).toBe("folder");
    expect(root?.name).toBe("Linux");
    expect(root?.icon).toBe("px-linux");
  });

  test("list / shows the top-level tree", async () => {
    const { backend } = await makeWorld();
    const names = (await backend.list("/")).map((e) => e.name);
    expect(names).toEqual(["big.bin", "nix", "run"]);
  });

  test("stat + list follow symlink chains (the Nix profile shape)", async () => {
    const { backend } = await makeWorld();
    const dir = "/run/current-system/sw/share/applications";
    const st = await backend.stat(dir);
    expect(st?.type).toBe("folder");
    const ents = await backend.list(dir);
    // broken.desktop dangles → skipped; the real entry classifies as a file.
    expect(ents.map((e) => e.name)).toEqual(["gnome-mahjongg.desktop"]);
    expect(ents[0].type).toBe("file");
    expect(ents[0].size).toBe(DESKTOP.length);
  });

  test("readBlob through symlinks returns the file bytes", async () => {
    const { backend } = await makeWorld();
    const blob = await backend.readBlob(
      "/run/current-system/sw/share/applications/gnome-mahjongg.desktop",
    );
    expect(await blob.text()).toBe(DESKTOP);
  });

  test("multi-chunk reads: file larger than msize", async () => {
    const { backend } = await makeWorld({ msize: 8192 });
    const blob = await backend.readBlob("/big.bin");
    expect(blob.size).toBe(200_000);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(bytes[0]).toBe(7);
    expect(bytes[199_999]).toBe(7);
  });

  test("range source reads a large guest file in bounded slices and closes", async () => {
    const { backend } = await makeWorld({ msize: 8192 });
    const source = await backend.openReadSource("/big.bin");
    expect(source.size).toBe(200_000);
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < source.size; offset += 65536)
      chunks.push(await source.read(offset, Math.min(65536, source.size - offset)));
    expect(chunks.map((chunk) => chunk.length)).toEqual([65536, 65536, 65536, 3392]);
    expect(chunks.every((chunk) => chunk.every((byte) => byte === 7))).toBe(true);
    await source.close();
    {
      const error = await source.read(0, 1).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "EIO" });
    }
  });

  test("closing one range reader leaves another guest upload active", async () => {
    const { backend } = await makeWorld({ msize: 8192 });
    const first = await backend.openReadSource("/big.bin");
    const second = await backend.openReadSource("/big.bin");
    expect((await first.read(0, 3)).length).toBe(3);
    await first.close();
    expect(Array.from(await second.read(199_997, 3))).toEqual([7, 7, 7]);
    await second.close();
  });

  test("readdir pagination: directory bigger than one Rreaddir", async () => {
    const { fs, backend } = await makeWorld({ msize: 2048 });
    for (let i = 0; i < 60; i++) {
      await fs.write(`/run/f${String(i).padStart(3, "0")}.txt`, { type: "file", body: "x" });
    }
    const ents = await backend.list("/run");
    expect(ents.length).toBe(61); // 60 files + current-system
  });

  test("missing paths: stat → null, list → ENOENT, readBlob → ENOENT", async () => {
    const { backend } = await makeWorld();
    expect(await backend.stat("/no/such/thing")).toBe(null);
    {
      const error = await backend.list("/nope").then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "ENOENT" });
    }
    {
      const error = await backend.readBlob("/nope.txt").then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "ENOENT" });
    }
  });

  test("readBlob on a directory → EISDIR", async () => {
    const { backend } = await makeWorld();
    {
      const error = await backend.readBlob("/nix").then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "EISDIR" });
    }
  });

  test("ids round-trip through statById/pathFor and die with the mount", async () => {
    const { backend } = await makeWorld();
    const rec = await backend.stat("/nix/store");
    expect(rec?.id).toBe("guest9p:linux:/nix/store");
    expect(backend.ownsId(rec.id)).toBe(true);
    expect((await backend.statById(rec.id))?.path).toBe("/nix/store");
    expect(await backend.pathFor(rec.id)).toBe("/nix/store");
    expect(await backend.pathFor("guest9p:linux:/gone")).toBe(null);
    expect(backend.ownsId("iso:x:/y")).toBe(false);
  });

  test("connection death rejects in-flight and later requests", async () => {
    const { backend, client } = await makeWorld();
    client.close();
    {
      const error = await backend.list("/").then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "EIO" });
    }
    expect(client.isDead()).toBe(true);
  });

  test("read-only surface", async () => {
    const { backend } = await makeWorld();
    expect(backend.readOnly).toBe(true);
    expect(backend.isWritablePath()).toBe(false);
  });
});
