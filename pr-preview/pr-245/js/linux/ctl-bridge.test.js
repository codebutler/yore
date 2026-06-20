// @ts-nocheck
// End-to-end: the /Ctl device backend (js/vfs/backends/ctl-device.js) driven
// through the REAL 9P server, proving docs/linux.md §10 works behind the pure
// bridge — the server issues plain vfs.stat/readBlob/write calls and the
// *backend* runs the side effects (openApp / clipboard / notify). The composite
// vfs below mirrors what js/vfs/index.js does (prefix routing + readBlob
// delegation); index.js itself can't be imported headless (pulls `window`), so
// we reproduce just the routing it would do for the /Ctl mount.
import { test, expect, describe, beforeEach } from "bun:test";
import {
  P9,
  QT,
  DOTL_VERSION,
  NOFID,
  NOTAG,
  encode,
  decode,
} from "../../vendor/linux-wasm/runtime/ninep/protocol.js";
import { createNinePServer } from "../../vendor/linux-wasm/runtime/ninep/server.js";
import { MemVfs } from "../../vendor/linux-wasm/runtime/ninep/mem-vfs.js";
import { createCtlDevice } from "../vfs/backends/ctl-device.js";

const dec = (b) => new TextDecoder().decode(b);
const O_TRUNC = 0x200;
const O_WRONLY = 0x1;

// Route /Ctl/* to the device backend (sub-path API, with readBlob delegation),
// everything else to a MemVfs — the slice of the dispatcher relevant here.
function mountCtl(mem, ctl) {
  const ROOT = "/Ctl";
  const isCtl = (p) => p === ROOT || p.startsWith(ROOT + "/");
  const toSub = (p) => {
    const s = p.slice(ROOT.length);
    return s === "" ? "/" : s;
  };
  const toFull = (rec) => rec && { ...rec, path: ROOT + (rec.path === "/" ? "" : rec.path) };
  return {
    async stat(p) {
      return isCtl(p) ? toFull(await ctl.stat(toSub(p))) : mem.stat(p);
    },
    async list(p) {
      return isCtl(p) ? (await ctl.list(toSub(p))).map(toFull) : mem.list(p);
    },
    async readBlob(p) {
      return isCtl(p) ? ctl.readBlob(toSub(p)) : mem.readBlob(p);
    },
    async write(p, rec) {
      if (isCtl(p)) {
        await ctl.write(toSub(p), rec);
        return toFull({ type: "device", path: toSub(p) });
      }
      return mem.write(p, rec);
    },
    async mkdir(p, o) {
      return mem.mkdir(p, o);
    },
    async remove(p) {
      return mem.remove(p);
    },
    async move(a, b) {
      return mem.move(a, b);
    },
  };
}

let srv, calls, clipboard, c;
beforeEach(() => {
  calls = { open: [], path: [], notify: [] };
  clipboard = "desktop-clipboard";
  const dev = createCtlDevice({ now: () => 1000 });
  dev.installDefaults({
    openApp: (id) => calls.open.push(id),
    openPath: (p) => calls.path.push(p),
    isAppId: (s) => /^[a-z][a-z0-9]*$/.test(s),
    getClipboard: () => clipboard,
    setClipboard: (s) => {
      clipboard = s;
    },
    notify: (s) => calls.notify.push(s),
  });
  const vfs = mountCtl(MemVfs.from({ Home: {} }), dev.backend);
  srv = createNinePServer({ vfs });
  c = (() => {
    let tag = 0,
      fid = 1;
    return {
      fid: () => fid++,
      async rpc(msg) {
        return decode(await srv.handle(encode({ tag: ++tag, ...msg })));
      },
    };
  })();
});

async function mount() {
  await c.rpc({ type: P9.Tversion, tag: NOTAG, msize: 65536, version: DOTL_VERSION });
  const root = c.fid();
  await c.rpc({ type: P9.Tattach, fid: root, afid: NOFID, uname: "e", aname: "/", n_uname: 0 });
  return root;
}
async function walk(root, names) {
  const fid = c.fid();
  const r = await c.rpc({ type: P9.Twalk, fid: root, newfid: fid, wnames: names });
  return { fid, r };
}

describe("/Ctl over 9P", () => {
  test("the device tree is walkable and lists its nodes", async () => {
    const root = await mount();
    const ctl = await walk(root, ["Ctl"]);
    expect(ctl.r.qids[0].type & QT.DIR).toBe(QT.DIR);
    await c.rpc({ type: P9.Tlopen, fid: ctl.fid, flags: 0 });
    const rd = await c.rpc({ type: P9.Treaddir, fid: ctl.fid, offset: 0, count: 8192 });
    const names = parseDirents(rd.data);
    for (const n of ["open", "clipboard", "notify"]) expect(names).toContain(n);
  });

  test("cat /Ctl/clipboard reads the live desktop clipboard", async () => {
    const root = await mount();
    const { fid } = await walk(root, ["Ctl", "clipboard"]);
    await c.rpc({ type: P9.Tlopen, fid, flags: 0 });
    const rd = await c.rpc({ type: P9.Tread, fid, offset: 0, count: 4096 });
    expect(dec(rd.data)).toBe("desktop-clipboard");
  });

  test("echo calc > /Ctl/open launches the app (write acts)", async () => {
    const root = await mount();
    const { fid } = await walk(root, ["Ctl", "open"]);
    await c.rpc({ type: P9.Tlopen, fid, flags: O_WRONLY | O_TRUNC });
    const w = await c.rpc({
      type: P9.Twrite,
      fid,
      offset: 0,
      data: new TextEncoder().encode("calc\n"),
    });
    expect(w.type).toBe(P9.Rwrite);
    expect(calls.open).toEqual(["calc"]);
    expect(calls.path).toEqual([]);
  });

  test("echo /Home/x > /Ctl/open opens a path when it isn't an app id", async () => {
    const root = await mount();
    const { fid } = await walk(root, ["Ctl", "open"]);
    await c.rpc({ type: P9.Tlopen, fid, flags: O_WRONLY | O_TRUNC });
    await c.rpc({
      type: P9.Twrite,
      fid,
      offset: 0,
      data: new TextEncoder().encode("/Home/notes.txt\n"),
    });
    expect(calls.path).toEqual(["/Home/notes.txt"]);
  });

  test("echo hi > /Ctl/clipboard replaces it exactly (O_TRUNC clears first)", async () => {
    const root = await mount();
    const { fid } = await walk(root, ["Ctl", "clipboard"]);
    await c.rpc({ type: P9.Tlopen, fid, flags: O_WRONLY | O_TRUNC });
    await c.rpc({ type: P9.Twrite, fid, offset: 0, data: new TextEncoder().encode("hi\n") });
    // The old longer value must not bleed through the read-modify-write.
    expect(clipboard).toBe("hi\n");
  });

  test("echo done > /Ctl/notify posts a notification", async () => {
    const root = await mount();
    const { fid } = await walk(root, ["Ctl", "notify"]);
    await c.rpc({ type: P9.Tlopen, fid, flags: O_WRONLY | O_TRUNC });
    await c.rpc({
      type: P9.Twrite,
      fid,
      offset: 0,
      data: new TextEncoder().encode("build done\n"),
    });
    expect(calls.notify).toEqual(["build done"]);
  });
});

// dirent parser (mirrors packDirent: qid[13] offset[8] type[1] name[s])
function parseDirents(buf) {
  const out = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  while (p < buf.length) {
    const nameLen = dv.getUint16(p + 22, true);
    out.push(dec(buf.subarray(p + 24, p + 24 + nameLen)));
    p += 24 + nameLen;
  }
  return out;
}
