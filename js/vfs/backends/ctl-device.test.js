// @ts-nocheck
import { test, expect, describe, beforeEach } from "bun:test";
import { createCtlDevice } from "./ctl-device.js";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const blobText = async (blob) => dec(new Uint8Array(await blob.arrayBuffer()));
// A `file` record the way the 9P server writes one.
const fileRecord = (s) => ({
  type: "file",
  blob: new Blob([enc(s)]),
  mime: "application/octet-stream",
  size: enc(s).length,
});

describe("backend contract", () => {
  let dev;
  beforeEach(() => {
    dev = createCtlDevice({ now: () => 1000 });
    dev.registerDevice("/open", { write: () => {} });
    dev.registerDevice("/clipboard", { read: () => "clip", write: () => {} });
  });

  test("stat: root is a folder, nodes are devices, unknown is null", async () => {
    expect((await dev.backend.stat("/")).type).toBe("folder");
    expect(await dev.backend.stat("/open")).toMatchObject({
      type: "device",
      name: "open",
      size: 0,
    });
    expect(await dev.backend.stat("/nope")).toBeNull();
  });

  test("list at root returns every registered node", async () => {
    const names = (await dev.backend.list("/")).map((e) => e.name).sort();
    expect(names).toEqual(["clipboard", "open"]);
    expect(await dev.backend.list("/open")).toEqual([]); // flat namespace
  });

  test("isWritablePath: true only for nodes with a write handler", () => {
    expect(dev.backend.isWritablePath("/open")).toBe(true);
    expect(dev.backend.isWritablePath("/clipboard")).toBe(true);
    expect(dev.backend.isWritablePath("/")).toBe(false);
    dev.registerDevice("/ro", { read: () => "x" });
    expect(dev.backend.isWritablePath("/ro")).toBe(false);
  });

  test("readBlob generates fresh; write-only/unknown nodes read empty", async () => {
    let n = 0;
    dev.registerDevice("/counter", { read: () => `read#${++n}` });
    expect(await blobText(await dev.backend.readBlob("/counter"))).toBe("read#1");
    expect(await blobText(await dev.backend.readBlob("/counter"))).toBe("read#2"); // no caching
    expect(await blobText(await dev.backend.readBlob("/open"))).toBe(""); // write-only
    expect(await blobText(await dev.backend.readBlob("/nope"))).toBe(""); // unknown
  });

  test("write to a node without a write handler → EROFS; unknown → ENOENT", async () => {
    dev.registerDevice("/ro", { read: () => "x" });
    await expect(dev.backend.write("/ro", fileRecord("y"))).rejects.toMatchObject({
      code: "EROFS",
    });
    await expect(dev.backend.write("/nope", fileRecord("y"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  test("write decodes the record bytes and invokes the handler", async () => {
    let got = null;
    dev.registerDevice("/sink", {
      write: (text) => {
        got = text;
      },
    });
    await dev.backend.write("/sink", fileRecord("hello\n"));
    expect(got).toBe("hello\n");
  });
});

describe("default desktop devices (injected seams)", () => {
  let dev, calls, clipboard;
  beforeEach(() => {
    calls = { open: [], path: [], notify: [] };
    clipboard = "initial";
    dev = createCtlDevice();
    dev.installDefaults({
      openApp: (id) => calls.open.push(id),
      openPath: (p) => calls.path.push(p),
      isAppId: (s) => /^[a-z]+$/.test(s), // toy: lowercase word = app id
      getClipboard: () => clipboard,
      setClipboard: (s) => {
        clipboard = s;
      },
      notify: (s) => calls.notify.push(s),
    });
  });

  test("/open launches an app id, else opens a path", async () => {
    await dev.backend.write("/open", fileRecord("calc\n"));
    expect(calls.open).toEqual(["calc"]);
    await dev.backend.write("/open", fileRecord("/Home/notes.txt\n"));
    expect(calls.path).toEqual(["/Home/notes.txt"]);
  });

  test("/open ignores an empty write (the truncate artifact)", async () => {
    await dev.backend.write("/open", fileRecord(""));
    expect(calls.open).toEqual([]);
    expect(calls.path).toEqual([]);
  });

  test("/clipboard reads current value fresh and writes update it", async () => {
    expect(await blobText(await dev.backend.readBlob("/clipboard"))).toBe("initial");
    await dev.backend.write("/clipboard", fileRecord("copied"));
    expect(clipboard).toBe("copied");
    expect(await blobText(await dev.backend.readBlob("/clipboard"))).toBe("copied");
  });

  test("/notify fires for non-empty text only", async () => {
    await dev.backend.write("/notify", fileRecord("done\n"));
    await dev.backend.write("/notify", fileRecord("  \n"));
    expect(calls.notify).toEqual(["done"]);
  });
});
