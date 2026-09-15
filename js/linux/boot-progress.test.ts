import { describe, expect, test } from "bun:test";
import { isHostEngineLog, lastGuestStatusLine, presentLinuxBootProgress } from "./boot-progress.ts";

describe("Linux boot progress presentation", () => {
  test("keeps install and restore work visibly distinct", () => {
    expect(presentLinuxBootProgress({ stage: "installing", mode: "nommu" })).toMatchObject({
      title: "Linux — NOMMU",
      text: "Starting the installed system…",
    });
    expect(
      presentLinuxBootProgress({ stage: "restoring", mode: "mmu", installed: true }),
    ).toMatchObject({
      title: "Linux — MMU",
      text: "Restoring the installed system disk…",
    });
  });

  test("shows real durable-write byte progress", () => {
    expect(
      presentLinuxBootProgress({
        stage: "saving",
        mode: "nommu",
        written: 8 * 1048576,
        total: 32 * 1048576,
      }),
    ).toEqual({
      title: "Linux — NOMMU",
      text: "Saving the Linux system… 8 MB / 32 MB",
      value: 8 * 1048576,
      max: 32 * 1048576,
    });
  });

  test("shows real preseeded-baseline materialization progress", () => {
    expect(
      presentLinuxBootProgress({
        stage: "restoring",
        mode: "nommu",
        installed: false,
        written: 16 * 1048576,
        total: 64 * 1048576,
      }),
    ).toEqual({
      title: "Linux — NOMMU",
      text: "Creating the Linux system disk… 16 MB / 64 MB",
      value: 16 * 1048576,
      max: 64 * 1048576,
    });
  });

  test("shows real first-boot export byte progress", () => {
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        written: 10 * 1048576,
        total: 40 * 1048576,
      }),
    ).toEqual({
      title: "Linux — NOMMU",
      text: "Copying boot files… 10 MB / 40 MB",
      value: 10 * 1048576,
      max: 40 * 1048576,
    });
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        written: 7 * 1048576,
        total: 50 * 1048576,
        file: "initramfs.cpio.gz",
        copying: true,
      }),
    ).toMatchObject({
      text: "Copying initramfs.cpio.gz… 7 MB / 50 MB",
    });
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        written: 7 * 1048576,
        total: 50 * 1048576,
        copying: false,
      }),
    ).toMatchObject({
      text: "Starting userspace…",
    });
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        written: 7 * 1048576,
        total: 50 * 1048576,
        copying: false,
        detail: "yore: copying seed store (this may take a while)…",
      }),
    ).toMatchObject({
      text: "Copied 7 MB. yore: copying seed store (this may take a while)…",
    });
  });

  test("surfaces the last guest line while first boot has no export bytes yet", () => {
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        detail: "Run /init as init process",
      }),
    ).toMatchObject({
      text: "Starting Linux… Run /init as init process",
    });
    expect(lastGuestStatusLine("\x1b[32mok\x1b[0m\n[    2.1] Mounted /nix\n")).toBe(
      "[    2.1] Mounted /nix",
    );
    expect(isHostEngineLog("[wayland] host idle-wake armed: raised_irqs[0] @0x7ed6d008")).toBe(
      true,
    );
    expect(
      lastGuestStatusLine("[wayland] host idle-wake armed: raised_irqs[0] @0x7ed6d008"),
    ).toBeNull();
    expect(
      presentLinuxBootProgress({
        stage: "installing",
        mode: "nommu",
        written: 7 * 1048576,
        total: 50 * 1048576,
        copying: false,
        detail: "Run /init as init process",
      }),
    ).toMatchObject({
      text: "Starting Linux… Run /init as init process",
    });
  });

  test("marks ready and error states as finished", () => {
    expect(presentLinuxBootProgress({ stage: "ready", mode: "nommu" })).toMatchObject({
      text: "NOMMU Linux is ready.",
      finished: true,
    });
    expect(
      presentLinuxBootProgress({ stage: "error", mode: "nommu", message: "quota full" }),
    ).toMatchObject({
      text: "Linux startup needs attention: quota full",
      finished: true,
      failed: true,
    });
  });
});
