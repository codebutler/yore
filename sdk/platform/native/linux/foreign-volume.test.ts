import { expect, test } from "bun:test";
import {
  createForeignVolumes,
  isForeignDevice,
  mountAt,
  mountsOf,
  type BlockDevices,
} from "./foreign-volume.ts";

const MOUNTS = `/dev/nvme0n1p2 / btrfs rw 0 0
/dev/nvme0n1p2 /home btrfs rw 0 0
tmpfs /tmp tmpfs rw 0 0
/dev/sdb1 /mnt/data ext4 rw 0 0
/dev/sdc1 /run/media/ann/My\\040Stick vfat rw 0 0
/dev/mapper/secret /mnt/secret ext4 rw 0 0
nas:/share /mnt/nas nfs4 rw 0 0
gocryptfs /home/ann/Vault fuse.gocryptfs rw 0 0
`;

const FILES: Record<string, string> = {
  "/sys/devices/pci/ata1/sdb/removable": "0",
  "/sys/devices/pci/usb2/sdc/removable": "0",
  "/sys/devices/virtual/block/dm-0/dm/uuid": "CRYPT-LUKS2-1",
  "/sys/devices/virtual/block/dm-1/dm/uuid": "LVM-1",
  "/sys/devices/pci/card/mmcblk0/removable": "1",
};
const FOLDERS: Record<string, string> = {
  sdb1: "/sys/devices/pci/ata1/sdb/sdb1",
  sdc1: "/sys/devices/pci/usb2/sdc/sdc1",
  secret: "/sys/devices/virtual/block/dm-0",
  "dm-0": "/sys/devices/virtual/block/dm-0",
  "dm-1": "/sys/devices/virtual/block/dm-1",
  mmcblk0p1: "/sys/devices/pci/card/mmcblk0/mmcblk0p1",
};
const devices: BlockDevices = {
  folder: (name) => FOLDERS[name] ?? null,
  read: (file) => FILES[file] ?? null,
  list: (folder) => (folder === "/sys/devices/virtual/block/dm-1/slaves" ? ["dm-0"] : []),
};

test("the mount of a path is the innermost, and a name's spaces are read", () => {
  const mounts = mountsOf(MOUNTS);
  expect(mountAt(mounts, "/home/ann/a.txt")?.top).toBe("/home");
  expect(mountAt(mounts, "/homework")?.top).toBe("/");
  expect(mountAt(mounts, "/run/media/ann/My Stick/a")?.source).toBe("/dev/sdc1");
});

test("the home's volume and a fixed disk are Yore's to keep versions of; others are not", () => {
  const foreign = createForeignVolumes("/home/ann", devices, () => MOUNTS);
  expect(foreign("/home/ann/a.txt")).toBe(false);
  expect(foreign("/etc/hosts")).toBe(false);
  expect(foreign("/mnt/data/a.txt")).toBe(false);
  expect(foreign("/run/media/ann/My Stick/a.txt")).toBe(true);
  expect(foreign("/mnt/secret/a.txt")).toBe(true);
  expect(foreign("/mnt/nas/a.txt")).toBe(true);
  expect(foreign("/home/ann/Vault/a.txt")).toBe(true);
  expect(foreign("/tmp/a.txt")).toBe(true);
});

test("a volume on an encrypted one is encrypted, and a card can be taken out", () => {
  expect(isForeignDevice("dm-1", devices)).toBe(true);
  expect(isForeignDevice("mmcblk0p1", devices)).toBe(true);
  expect(isForeignDevice("unknown", devices)).toBe(true);
});
