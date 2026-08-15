import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const artifact = (name: string) => new URL(name, import.meta.url);

function readZipEntry(zip: Buffer, wanted: string): Buffer | undefined {
  let offset = 0;
  while (offset + 46 <= zip.length) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) {
      offset += 1;
      continue;
    }
    const method = zip.readUInt16LE(offset + 10);
    const compressedLength = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === wanted) {
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = zip.subarray(dataOffset, dataOffset + compressedLength);
      if (method === 0) return compressed;
      if (method === 8) return inflateRawSync(compressed);
      throw new Error(`Unsupported ZIP method ${method} for ${wanted}`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return undefined;
}

test("BoxedWine artifacts retain bounded launch diagnostics", () => {
  const glue = readFileSync(artifact("boxedwine.js"), "utf8");
  expect(glue).toContain('Module["HEAPU8"]=HEAPU8');
  expect(glue).toContain("Module.yoreJitBatching={");

  const wasm = readFileSync(artifact("boxedwine.wasm"));
  expect(wasm.includes("[YORE PROC] start pid=%u ppid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE PROC] exec pid=%u ppid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE PROC] exit pid=%u code=%u")).toBe(true);
  expect(wasm.includes("[YORE SYSCALL] slow pid=%u")).toBe(true);
  expect(wasm.includes("[YORE CPU] pid=%u tid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE SYSCALLS] hotPid=%u hotTotal=%u")).toBe(true);
});

test("BoxedWine artifacts retain buffered guest and Wine IPC profiling", () => {
  const glue = readFileSync(artifact("boxedwine.js"), "utf8");
  const wasm = readFileSync(artifact("boxedwine.wasm"));
  const mainLoopPatch = readFileSync(
    artifact("patches/worker-mainloop-setimmediate.patch"),
    "utf8",
  );

  expect(glue).toContain("yore_profile_start");
  expect(glue).toContain("yore_profile_stop");
  expect(wasm.includes("/d_drive/guest-profile.folded")).toBe(true);
  expect(wasm.includes("/d_drive/wine-ipc-trace.json")).toBe(true);
  expect(wasm.includes("/d_drive/wine-ipc-summary.csv")).toBe(true);
  expect(wasm.includes('"fd_path":')).toBe(true);
  expect(mainLoopPatch).toContain("EM_TIMING_SETIMMEDIATE");
});

test("BoxedWine's Yore sockets preserve nonblocking connect and readiness semantics", () => {
  const patch = readFileSync(artifact("patches/sockets-vnet.patch"), "utf8");
  const seam = readFileSync(artifact("yore-net.js"), "utf8");

  // Wine's async Winsock path only registers its poll waiter when connect(2)
  // reports EINPROGRESS. The completed host stream then remains writable via
  // the shared readiness cache, without a synchronous JS round per poll.
  expect(patch).toContain("if (!this->blocking) {");
  expect(patch).toContain("return -K_EINPROGRESS;");
  expect(patch).toContain("BOXEDWINE_CONDITION_ADD_PARENT(this->writingCond, parentCondition)");
  expect(patch).toContain("defined(BOXEDWINE_YORE_VNET)");
  expect(seam).toContain('Module["bwNetReadySab"]');
  expect(seam).toContain("return mask;");
});

test("BoxedWine FS republish keeps the guest driver paired with the emulator ABI", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/boxedwine-fs-disc.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain("unzip -q disc.iso home/username/.wine/user.reg -d inject");
  expect(workflow).toContain('"Graphics"="yore"');
  expect(workflow).toContain('zip -dq disc.iso "$legacy"');
  expect(workflow).toContain("legacy winepc driver remains in wineyore image");
  expect(workflow).toContain("store-zip-entries.sh disc.iso");
});

test("mIRC executable uses BoxedWine's direct ZIP read path", () => {
  const zip = readFileSync(artifact("mirc.zip"));
  let offset = 0;
  let method: number | undefined;

  while (offset + 46 <= zip.length) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) {
      offset += 1;
      continue;
    }
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === "mirc.exe") {
      method = zip.readUInt16LE(offset + 10);
      break;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }

  expect(method).toBe(0);
});

test("mIRC skips its hidden first-run connect dialog", () => {
  const zip = readFileSync(artifact("mirc.zip"));
  const ini = readZipEntry(zip, "mirc.ini")?.toString("utf8");
  expect(ini).toBeDefined();

  const options = ini!.match(/\[options\]([\s\S]*?)(?:\r?\n\[|$)/)?.[1];
  const n2 = options?.match(/^n2=([^\r\n]*)/m)?.[1].split(",");
  // mIRC 6.x n2 position 2: "Pop up connect dialog on startup".
  expect(n2?.[1]).toBe("0");
});

test("mIRC skips its obsolete automatic website update check", () => {
  const zip = readFileSync(artifact("mirc.zip"));
  const ini = readZipEntry(zip, "mirc.ini")?.toString("utf8");
  expect(ini).toBeDefined();

  const update = ini!.match(/\[update\]([\s\S]*?)(?:\r?\n\[|$)/)?.[1];
  expect(update?.match(/^check=([^\r\n]*)/m)?.[1]).toBe("0");
});

test("Yore only enables persistent JIT mode for an explicit cache path", () => {
  const boot = readFileSync(artifact("yore-boot.js"), "utf8");
  expect(boot).toContain("if (boot.jitPersistence !== true) return;");
  expect(boot).toContain('Module["_wasm_jit_set_persistence_active"]()');
});
