import { describe, expect, test } from "bun:test";
import { presentLinuxBootProgress } from "./boot-progress.ts";

describe("Linux boot progress presentation", () => {
  test("keeps install and restore work visibly distinct", () => {
    expect(presentLinuxBootProgress({ stage: "installing", mode: "nommu" })).toMatchObject({
      title: "Linux — NOMMU",
      text: "Installing Linux… This can take several minutes.",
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
