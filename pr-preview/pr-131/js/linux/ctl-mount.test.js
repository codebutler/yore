// @ts-nocheck
// Unit test for withCtlDevice — the /Ctl composite the Linux app hands the 9P
// server. Routes /Ctl/* to a ctl-device wired to (fake) seams, forwards
// everything else to the base VFS, and surfaces /Ctl in the root listing.
import { test, expect, describe } from "bun:test";
import { withCtlDevice } from "./ctl-mount.js";

function fakeBase() {
  const calls = { write: [], mkdir: [] };
  const base = {
    async stat(p) {
      if (p === "/") return { type: "folder", name: "", path: "/" };
      if (p === "/Home") return { type: "folder", name: "Home", path: "/Home" };
      return null;
    },
    async list(p) {
      return p === "/" ? [{ type: "folder", name: "Home", path: "/Home" }] : [];
    },
    async readBlob(p) {
      return new Blob(["base:" + p]);
    },
    async write(p, rec) {
      calls.write.push([p, rec]);
      return { type: "file", path: p };
    },
    async mkdir(p) {
      calls.mkdir.push(p);
      return { type: "folder", path: p };
    },
  };
  return { base, calls };
}

function fakeSeams() {
  const c = { open: [], path: [], notify: [], clip: "pc-clip" };
  const seams = {
    openApp: (id) => c.open.push(id),
    openPath: (p) => c.path.push(p),
    isAppId: (s) => /^[a-z]+$/.test(s),
    getClipboard: () => c.clip,
    setClipboard: (s) => {
      c.clip = s;
    },
    notify: (s) => c.notify.push(s),
  };
  return { seams, c };
}

describe("withCtlDevice", () => {
  test("root listing surfaces Ctl beside the base mounts", async () => {
    const v = withCtlDevice(fakeBase().base, fakeSeams().seams);
    const names = (await v.list("/")).map((e) => e.name);
    expect(names).toContain("Home");
    expect(names).toContain("Ctl");
  });

  test("/Ctl resolves through the device (dir + nodes)", async () => {
    const v = withCtlDevice(fakeBase().base, fakeSeams().seams);
    expect((await v.stat("/Ctl")).type).toBe("folder");
    expect((await v.stat("/Ctl/open")).type).toBe("device");
    const sub = (await v.list("/Ctl")).map((e) => e.name).sort();
    expect(sub).toEqual(["clipboard", "notify", "open"]);
  });

  test("write /Ctl/open routes app-id → openApp, path → openPath", async () => {
    const { seams, c } = fakeSeams();
    const v = withCtlDevice(fakeBase().base, seams);
    await v.write("/Ctl/open", { body: "calc\n" });
    await v.write("/Ctl/open", { body: "/Home/x\n" });
    expect(c.open).toEqual(["calc"]);
    expect(c.path).toEqual(["/Home/x"]);
  });

  test("read /Ctl/clipboard returns the live clipboard; write sets it", async () => {
    const { seams, c } = fakeSeams();
    const v = withCtlDevice(fakeBase().base, seams);
    expect(await (await v.readBlob("/Ctl/clipboard")).text()).toBe("pc-clip");
    await v.write("/Ctl/clipboard", { body: "new" });
    expect(c.clip).toBe("new");
  });

  test("write /Ctl/notify posts a notification", async () => {
    const { seams, c } = fakeSeams();
    const v = withCtlDevice(fakeBase().base, seams);
    await v.write("/Ctl/notify", { body: "done\n" });
    expect(c.notify).toEqual(["done"]);
  });

  test("non-/Ctl ops delegate to the base vfs (incl. forwarded methods)", async () => {
    const { base, calls } = fakeBase();
    const v = withCtlDevice(base, fakeSeams().seams);
    expect((await v.stat("/Home")).name).toBe("Home");
    expect(await (await v.readBlob("/Home/f")).text()).toBe("base:/Home/f");
    await v.write("/Home/f", { body: "x" });
    await v.mkdir("/Home/d");
    expect(calls.write).toEqual([["/Home/f", { body: "x" }]]);
    expect(calls.mkdir).toEqual(["/Home/d"]);
  });
});
