import { expect, test } from "bun:test";
import { isRemote, volumesOf } from "./mounts.ts";

test("the volumes are what holds files, by the names they really have", () => {
  const mounts = [
    "/dev/nvme0n1p2 / ext4 rw,relatime 0 0",
    "proc /proc proc rw 0 0",
    "tmpfs /tmp tmpfs rw 0 0",
    "/dev/sdb1 /media/eric/My\\040Stick vfat rw 0 0",
    "server:/data /mnt/data nfs4 rw 0 0",
    "/dev/sdb1 /media/eric/My\\040Stick vfat rw 0 0",
    "yore-neighbors /home/eric/Neighbors fuse.yore-neighbors rw 0 0",
    "/dev/loop1 /snap/core/1 squashfs ro 0 0",
    "systemd-1 /mnt/later autofs rw 0 0",
    "",
  ].join("\n");
  expect(volumesOf(mounts)).toEqual(["/", "/tmp", "/media/eric/My Stick", "/mnt/data"]);
});

test("what is mounted from another computer is known by its kind", () => {
  const mounts = [
    "/dev/nvme0n1p2 / ext4 rw 0 0",
    "server:/data /mnt/data nfs4 rw 0 0",
    "/dev/sdb1 /mnt/data/here vfat rw 0 0",
    "//nas/games /mnt/My\\040Games cifs rw 0 0",
    "yore-neighbors /run/user/7/yore/neighbors fuse.yore-neighbors rw 0 0",
    "nas: /home/ann/nas fuse.sshfs rw 0 0",
    "/dev/sdc1 /media/ann/OLD fuseblk rw 0 0",
    "vault /home/ann/vault fuse.gocryptfs rw 0 0",
  ].join("\n");
  for (const path of [
    "/mnt/data/x",
    "/mnt/My Games/Keen",
    "/run/user/7/yore/neighbors/ann/Shared",
    "/home/ann/nas",
  ])
    expect([path, isRemote(path, mounts)]).toEqual([path, true]);
  for (const path of [
    "/home/ann/x",
    "/mnt/database",
    "/mnt/data/here/x",
    "/media/ann/OLD/x",
    "/home/ann/vault/x",
  ])
    expect([path, isRemote(path, mounts)]).toEqual([path, false]);
});
