// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  QEMU_ARCH_DISCS,
  QEMU_PROFILES,
  QEMU_VENDOR_FILES,
  deriveQemuX86Profiles,
} from "./qemu-catalog.ts";
import { V86_PROFILES } from "./v86-catalog.ts";
import { getPackage } from "../../../packages/registry.ts";

describe("qemu-catalog", () => {
  test("profiles conform to the Profile shape", () => {
    expect(QEMU_PROFILES.length).toBeGreaterThan(0);
    for (const p of QEMU_PROFILES) {
      expect(typeof p.id).toBe("string");
      expect(typeof p.name).toBe("string");
      expect(typeof p.description).toBe("string");
      expect(p.icon).toMatch(/^px-/);
      expect(typeof p.config).toBe("object");
    }
  });

  test("every file a profile reads is a vendored or disc-packaged asset", () => {
    // A vendored profile's engineFiles + pack lists must stay within the
    // vendored layout (vendor/qemu/) — a file named here but not shipped by
    // vendor/qemu/build.sh would 404 at boot. A disc profile (#640) must stay
    // within its QEMU_ARCH_DISCS file set — the single source of truth the
    // disc build script packs from.
    for (const p of QEMU_PROFILES) {
      const c = p.config;
      const allowed = c.disc
        ? [...QEMU_ARCH_DISCS[c.disc].engine, ...QEMU_ARCH_DISCS[c.disc].guest]
        : QEMU_VENDOR_FILES;
      for (const name of [...c.engineFiles, ...c.pack]) {
        expect(allowed, `${p.id} references ${name}`).toContain(name);
      }
      expect(c.engineFiles).toContain(c.engineJs);
    }
  });

  test("arch disc profiles (#640): registry rows, virt devices, no agent", () => {
    for (const [pkgId, disc] of Object.entries(QEMU_ARCH_DISCS)) {
      // The channel registry row exists and mounts under the volume name the
      // backend's file reads assume.
      const row = getPackage(pkgId);
      expect(row.channel).toBe(true);
      expect(row.volumeName).toBe(disc.volumeName);
      const profile = QEMU_PROFILES.find((p) => p.config.disc === pkgId);
      expect(profile, `${pkgId} has a gallery profile`).toBeTruthy();
      const argv = profile.config.args.join(" ");
      // -M virt with the virtio console/input set; relative mouse (the input
      // seam speaks PS/2-style deltas — tablet would be absolute).
      expect(argv).toContain("-M virt");
      expect(argv).toContain("virtio-gpu-pci");
      expect(argv).toContain("virtio-keyboard-pci");
      expect(argv).toContain("virtio-mouse-pci");
      // vnet NIC yes; the x86-only qemu-ga / vdagent channels no (the virt
      // guests can't carry the Ubuntu x86_64 binary closure).
      expect(profile.config.net).toBe(true);
      expect(profile.config.guestAgent).toBeUndefined();
      expect(profile.config.clipboard).toBeUndefined();
    }
    // virt's default CPU is 32-bit — the aarch64 profile must pin a 64-bit core.
    const a64 = QEMU_PROFILES.find((p) => p.config.disc === "qemu-aarch64");
    expect(a64.config.args.join(" ")).toContain("-cpu cortex-a53");
    // riscv64 boots through OpenSBI resolved from -L /pack/.
    expect(QEMU_ARCH_DISCS["qemu-riscv64"].guest).toContain(
      "opensbi-riscv64-generic-fw_dynamic.bin",
    );
  });

  test("argv template leaves -m, -incoming, and the NIC to the backend", () => {
    for (const p of QEMU_PROFILES) {
      expect(p.config.args).not.toContain("-m");
      expect(p.config.args).not.toContain("-incoming");
      // The NIC pair is appended per boot (unique MAC per running guest).
      expect(p.config.args).not.toContain("-netdev");
      expect(p.config.args).toContain("-display");
      expect(p.config.args[p.config.args.indexOf("-display") + 1]).toBe("wasm");
    }
  });

  test("the native Linux profile bridges onto vnet; derived profiles don't", () => {
    const linux = QEMU_PROFILES.find((p) => p.id === "qemu-linux-x86_64");
    expect(linux?.config.net).toBe(true);
    for (const p of deriveQemuX86Profiles(V86_PROFILES)) {
      expect(p.config.net, p.id).toBeUndefined();
    }
  });

  test("the native Linux profile carries the qemu-guest-agent channel", () => {
    const linux = QEMU_PROFILES.find((p) => p.id === "qemu-linux-x86_64");
    expect(linux?.config.guestAgent).toBe(true);
    const argv = linux?.config.args.join(" ") ?? "";
    // Canonical QGA port name on chardev slot 0 (the backend's serial(1)).
    expect(argv).toContain("wasm,id=ga0,slot=0");
    expect(argv).toContain("virtserialport,chardev=ga0,name=org.qemu.guest_agent.0");
  });

  test("the native Linux profile carries the clipboard vdagent channel", () => {
    const linux = QEMU_PROFILES.find((p) => p.id === "qemu-linux-x86_64");
    expect(linux?.config.clipboard).toBe(true);
    const argv = linux?.config.args.join(" ") ?? "";
    // Stock qemu-vdagent chardev on the canonical spice port name.
    expect(argv).toContain("qemu-vdagent,id=vdagent,name=vdagent,clipboard=on");
    expect(argv).toContain("virtserialport,chardev=vdagent,name=com.redhat.spice.0");
  });

  test("derived x86 profiles mirror v86 ids and obey the media rules", () => {
    const derived = deriveQemuX86Profiles(V86_PROFILES);
    expect(derived.length).toBeGreaterThan(0);
    const v86Ids = new Set(V86_PROFILES.map((p) => p.id));
    for (const p of derived) {
      // Same id as the v86 twin — that's what groups the gallery tile.
      expect(v86Ids.has(p.id), p.id).toBe(true);
      const { media, args } = p.config;
      expect(["fda", "hda", "cdrom"]).toContain(media.kind);
      expect(media.url).toMatch(/^https:/);
      expect(media.size).toBeGreaterThan(0);
      const argv = args.join(" ");
      // The boot argv points at the materialized image, with an explicit format.
      expect(argv).toContain("file=/pack/media.img,format=raw");
      if (media.lazy) {
        // Part-streamed: any size, but must carry the chunk size, and a
        // writable (hda) drive must ride the temporary COW overlay — the
        // lazy MEMFS view is read-only.
        expect(media.chunkSize).toBeGreaterThan(0);
        expect(media.url.endsWith(".zst")).toBe(false);
        if (media.kind === "hda") expect(argv).toContain("snapshot=on");
      } else {
        // Whole-fetch: capped so MEMFS never eats the engine heap.
        expect(media.size).toBeLessThanOrEqual(256 * 1024 * 1024);
        expect(argv).not.toContain("snapshot=on");
      }
    }
    // Big streamed guests must now derive (the lazy path's whole point)…
    const derivedIds = new Set(derived.map((p) => p.id));
    expect(derivedIds.has("windows2000-boot")).toBe(true);
    expect(derivedIds.has("windows98-boot")).toBe(true);
    // …while save-state / 9p-root v86 profiles still must NOT.
    for (const p of V86_PROFILES) {
      const c = p.config;
      if (c.state || c.filesystem) {
        expect(derivedIds.has(p.id), `${p.id} should be excluded`).toBe(false);
      }
    }
  });

  test("multi-engine ids exist (the gallery grouping has something to group)", () => {
    const qemuIds = new Set(QEMU_PROFILES.map((p) => p.id));
    const shared = V86_PROFILES.filter((p) => qemuIds.has(p.id));
    expect(shared.length).toBeGreaterThan(10);
  });
});
