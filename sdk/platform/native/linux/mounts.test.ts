import { expect, test } from "bun:test";
import { volumesOf } from "./mounts.ts";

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
