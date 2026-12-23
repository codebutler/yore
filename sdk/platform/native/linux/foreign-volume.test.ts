import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createForeignVolumes,
  isForeignDevice,
  mountAt,
  mountsOf,
  type BlockDevices,
  type FolderKeys,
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
  "/sys/devices/virtual/block/dm-2/dm/uuid": "VERACRYPT-1-veracrypt1",
  "/sys/devices/virtual/block/dm-3/dm/uuid": "",
  "/sys/devices/virtual/block/dm-4/dm/uuid": "part1-mpath-3600",
  "/sys/devices/pci/card/mmcblk0/removable": "1",
};
const FOLDERS: Record<string, string> = {
  sdb1: "/sys/devices/pci/ata1/sdb/sdb1",
  sdc1: "/sys/devices/pci/usb2/sdc/sdc1",
  secret: "/sys/devices/virtual/block/dm-0",
  "dm-0": "/sys/devices/virtual/block/dm-0",
  "dm-1": "/sys/devices/virtual/block/dm-1",
  "dm-2": "/sys/devices/virtual/block/dm-2",
  "dm-3": "/sys/devices/virtual/block/dm-3",
  "dm-4": "/sys/devices/virtual/block/dm-4",
  "dm-5": "/sys/devices/virtual/block/dm-5",
  mmcblk0p1: "/sys/devices/pci/card/mmcblk0/mmcblk0p1",
};
const plain: FolderKeys = { encrypted: () => false, keyOf: () => null };
const STORE = "/home/ann/.local/share/yore/History";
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
  const foreign = createForeignVolumes("/home/ann", STORE, devices, () => MOUNTS, plain);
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

test("only a mapping that is known to encrypt nothing is a plain disk", () => {
  // VeraCrypt's, its earlier versions' without a name, and one that says nothing.
  for (const name of ["dm-2", "dm-3", "dm-5"]) expect(isForeignDevice(name, devices)).toBe(true);
  expect(isForeignDevice("dm-4", devices)).toBe(false);
});

test("a home that is reached by a link is on its own volume", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-home-")));
  try {
    await mkdir(join(root, "var/ann"), { recursive: true });
    await symlink("var", join(root, "home"));
    const mounts = `/dev/nvme0n1p2 / btrfs rw 0 0\n/dev/mapper/secret ${root}/var btrfs rw 0 0\n`;
    const foreign = createForeignVolumes(
      join(root, "home/ann"),
      root,
      devices,
      () => mounts,
      plain,
    );
    expect(foreign(join(root, "var/ann/a.txt"))).toBe(false);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a folder with another key than the versions have, or one nobody can tell, is not Yore's", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-keys-")));
  try {
    const mounts = "/dev/nvme0n1p2 / ext4 rw 0 0\n";
    /** By folder: its key, or null for one that cannot be read. */
    const foreign = (keys: Record<string, string | null>) => {
      const folderOf = (path: string) =>
        Object.keys(keys)
          .sort((a, b) => b.length - a.length)
          .find((folder) => `${path}/`.startsWith(`${root}${folder}/`));
      // (The store's own folder is not made before its first version.)
      return createForeignVolumes(root, `${root}/data/History`, devices, () => mounts, {
        encrypted: (path) => folderOf(path) !== undefined,
        keyOf: (path) => keys[folderOf(path) ?? ""] ?? null,
      });
    };
    await mkdir(join(root, "data"));
    const [note, vault] = [`${root}/note.txt`, `${root}/Vault/a.txt`];
    expect(foreign({ "/Vault": "2:aa" })(vault)).toBe(true);
    expect(foreign({ "/Vault": "2:aa" })(note)).toBe(false);
    expect(foreign({ "": "2:bb" })(note)).toBe(false);
    expect(foreign({ "": "2:bb", "/Vault": "2:aa" })(note)).toBe(false);
    expect(foreign({ "": "2:bb", "/Vault": "2:aa" })(vault)).toBe(true);
    expect(foreign({ "": "2:bb", "/Vault": null })(vault)).toBe(true);
    expect(foreign({ "": null })(note)).toBe(true);
  } finally {
    await rm(root, { recursive: true });
  }
});
