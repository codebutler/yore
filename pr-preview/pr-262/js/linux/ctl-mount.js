// ctl-mount.js — compose the /Ctl device backend onto a base VFS for the Linux
// 9P bridge (ticket #74 §10). Routes /Ctl/* to a ctl-device (which runs the
// desktop side effects from injected seams — open/clipboard/notify), and
// everything else to the base VFS (the real js/vfs). So `ls /mnt/pc` shows
// Home/Apps/… plus Ctl, and the 9P server (vendor/linux-wasm/runtime/ninep/server.js) stays a
// pure bridge.
//
// The base is the js/vfs module namespace — we build a plain forwarding object
// rather than Proxy it (a module namespace's exports are non-configurable, so a
// get-trap returning an override for an existing export throws). Only stat/list/
// readBlob/write need /Ctl routing (the ops the server issues against it); every
// other export is forwarded untouched.

import { createCtlDevice } from "../vfs/backends/ctl-device.js";

const ROOT = "/Ctl";
const isCtl = (p) => p === ROOT || p.startsWith(ROOT + "/");
const toSub = (p) => {
  const s = p.slice(ROOT.length);
  return s === "" ? "/" : s;
};
const toFull = (rec) => rec && { ...rec, path: ROOT + (rec.path === "/" ? "" : rec.path) };

/**
 * Wrap `base` so /Ctl is served by a fresh ctl-device wired to `seams`.
 * @param {any} base  the underlying VFS (the js/vfs module namespace)
 * @param {Parameters<ReturnType<typeof createCtlDevice>["installDefaults"]>[0]} seams
 * @returns {any} a VFS that mirrors `base` with /Ctl mounted
 */
export function withCtlDevice(base, seams) {
  const dev = createCtlDevice();
  dev.installDefaults(seams);
  const ctl = dev.backend;

  const overrides = {
    async stat(p) {
      return isCtl(p) ? toFull(await ctl.stat(toSub(p))) : base.stat(p);
    },
    async list(p) {
      if (isCtl(p)) return (await ctl.list(toSub(p))).map(toFull);
      const entries = await base.list(p);
      // Surface /Ctl beside the real mounts in the root listing so `ls /mnt/pc`
      // shows it (paths under /Ctl already route correctly regardless).
      if (p === "/") {
        return [...entries, { type: "folder", name: "Ctl", path: "/Ctl", modifiedAt: Date.now() }];
      }
      return entries;
    },
    async readBlob(p) {
      return isCtl(p) ? ctl.readBlob(toSub(p)) : base.readBlob(p);
    },
    async write(p, rec) {
      if (isCtl(p)) {
        await ctl.write(toSub(p), rec);
        return toFull({ type: "device", path: toSub(p) });
      }
      return base.write(p, rec);
    },
  };

  // Mirror every base export (functions forwarded, constants copied), then
  // layer the /Ctl-aware overrides on top.
  const wrapped = /** @type {Record<string, any>} */ ({});
  for (const key of Object.keys(base)) {
    const v = base[key];
    wrapped[key] = typeof v === "function" ? (...args) => v(...args) : v;
  }
  return Object.assign(wrapped, overrides);
}
