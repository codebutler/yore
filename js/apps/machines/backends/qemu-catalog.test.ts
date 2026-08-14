// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { QEMU_PROFILES, QEMU_VENDOR_FILES, deriveQemuX86Profiles } from "./qemu-catalog.ts";
import { V86_PROFILES } from "./v86-catalog.ts";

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

  test("every file a profile reads is a vendored asset", () => {
    // The catalog's engineFiles + pack lists must stay within the vendored
    // layout (vendor/qemu/) — a file named here but not shipped by
    // vendor/qemu/build.sh would 404 at boot. All three arches (#640) are
    // vendored, so QEMU_VENDOR_FILES is the single allow-list.
    for (const p of QEMU_PROFILES) {
      const c = p.config;
      for (const name of [...c.engineFiles, ...c.pack]) {
        expect(QEMU_VENDOR_FILES, `${p.id} references ${name}`).toContain(name);
      }
      expect(c.engineFiles).toContain(c.engineJs);
    }
  });

  test("arch profiles (#640): -M virt device set, no x86-only channels", () => {
    const archProfiles = ["qemu-linux-aarch64", "qemu-linux-riscv64"].map((id) => {
      const p = QEMU_PROFILES.find((q) => q.id === id);
      expect(p, `${id} exists`).toBeTruthy();
      return p;
    });
    for (const profile of archProfiles) {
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
    const a64 = QEMU_PROFILES.find((p) => p.id === "qemu-linux-aarch64");
    expect(a64.config.args.join(" ")).toContain("-cpu cortex-a53");
    // riscv64 boots through OpenSBI resolved from -L /pack/.
    const rv64 = QEMU_PROFILES.find((p) => p.id === "qemu-linux-riscv64");
    expect(rv64.config.pack).toContain("opensbi-riscv64-generic-fw_dynamic.bin");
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

  test("the native Linux profile + legacy-Windows guests bridge onto vnet; other derived guests don't (#641)", () => {
    const linux = QEMU_PROFILES.find((p) => p.id === "qemu-linux-x86_64");
    expect(linux?.config.net).toBe(true);
    // Windows 9x/2000 get networking via an in-box AMD PCnet NIC (they can't
    // drive virtio-net); every other derived guest stays networkless.
    const LEGACY_NIC = new Set([
      "windows95",
      "windows98-boot",
      "windows-me",
      "windows2000-boot",
      "windowsxp",
    ]);
    for (const p of deriveQemuX86Profiles(V86_PROFILES)) {
      if (LEGACY_NIC.has(p.id)) {
        expect(p.config.net, p.id).toBe(true);
        expect(p.config.nicModel, p.id).toBe("pcnet");
      } else {
        expect(p.config.net, p.id).toBeUndefined();
        expect(p.config.nicModel, p.id).toBeUndefined();
      }
    }
    // Windows 2000 specifically must derive with the PCnet NIC bridged on.
    const win2k = deriveQemuX86Profiles(V86_PROFILES).find((p) => p.id === "windows2000-boot");
    expect(win2k?.config.net).toBe(true);
    expect(win2k?.config.nicModel).toBe("pcnet");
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

  test("windowsxp derives on the relative PS/2 pointer with no USB tablet; other GUI guests keep the absolute tablet", () => {
    // The XP image was prepared under v86 (no USB controller emulated), so
    // its install can't drive the usb-tablet — it must boot without USB and
    // use the pointer-lock relative path instead (see RELATIVE_POINTER_GUESTS
    // in qemu-catalog.ts). Everything else keeps the 1:1 absolute tablet.
    for (const p of deriveQemuX86Profiles(V86_PROFILES)) {
      const argv = p.config.args.join(" ");
      if (p.id === "windowsxp") {
        expect(p.config.absPointer).toBe(false);
        expect(argv).not.toContain("usb-tablet");
        expect(argv).not.toContain("-usb");
      } else {
        expect(p.config.absPointer, p.id).toBe(true);
        expect(argv).toContain("-usb -device usb-tablet");
      }
    }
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
        // Part-streamed: any size, but must carry the chunk size. HDA is
        // writable via the worker's dirty journal (no snapshot=on).
        expect(media.chunkSize).toBeGreaterThan(0);
        expect(media.url.endsWith(".zst")).toBe(false);
        expect(argv).not.toContain("snapshot=on");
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

  test("disk/CD x86 guests carry the auxiliary tools optical drive; floppies don't (#641)", () => {
    const derived = deriveQemuX86Profiles(V86_PROFILES);
    for (const p of derived) {
      const c = p.config as { media: { kind: string }; args: string[]; opticalDrive?: boolean };
      const argv = c.args.join(" ");
      if (c.media.kind === "fda") {
        // DOS floppies get no tools drive — nothing to install from a driver CD.
        expect(c.opticalDrive, p.id).toBeFalsy();
        expect(argv, p.id).not.toContain("id=toolscd");
      } else {
        // hda/cdrom guests expose the clickable CD indicator via opticalDrive,
        // and boot an empty `toolscd` ATAPI drive on the secondary IDE master
        // (ide.1) as the insertCd/ejectCd target — the boot medium (ide.0) is
        // untouched.
        expect(c.opticalDrive, p.id).toBe(true);
        expect(argv, p.id).toContain("if=none,id=toolscd");
        expect(argv, p.id).toContain("ide-cd,drive=toolscd,bus=ide.1,unit=0");
      }
    }
    // Windows guests (the whole point) must carry it.
    const win2k = derived.find((p) => p.id === "windows2000-boot");
    expect((win2k?.config as { opticalDrive?: boolean } | undefined)?.opticalDrive).toBe(true);
    expect(win2k?.description).toContain("curated");
    expect(win2k?.description).toContain("guest tools");
  });

  test("multi-engine ids exist (the gallery grouping has something to group)", () => {
    const qemuIds = new Set(QEMU_PROFILES.map((p) => p.id));
    const shared = V86_PROFILES.filter((p) => qemuIds.has(p.id));
    expect(shared.length).toBeGreaterThan(10);
  });
});
