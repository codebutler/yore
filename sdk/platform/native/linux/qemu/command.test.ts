import { expect, test } from "bun:test";
import type { MachineSpec } from "../../../machine-host.ts";
import { qemuArguments, sandboxArguments, type MachineCommand } from "./command.ts";

const pc: MachineSpec = {
  id: "a",
  folder: "/home/me/.local/share/yore/apps/machines/vms/a",
  processor: "x86_64",
  age: "old",
  memory: 128 * 1024 * 1024,
  disk: {
    kind: "disk",
    image: "/home/me/.local/share/yore/apps/machines/one, two/disk.img",
    own: "/home/me/.local/share/yore/apps/machines/vms/a/disks/hda",
  },
  localTime: true,
  drive: true,
  network: { card: "pcnet", address: "02:00:00:00:00:01" },
  tablet: true,
  sound: true,
  helpers: false,
  saved: null,
};
const command: MachineCommand = {
  channels: { control: 3, monitor: 4, helper: 2 },
  network: 5,
};
/** The values given for one option. */
const given = (args: readonly string[], option: string) =>
  args.flatMap((each, i) => (each === option ? [args[i + 1]] : []));

test("a machine may start no program and gain no rights", () => {
  const [sandbox] = given(qemuArguments(pc, command), "-sandbox");
  for (const denied of ["elevateprivileges", "spawn", "resourcecontrol"])
    expect(sandbox).toContain(`${denied}=deny`);
});

test("it sees its own folder and the images it was given, and no more", () => {
  const args = sandboxArguments(pc, command);
  const seen = args.flatMap((each, i) =>
    each === "--bind" || each === "--ro-bind" ? [`${each} ${String(args[i + 1])}`] : [],
  );
  expect(seen).toEqual([
    "--ro-bind /usr",
    `--ro-bind ${String(pc.disk?.image)}`,
    `--bind ${pc.folder}`,
  ]);
  expect(args).toContain("--unshare-all");
  expect(args).not.toContain("--share-net");
  // Its own network is the computer's: only then.
  expect(sandboxArguments(pc, { ...command, network: "user" })).toContain("--share-net");
});

test("the computer's own processor runs it, but for systems that is too fast for", () => {
  expect(given(qemuArguments(pc, command), "-accel")).toEqual(["kvm", "tcg"]);
  expect(given(qemuArguments({ ...pc, age: "emulated" }, command), "-accel")).toEqual(["tcg"]);
});

test("a comma in a path does not end it", () => {
  const { own: _own, ...image } = pc.disk ?? { kind: "disk", image: "" };
  const drives = given(
    qemuArguments({ ...pc, disk: { ...image, kind: "disc" } }, command),
    "-drive",
  );
  expect(drives[0]).toContain("one,, two/disk.img,format=raw,readonly=on");
});

test("it waits for its window, and a saved one for all of its state", () => {
  const args = qemuArguments({ ...pc, saved: `${pc.folder}/snapshot` }, command);
  expect(args).toContain("-S");
  expect(given(args, "-incoming")).toEqual([`file:${pc.folder}/snapshot`]);
  expect(given(qemuArguments(pc, command), "-incoming")).toEqual([]);
});
