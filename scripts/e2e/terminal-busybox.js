// Run through the repository-pinned agent-browser in an initialized desktop.
/** @param {{onCheck?:(check:string)=>void}} [options] */
export async function verifyTerminalBusybox({ onCheck = () => {} } = {}) {
  const { openShSession } = await import("/sdk/lib/sh/internal/ash/sh-session.ts");
  const { writeBlob, readBlob } = await import("/sdk/system/files.ts");
  const enc = new TextEncoder();
  await writeBlob("/Home/Documents/busybox-test.txt", enc.encode("hello\nworld\n"));
  await writeBlob(
    "/Home/Documents/busybox-pager.txt",
    enc.encode(
      Array.from({ length: 80 }, (_, i) => "line " + String(i).padStart(2, "0")).join("\n") + "\n",
    ),
  );
  /** @type {string[]} */
  const checks = [];
  /** @param {number} ms */
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** @type {[string,typeof openShSession][]} */
  const shells = [["ash", openShSession]];
  for (const [name, open] of shells) {
    let output = "";
    const session = await open({ cwd: "/Home/Documents", winsize: { cols: 80, rows: 24 } });
    const decoder = new TextDecoder();
    session.onData((bytes) => {
      output += decoder.decode(bytes, { stream: true });
    });
    /** @param {string} command @param {number} [timeoutMs] */
    const run = async (command, timeoutMs = 15000) => {
      output = "";
      session.write(enc.encode(command + "; printf '\\n__BUSYBOX_DONE__\\n'\r"));
      const deadline = performance.now() + timeoutMs;
      while (!/\r?\n__BUSYBOX_DONE__\r?\n/.test(output)) {
        if (performance.now() > deadline) throw new Error(name + " timeout: " + output);
        await delay(30);
      }
      return output.replace(/\r/g, "");
    };
    /** @param {boolean} ok @param {string} label */
    const check = (ok, label) => {
      if (!ok) throw new Error(name + ": " + label + "\n" + output);
      const message = name + ": " + label;
      checks.push(message);
      onCheck(message);
    };
    try {
      await delay(300);
      check(
        (await run("find . -maxdepth 1 -name busybox-test.txt")).includes("./busybox-test.txt"),
        "find relative file",
      );
      check(
        (await run("busybox --list")).includes("gunzip"),
        "compiled applets exposed through busybox",
      );
      /** @type {readonly (readonly [string, string])[]} */
      const codecs = [
        ["gzip", "gunzip"],
        ["bzip2", "bunzip2"],
        ["lzop", "unlzop"],
      ];
      for (const [pack, unpack] of codecs) {
        check(
          (await run(pack + " -c busybox-test.txt | " + unpack + " -c")).includes("hello\nworld"),
          pack + " pipe round-trip",
        );
      }
      check(
        (
          await run("gzip -c busybox-test.txt > busybox-test.gz; gunzip -c < busybox-test.gz")
        ).includes("hello\nworld"),
        "decompress redirected stdin",
      );
      check(
        (await run("tar -cf busybox-test.tar busybox-test.txt; tar -tf busybox-test.tar")).includes(
          "busybox-test.txt\n",
        ),
        "tar create/list",
      );
      check(
        (await run("gzip -c busybox-test.tar | gunzip -c | tar -tf -")).includes(
          "busybox-test.txt\n",
        ),
        "compressed tar pipeline",
      );
      check(
        (await run("gzip -c busybox-test.tar > archive.tar.gz; tar -tzf archive.tar.gz")).includes(
          "busybox-test.txt\n",
        ),
        "tar reads gzip directly without fork",
      );
      check(
        (await run("find . -maxdepth 1 -name busybox-test.txt -mmin -5")).includes(
          "./busybox-test.txt\n",
        ),
        "find receives live modification timestamps",
      );
      check(
        (await run("busybox sync; fsync busybox-test.txt; printf 'sync=%s\\n' $? ")).includes(
          "sync=0",
        ),
        "sync reaches the live VFS commit barrier",
      );
      // Exercise real browser formatting with a small image; upstream writes
      // one FAT sector per syscall. The WASI tests use 64 MiB to verify standard
      // FAT32 cluster counts and blkid labels. Small FAT32 images probe as vfat
      // but their label must be checked at its FAT32 boot-sector offset.
      check(
        (
          await run(
            "truncate -s 4194304 fat.img; mkfs.vfat -n YORE_FAT fat.img; blkid fat.img",
            60000,
          )
        ).includes('TYPE="vfat"') &&
          new TextDecoder()
            .decode(await (await readBlob("/Home/Documents/fat.img")).slice(71, 82).arrayBuffer())
            .trim() === "YORE_FAT",
        "creates a FAT image with the requested boot-sector label",
      );
      check(
        (
          await run(
            "truncate -s 1048576 ext.img; mkfs.ext2 -F ext.img; tune2fs -L YORE_EXT ext.img; blkid ext.img",
            90000,
          )
        ).includes('LABEL="YORE_EXT"'),
        "creates and relabels an ext2 image",
      );
      check(
        (
          await run(
            "truncate -s 131072 minix.img; mkfs.minix minix.img; fsck.minix -f minix.img; printf 'fsck=%s\\n' $? ",
          )
        ).includes("fsck=0"),
        "creates and checks a Minix image",
      );
      check(
        (await run("printf 'one two\\nthree\\n' | xargs -I{} printf '<%s>\\n' '{}' ")).includes(
          "<one two>\n<three>\n",
        ),
        "xargs preserves arguments through a pipeline",
      );
      check(
        (await run("env GREETING=hello printenv GREETING")).includes("hello\n"),
        "env passes a modified environment to a child",
      );
      check(
        (
          await run(
            "mkdir -p busybox-env; printf 'from-files\\n' > busybox-env/GREETING; envdir busybox-env printenv GREETING",
          )
        ).includes("from-files\n"),
        "envdir loads environment files",
      );
      check(
        (await run("envdir busybox-env cat busybox-test.txt")).includes("hello\nworld\n"),
        "envdir restores cwd before running its child",
      );
      check(
        (await run("printf 'password\\n' | cryptpw -m md5 -S salt")).includes(
          "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n",
        ),
        "cryptpw hashes piped input",
      );
      check(
        (await run("find . -maxdepth 1 -name busybox-test.txt -exec cat '{}' +")).includes(
          "hello\nworld\n",
        ),
        "find executes a command with batched paths",
      );
      check(
        (
          await run(
            "printf 'moved\\n' > move-source.txt; mv move-source.txt move-destination.txt; cat move-destination.txt",
          )
        ).includes("moved\n"),
        "uutils mv renames through the live VFS",
      );
      check(
        (await run("busybox mv move-destination.txt move-final.txt; cat move-final.txt")).includes(
          "moved\n",
        ),
        "BusyBox mv renames through the live VFS",
      );
      check(
        (
          await run(
            "printf 'before\\n' > patch-test.txt; printf '%s\\n' '--- patch-test.txt' '+++ patch-test.txt' '@@ -1 +1 @@' '-before' '+after' | patch -p0; cat patch-test.txt",
          )
        ).includes("after\n"),
        "patch replaces the original file",
      );
      check((await run("printf '6 * 7\\n' | bc")).includes("42\n"), "calculator pipeline");
      check((await run("stat -c '%s' busybox-test.txt")).includes("12\n"), "stat size");
      check(
        (await run("diff busybox-test.txt busybox-test.txt; printf 'diff=%s\\n' $? ")).includes(
          "diff=0",
        ),
        "diff equal files",
      );
      check(
        (await run("printf 'tty-write\\n' > /dev/tty")).includes("tty-write\n"),
        "shell /dev/tty redirect",
      );
      check(
        (await run("busybox printf 'external-tty\\n' > /dev/tty")).includes("external-tty\n"),
        "external /dev/tty redirect",
      );
      check(
        (
          await run(
            "value=$(printf 'capture-tty\\n' > /dev/tty); printf 'capture=[%s]\\n' \"$value\"",
          )
        ).includes("capture=[]"),
        "terminal output bypasses command substitution",
      );
      check(
        output.includes("capture-tty\r\n") || output.includes("capture-tty\n"),
        "captured child inherits terminal",
      );
      check(
        (
          await run("busybox printf 'file-wins\\n' > /dev/tty > tty-order.txt; cat tty-order.txt")
        ).includes("file-wins\n"),
        "later file redirect wins over terminal",
      );
      for (const command of [
        "less busybox-pager.txt",
        "cat busybox-pager.txt | less",
        "less < busybox-pager.txt",
        "more busybox-pager.txt",
      ]) {
        output = "";
        session.write(enc.encode(command + "\r"));
        await delay(1000);
        check(output.includes("line 00"), command + " displays data");
        session.write(enc.encode("q"));
        await delay(300);
        check(
          (await run("printf 'pager-ok\\n'")).includes("pager-ok\n"),
          command + " quits on terminal q",
        );
      }
    } finally {
      session.kill();
    }
  }
  return checks;
}
