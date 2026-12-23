// The command line of a machine: QEMU, in a sandbox that shows it the system's
// programs and this machine's files, and nothing else of the user's.
import type { MachineSpec } from "../../../machine-host.ts";

/** The channels between Yore and one QEMU: one end of a socket pair each, so
 *  that no other program can find them. */
export const CHANNELS = ["control", "monitor", "helper"] as const;
export type Channel = (typeof CHANNELS)[number];

export interface MachineCommand {
  /** The numbers the machine's ends of `CHANNELS` have in QEMU. */
  readonly channels: Readonly<Record<Channel, number>>;
  /** Its network: an open TAP device; "user" for QEMU's own, which needs the
   *  computer's; null for none. */
  readonly network: number | "user" | null;
}

const MB = 1024 * 1024;

/** QEMU reads a comma as the end of a value; doubled it is one. */
const value = (path: string) => path.replaceAll(",", ",,");

/** How QEMU emulates each processor's computer. */
function board({ processor, age, sound, tablet }: MachineSpec): string[] {
  if (processor === "x86_64")
    return [
      ...["-machine", `pc${sound ? ",pcspk-audiodev=sound" : ""}`],
      // "max" is the computer's own processor under KVM.
      ...["-cpu", age === "modern" ? "max" : "qemu64"],
      ...["-vga", "std"],
      ...(tablet ? ["-usb", "-device", "usb-tablet"] : []),
      ...(sound ? ["-device", "AC97,audiodev=sound"] : []),
    ];
  return [
    ...["-machine", processor === "aarch64" ? "virt,gic-version=max" : "virt"],
    ...["-cpu", "max"],
    ...["-device", "virtio-gpu-pci"],
    ...["-device", "virtio-keyboard-pci"],
    ...["-device", tablet ? "virtio-tablet-pci" : "virtio-mouse-pci"],
  ];
}

function disk({ disk: held, kernel, processor }: MachineSpec): string[] {
  if (!held) return [];
  const file = held.own
    ? `file=${value(held.own)},format=qcow2`
    : `file=${value(held.image)},format=raw,readonly=on`;
  if (held.kind === "floppy") return ["-drive", `${file},if=floppy`, "-boot", "a"];
  if (held.kind === "disc") return ["-drive", `${file},if=ide,media=cdrom`, "-boot", "d"];
  // A kernel of ours has the faster disk's driver; an installed system may not.
  return kernel || processor !== "x86_64"
    ? ["-drive", `${file},if=virtio`]
    : ["-drive", `${file},if=ide,media=disk`, "-boot", "c"];
}

/** Where discs go while the machine runs. */
export const DRIVE = "discs";

export function qemuArguments(spec: MachineSpec, { channels, network }: MachineCommand): string[] {
  const channel = (name: Channel) => ["-chardev", `socket,id=${name},fd=${String(channels[name])}`];
  return [
    "-nodefaults",
    "-no-user-config",
    ...["-name", "yore-machine"],
    // No program of its own, no more rights than it has.
    "-sandbox",
    "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
    ...(spec.age === "emulated" ? [] : ["-accel", "kvm"]),
    ...["-accel", "tcg"],
    ...["-m", `${String(Math.max(1, Math.round(spec.memory / MB)))}M`],
    ...["-rtc", `base=${spec.localTime ? "localtime" : "utc"}`],
    ...(spec.sound
      ? ["-audiodev", "dbus,id=sound,out.frequency=48000,out.channels=2,out.format=s16"]
      : []),
    ...["-display", `dbus,p2p=on${spec.sound ? ",audiodev=sound" : ""}`],
    ...board(spec),
    ...disk(spec),
    ...(spec.drive
      ? [
          ...["-drive", `if=none,id=${DRIVE}-empty`],
          ...["-device", `ide-cd,id=${DRIVE},drive=${DRIVE}-empty,bus=ide.1,unit=0`],
        ]
      : []),
    ...(spec.kernel
      ? [
          ...["-kernel", spec.kernel.file],
          ...(spec.kernel.initial ? ["-initrd", spec.kernel.initial] : []),
          ...(spec.kernel.commandLine ? ["-append", spec.kernel.commandLine] : []),
        ]
      : []),
    ...(spec.network && network !== null
      ? [
          "-netdev",
          network === "user" ? "user,id=net" : `tap,id=net,fd=${String(network)}`,
          "-device",
          `${spec.network.card === "pcnet" ? "pcnet" : "virtio-net-pci"},netdev=net,mac=${spec.network.address}`,
        ]
      : []),
    ...(spec.helpers
      ? [
          ...["-device", "virtio-serial-pci"],
          ...channel("helper"),
          ...["-device", "virtserialport,chardev=helper,name=org.qemu.guest_agent.0"],
          ...["-chardev", "qemu-vdagent,id=text,name=vdagent,clipboard=on"],
          ...["-device", "virtserialport,chardev=text,name=com.redhat.spice.0"],
        ]
      : []),
    ...channel("control"),
    ...["-mon", "chardev=control,mode=control"],
    ...channel("monitor"),
    ...["-mon", "chardev=monitor,mode=readline"],
    // It waits for the window, and a saved one until all of it is read.
    "-S",
    ...(spec.saved ? ["-incoming", `file:${spec.saved}`] : []),
  ];
}

/** Where a machine's QEMU keeps the keys of its D-Bus. */
export const keysFolder = (spec: MachineSpec) => `${spec.folder}/keys`;

/** The sandbox around it (bubblewrap): programs and libraries to read, this
 *  machine's folder to write, no network but the one that is handed over. */
export function sandboxArguments(spec: MachineSpec, { network }: MachineCommand): string[] {
  const files = [spec.disk?.image, spec.kernel?.file, spec.kernel?.initial].filter(
    (file) => file !== undefined && !file.startsWith(`${spec.folder}/`),
  ) as string[];
  return [
    "--unshare-all",
    ...(network === "user" ? ["--share-net"] : []),
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    ...["--setenv", "G_DBUS_COOKIE_SHA1_KEYRING_DIR", keysFolder(spec)],
    ...["--ro-bind", "/usr", "/usr"],
    ...["--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64"],
    ...["--symlink", "usr/bin", "/bin"],
    ...["--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache"],
    // QEMU's own network asks the computer's name servers.
    ...(network === "user" ? ["--ro-bind-try", "/etc/resolv.conf", "/etc/resolv.conf"] : []),
    ...["--proc", "/proc", "--dev", "/dev"],
    ...["--dev-bind-try", "/dev/kvm", "/dev/kvm"],
    ...["--tmpfs", "/tmp"],
    ...files.flatMap((file) => ["--ro-bind", file, file]),
    ...["--bind", spec.folder, spec.folder],
    ...["--chdir", "/tmp"],
  ];
}
