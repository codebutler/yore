// The start-up picture's switch (start-up/yore-start-up) and the way from it to
// the login screen (start-up/hand-over), over a tree that has a computer's files
// and programs that do as they are told. Whatever goes wrong, the computer still
// starts and somebody can still log in.
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LOG_ON_HEIGHT } from "../../../shell/platforms/log-on-screen.ts";

const START_UP = join(import.meta.dir, "start-up");
const SHELLS = [["bash", "--posix"], ["dash"]].filter(([shell = ""]) => Bun.which(shell) !== null);
if (!SHELLS.length) SHELLS.push(["/bin/sh"]);
const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

function folder() {
  const root = mkdtempSync(join(tmpdir(), "yore-start-up-"));
  made.push(root);
  const put = (path: string, text: string, mode = 0o644) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    chmodSync(join(root, path), mode);
  };
  return {
    root,
    put,
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    has: (path: string) => existsSync(join(root, path)),
  };
}

const STOPS = "usr/lib/systemd/system/plymouth-start.service\n";
const PICTURE = `usr/bin/plymouthd\nusr/share/plymouth/themes/yore/yore.script\n${STOPS}`;
const PLAIN = "init\n";
const ENTRY = "title Arch\nsort-key arch\ninitrd /linux.img\noptions root=/dev/a rw quiet\n";
const CONF = "etc/mkinitcpio.conf.d/zz-yore-start-up.conf";
const HOOKS = ["install", "hooks"].map((kind) => `etc/initcpio/${kind}/yore-start-up`);
const TEXT_ENTRY = "boot/loader/entries/-yore-text-arch.conf";
const MENU = "boot/grub/grub.cfg";
const LINUX = (name: string, words: string) =>
  `menuentry '${name}' --class arch 'gnulinux-${name}' {\n\tlinux\t/vmlinuz root=/dev/a rw ${words}\n\tinitrd\t/linux.img\n}\n`;

/** `flock` where there is none, over the same descriptor. */
const FLOCK = `#!/usr/bin/perl
use Fcntl ":flock";
my $now = $ARGV[0] eq "-n" ? (shift, LOCK_NB)[1] : 0;
open(my $file, ">&=", $ARGV[0]) or exit 2;
exit(flock($file, LOCK_EX | $now) ? 0 : 1);
`;

const GRUB_LINUX = (root: string) => `#!/bin/sh
. "${root}/etc/default/grub"
cat <<END
${LINUX("Arch", "$GRUB_CMDLINE_LINUX_DEFAULT")}END
`;

/** An image is the list of what is in it. */
function computer(shell: readonly string[], boot: "systemd-boot" | "GRUB" | null = "systemd-boot") {
  const { root, put, ...rest } = folder();
  const lib = join(root, "usr/lib/yore/start-up");
  mkdirSync(lib, { recursive: true });
  for (const name of [
    "hand-over",
    "disk-check",
    "grub",
    "mkinitcpio.conf",
    "plymouth-quit.conf",
    "plymouth-quit-wait.conf",
    "initcpio-install",
    "initcpio-hook",
  ])
    cpSync(join(START_UP, name), join(lib, name));
  for (const name of ["yore", "yore-1.5", "yore-dark-2"])
    put(`usr/share/plymouth/themes/${name}/${name}.plymouth`, "theme");
  put("usr/share/plymouth/themes/yore/yore.script", "script");
  put("usr/lib/initcpio/install/plymouth", "hook");
  put(
    "usr/lib/systemd/system/plymouth-start.service",
    "[Unit]\nConditionKernelCommandLine=!plymouth.enable=0\n",
  );
  put("usr/lib/plymouth/script.so", "");
  put("proc/cmdline", "root=/dev/a rw quiet");
  put("boot/linux.img", PLAIN);
  put(
    "etc/mkinitcpio.d/linux.preset",
    `ALL_kver=7.1\nPRESETS=('default')\ndefault_image="${root}/boot/linux.img"\ndefault_options="-S autodetect"\n`,
  );
  if (boot === "systemd-boot") put("boot/loader/entries/arch.conf", ENTRY);
  if (boot === "GRUB") {
    put(MENU, LINUX("Arch", "loglevel=4 quiet"));
    put("etc/grub.d/10_linux", GRUB_LINUX(root), 0o755);
    put("etc/default/grub", 'A=1\nGRUB_CMDLINE_LINUX_DEFAULT="loglevel=4 quiet"\nB=2\n');
  }
  put(
    "bin/mkinitcpio",
    `#!/bin/bash
. "$2"
echo "\${yore_options[*]} \${yore_kver:-$ALL_kver}" >> "${root}/built"
[ ! -e "${root}/fails" ] || ! grep -qx "$(wc -l < "${root}/built" | tr -d ' ')" "${root}/fails" || { echo "==> ERROR: no"; exit 1; }
printf '${PLAIN.trim()}\\n' > "$yore_image"
[ ! -e "${root}/${CONF}" ] || printf '${PICTURE.replaceAll("\n", "\\n")}' >> "$yore_image"
`,
    0o755,
  );
  put("bin/lsinitcpio", '#!/bin/sh\ncat "$2"\n', 0o755);
  put("bin/systemctl", `#!/bin/sh\necho "$@" >> "${root}/systemctl"\n`, 0o755);
  put("bin/sync", "#!/bin/sh\n", 0o755);
  put(
    "bin/grub-mkconfig",
    `#!/bin/sh\ncat >/dev/null\nfor part in "${root}"/etc/grub.d/*; do sh "$part"; done > "$2"\n`,
    0o755,
  );
  if (!Bun.which("flock")) put("bin/flock", FLOCK, 0o755);
  const env = { PATH: `${root}/bin:/usr/bin:/bin`, YORE_START_UP_ROOT: root, TMPDIR: root };
  return {
    root,
    put,
    env,
    ...rest,
    run: (args: string, answer = "") => {
      const done = spawnSync(
        shell[0] ?? "",
        [...shell.slice(1), join(START_UP, "yore-start-up"), ...args.split(" ")],
        {
          encoding: "utf8",
          timeout: 15_000,
          input: answer,
          env,
        },
      );
      return { said: done.stdout.trim(), why: done.stderr.trim(), status: done.status };
    },
    /** Everything there but the notes of the programs. */
    files: () =>
      [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })]
        .filter((path) => !/^(built|fails|systemctl|run\/.*|order)$/.test(path))
        .sort()
        .map((path) => `${path}: ${readFileSync(join(root, path), "utf8")}`),
  };
}

describe.each(SHELLS.map((shell) => [shell.join(" "), shell] as const))("%s", (_name, shell) => {
  test("on makes the way back first, and off leaves nothing behind", () => {
    const { run, files, read, put } = computer(shell);
    put("etc/plymouth/plymouthd.conf", "[Daemon]\nTheme=mine\n");
    const before = files();
    expect(run("on").status).toBe(0);
    expect(read("built")).toBe("-S autodetect 7.1\n");
    expect(read("boot/linux.img")).toBe(PLAIN + PICTURE);
    expect(read(TEXT_ENTRY).split("\n").slice(1).join("\n")).toBe(
      "title Arch (start as text)\ninitrd /linux.img\noptions root=/dev/a rw\noptions plymouth.enable=0\n",
    );
    expect(read("boot/loader/entries/arch.conf")).toBe(ENTRY);
    expect(read("etc/plymouth/plymouthd.conf")).toContain("Theme=yore\n");
    expect(run("status").said).toContain("on\n");
    for (const hook of HOOKS) expect(read(hook)).toContain("Yore's start-up picture");
    expect(run("off").status).toBe(0);
    expect(files()).toEqual(before);
    expect(run("status").said).toBe("off");
  });

  test("what fails is taken back, and the entry stays as long as the picture does", () => {
    const { run, files, put, read, has } = computer(shell);
    const before = files();
    put("fails", "1\n");
    expect(run("on").status).toBe(1);
    expect(files()).toEqual(before);
    put("fails", "");
    expect(run("on").status).toBe(0);
    put("built", "");
    put("fails", "1\n");
    expect(run("off").status).toBe(1);
    expect([read("boot/linux.img"), has(TEXT_ENTRY)]).toEqual([PLAIN + PICTURE, true]);
    expect(run("status").said).toContain("not turned off to the end");
    put("fails", "");
    expect(run("off").status).toBe(0);
    expect(files()).toEqual(before);
  });

  test("where there would be no way back, or something is somebody's, nothing is changed", () => {
    const none = computer(shell, null);
    const before = none.files();
    expect(none.run("on").why).toContain("no boot menu is known here");
    expect(none.files()).toEqual(before);
    expect(none.run("on --without-entry").status).toBe(0);

    const refuses = (change: (root: ReturnType<typeof computer>) => void, why: string) => {
      const one = computer(shell);
      change(one);
      const there = one.files();
      const { status, why: said } = one.run("on");
      expect(status).toBe(1);
      expect(said).toContain(why);
      expect(one.files()).toEqual(there);
    };
    for (const path of [CONF, "etc/systemd/system/plymouth-quit.service.d/yore.conf"])
      refuses(({ put }) => {
        put(path, "mine\n");
      }, "is not Yore's");
    refuses(({ put }) => {
      put("etc/mkinitcpio.d/linux.preset", "PRESETS=('default')\ndefault_uki=/efi/a.efi\n");
    }, "one file of kernel and image");
    refuses(({ root }) => {
      rmSync(join(root, "usr/lib/plymouth/script.so"));
    }, "plymouth is not installed");
  });

  test("the picture is as the login screen was last shown", () => {
    const { run, put, read } = computer(shell);
    put("var/lib/yore-greeter/shown", "1.5 light\n");
    expect(run("on").status).toBe(0);
    expect(read("etc/plymouth/plymouthd.conf")).toContain("Theme=yore-1.5\n");
    put("var/lib/yore-greeter/shown", "2 dark\n");
    expect(run("status").said).toContain("another size or colour");
    expect(run("on").status).toBe(0);
    expect(read("etc/plymouth/plymouthd.conf")).toContain("Theme=yore-dark-2\n");
    put("var/lib/yore-greeter/shown", "../../x $(id)\n");
    expect(run("on").status).toBe(0);
    expect(read("etc/plymouth/plymouthd.conf")).toContain("Theme=yore\n");
  });

  test("a look that fails, or a /boot that is not mounted, takes nothing away", () => {
    const { run, put, read, files, root } = computer(shell);
    expect(run("on").status).toBe(0);
    const there = files();
    put("etc/fstab", "/dev/a / ext4\n/dev/b /boot vfat\n");
    for (const mounts of ["", "systemd-1 /boot autofs\n"]) {
      put("proc/mounts", mounts);
      for (const what of ["on", "off", "status", "line on"]) {
        const { status, why } = run(what);
        expect([what, status]).toEqual([what, 1]);
        expect(why).toContain("/boot is not mounted");
      }
    }
    put("proc/mounts", "systemd-1 /boot autofs\n/dev/b /boot vfat\n");
    // An image that is not there, with nothing in fstab, is the same.
    rmSync(join(root, "etc/fstab"));
    rmSync(join(root, "proc/mounts"));
    rmSync(join(root, "boot/linux.img"));
    expect(run("off").why).toContain("is /boot mounted?");
    put("boot/linux.img", PLAIN + PICTURE);
    expect(files()).toEqual(there);
    // A program that fails, one that finds nothing, and none.
    for (const looks of ["exit 1", "exit 0", null]) {
      if (looks) put("bin/lsinitcpio", `#!/bin/sh\n${looks}\n`, 0o755);
      else rmSync(join(root, "bin/lsinitcpio"));
      expect(run("off").status).toBe(1);
      expect(read(TEXT_ENTRY)).toContain("plymouth.enable=0");
      expect(run("status").said).toStartWith("on\n");
    }
  });

  test("an image with the picture is known, whatever else is gone", () => {
    const { run, put, read } = computer(shell);
    put("boot/linux.img", PLAIN + PICTURE);
    expect(run("status").said).toContain("it should not: yore-start-up off");
    expect(run("off").status).toBe(0);
    expect(read("boot/linux.img")).toBe(PLAIN);
  });

  test("two at once: the second waits, and the way back is there after both", async () => {
    const { root, put, read, env } = computer(shell);
    // One that takes its time, and says when it began.
    put(
      "bin/mkinitcpio",
      `#!/bin/bash
echo began >> "${root}/order"
sleep 0.5
. "$2"
printf '${PLAIN.trim()}\\n${PICTURE.replaceAll("\n", "\\n")}' > "$yore_image"
echo ended >> "${root}/order"
`,
      0o755,
    );
    const starts = () => {
      const args = [...shell.slice(1), join(START_UP, "yore-start-up"), "on"];
      return new Promise((resolve) => spawn(shell[0] ?? "", args, { env }).on("exit", resolve));
    };
    const first = starts();
    while (!existsSync(join(root, "order"))) await Bun.sleep(5);
    expect(await Promise.all([first, starts()])).toEqual([0, 0]);
    expect(read("order")).toBe("began\nended\nbegan\nended\n");
    expect(read("boot/linux.img")).toBe(PLAIN + PICTURE);
    expect(read(TEXT_ENTRY)).toContain("plymouth.enable=0");
  });

  test("the way back is on the disk before the image changes", () => {
    const { root, put, read, run } = computer(shell);
    put("bin/sync", `#!/bin/sh\necho sync >> "${root}/order"\n`, 0o755);
    put(
      "bin/mv",
      `#!/bin/sh\nfor to; do :; done\necho "\${to#"${root}/"}" >> "${root}/order"\nexec /bin/mv "$@"\n`,
      0o755,
    );
    expect(run("on").status).toBe(0);
    const order = read("order").trim().split("\n");
    const [entry, image] = [order.indexOf(TEXT_ENTRY), order.indexOf("boot/linux.img")];
    expect([order[entry - 1], order[entry + 1], order[image - 1]]).toEqual([
      "sync",
      "sync",
      "sync",
    ]);
    expect(entry).toBeLessThan(image);
  });

  test("one that is stopped while it writes the image leaves nothing in /boot", async () => {
    const { root, put, env, files } = computer(shell);
    const before = files();
    // The image is there by half, and then it takes its time.
    put(
      "bin/cp",
      `#!/bin/sh\ncase $2 in *linux.img.yore-new) echo half > "$2"; echo x > "${root}/order"; sleep 3 ;; *) exec /bin/cp "$@" ;; esac\n`,
      0o755,
    );
    const args = [...shell.slice(1), join(START_UP, "yore-start-up"), "on"];
    const run = spawn(shell[0] ?? "", args, { env });
    const ended = new Promise((resolve) => run.on("exit", resolve));
    while (!existsSync(join(root, "order"))) await Bun.sleep(5);
    run.kill("SIGTERM");
    expect(await ended).toBe(1);
    rmSync(join(root, "bin/cp"));
    expect(files()).toEqual(before);
  });

  test("what a power cut left in /boot goes before the next one asks for room", () => {
    const { run, put, has } = computer(shell);
    put("boot/linux.img.yore-new", "half");
    expect([run("on").status, has("boot/linux.img.yore-new")]).toEqual([0, false]);
  });

  test("a kernel that comes gets its entry, and one that goes loses it", () => {
    const { run, put, read, has, root } = computer(shell);
    expect([run("renew").status, has(TEXT_ENTRY)]).toEqual([0, false]);
    run("on");
    put("boot/lts.img", PLAIN + PICTURE);
    put("etc/mkinitcpio.d/lts.preset", `PRESETS=(default)\ndefault_image=${root}/boot/lts.img\n`);
    put("boot/loader/entries/lts.conf", ENTRY.replace("/linux.img", "/lts.img"));
    for (const path of ["boot/loader/entries/arch.conf", "etc/mkinitcpio.d/linux.preset"])
      rmSync(join(root, path));
    expect(run("status").said).toContain("lts.conf has no entry like it");
    expect(run("renew").status).toBe(0);
    expect(read("boot/loader/entries/-yore-text-lts.conf")).toContain("plymouth.enable=0");
    expect(has(TEXT_ENTRY)).toBe(false);
  });

  test("GRUB's menu is only replaced where grub-mkconfig made it", () => {
    const made = computer(shell, "GRUB");
    const before = made.files();
    expect(made.run("on").status).toBe(0);
    expect(made.read(MENU)).toContain("Arch (start as text)");
    expect(made.read(`${MENU}.before-yore`)).toBe(LINUX("Arch", "loglevel=4 quiet"));
    expect(made.run("off").status).toBe(0);
    expect(made.files()).toEqual(before);

    const own = computer(shell, "GRUB");
    const menu = LINUX("Mine", "cryptdevice=/dev/c:d quiet splash");
    own.put(MENU, menu);
    const there = own.files();
    const { status, why } = own.run("on");
    expect(status).toBe(1);
    // It says the lines, with every word of the entry it is like.
    expect(why).toContain("Mine (start as text)");
    expect(why).toContain("cryptdevice=/dev/c:d plymouth.enable=0");
    expect(own.run("line on", "y\n").status).toBe(1);
    expect(own.files()).toEqual(there);
    // With such an entry in it, it is left as it is all the same.
    own.put(MENU, `${menu}${LINUX("Text", "cryptdevice=/dev/c:d plymouth.enable=0")}`);
    const mine = own.read(MENU);
    expect(own.run("on").status).toBe(0);
    expect(own.run("off").status).toBe(0);
    expect(own.read(MENU)).toBe(mine);
  });

  test("where both menus are there, both get the entry", () => {
    const { run, put, read, root } = computer(shell, "GRUB");
    put("boot/loader/entries/arch.conf", ENTRY);
    expect(run("on").said).toContain("systemd-boot and GRUB");
    expect(read(MENU)).toContain("start as text");
    expect(read(TEXT_ENTRY)).toContain("start as text");
    // A menu changed by hand since is left alone; its entry does no harm.
    put(MENU, `${read(MENU)}# mine\n`);
    expect(run("off").why).toContain("does no harm");
    expect(read(MENU)).toEndWith("# mine\n");
    expect(existsSync(join(root, TEXT_ENTRY))).toBe(false);
  });

  test("the kernel's line is shown, changed after a yes, and given back", () => {
    for (const [boot, file, then] of [
      ["systemd-boot", "boot/loader/entries/arch.conf", "root=/dev/a rw quiet splash loglevel=3\n"],
      ["GRUB", "etc/default/grub", '="loglevel=4 quiet splash"\nB=2\n'],
    ] as const) {
      const { run, read } = computer(shell, boot);
      const before = read(file);
      expect(run("line off").status).toBe(1);
      expect(run("line on", "\n").said).toContain("Nothing was changed");
      expect(read(file)).toBe(before);
      expect(run("line on", "y\n").status).toBe(0);
      expect(read(file)).toEndWith(then);
      // GRUB's menu is what the computer reads, not its settings.
      if (boot === "GRUB") expect(read(MENU)).toContain("loglevel=4 quiet splash\n");
      expect(run("line on").said).toContain("that way already");
      expect(run("line off", "yes\n").status).toBe(0);
      expect(read(file)).toBe(before);
      if (boot === "GRUB") expect(read(MENU)).toBe(LINUX("Arch", "loglevel=4 quiet"));
    }
    // Each entry gives back what it was given: this one had `splash` before.
    const two = computer(shell);
    const has = ENTRY.replace("quiet", "splash");
    two.put("boot/loader/entries/other.conf", has);
    expect(two.run("line on", "y\n").status).toBe(0);
    expect(two.run("line off", "y\n").status).toBe(0);
    expect(two.read("boot/loader/entries/other.conf")).toBe(has);
    const { run, put, read } = computer(shell, "GRUB");
    put("etc/default/grub", 'GRUB_CMDLINE_LINUX_DEFAULT="$(cat /x)"\n');
    expect(run("line on", "y\n").why).toContain("not plain");
    expect(read("etc/default/grub")).toBe('GRUB_CMDLINE_LINUX_DEFAULT="$(cat /x)"\n');
  });

  test("GRUB's entry is its first one of Linux with other words", () => {
    const { put, root } = folder();
    cpSync(join(START_UP, "grub"), join(root, "42_yore_text"));
    const entry = (name: string) => `menuentry '${name}' --class arch 'gnulinux-${name}' {
	savedefault
	linux	/vmlinuz root=/dev/a rw quiet splash
	initrd	/ucode.img /${name}.img
}`;
    const say = (...args: string[]) =>
      spawnSync(shell[0] ?? "", [...shell.slice(1), join(root, "42_yore_text"), ...args], {
        encoding: "utf8",
      }).stdout;
    expect(say()).toBe("");
    put("10_linux", `#!/bin/sh\ncat <<'END'\n${entry("A")}\n${entry("B")}\nEND\n`, 0o755);
    const text = `menuentry 'A (start as text)' --class arch 'yore-text-A' {
	linux /vmlinuz root=/dev/a rw plymouth.enable=0
	initrd	/ucode.img /A.img
}
`;
    expect(say()).toBe(text);
    // Of somebody's own menu, whose first entry starts something else.
    put("menu", `menuentry "Firmware" {\n\tfwsetup\n}\n${entry("A")}\n`);
    expect(say(join(root, "menu"))).toBe(text);
  });

  /** A start whose plymouth notes what it is told, and is there until it quits. */
  function start(
    options: { readonly login?: string; readonly check?: string; readonly after?: string } = {},
  ) {
    const { root, put, read, has } = folder();
    put("plymouth-is-there", "");
    put(
      "bin/plymouth",
      `#!/bin/sh
case $1 in
  --ping) [ -e "${root}/plymouth-is-there" ]; exit ;;
  quit) rm -f "${root}/plymouth-is-there" ;;
  # What the login screen does once it has the display.
  deactivate) cd "${root}/greeter" && { ${options.after ?? ":"}; } ;;
esac
echo "$*" >> "${root}/told"
`,
      0o755,
    );
    put("bin/timeout", '#!/bin/sh\n[ "$1" != -k ] || shift 2\nshift\nexec "$@"\n', 0o755);
    put("bin/yore-login-screen", `#!/bin/sh\necho ${options.login ?? "on"}\n`, 0o755);
    put("bin/check", `#!/bin/sh\nprintf '${options.check ?? "Yore\\n"}'\n`, 0o755);
    put("bin/systemctl", `#!/bin/sh\necho "$1" >> "${root}/systemctl"\n`, 0o755);
    put("bin/pgrep", "#!/bin/sh\nexit 1\n", 0o755);
    mkdirSync(join(root, "greeter"));
    const run = (what: string) =>
      spawnSync(shell[0] ?? "", [...shell.slice(1), join(START_UP, "hand-over"), what], {
        timeout: 15_000,
        env: {
          PATH: `${root}/bin:/usr/bin:/bin`,
          YORE_HAND_OVER_RUN: join(root, "run"),
          YORE_GREETER_RUN: join(root, "greeter"),
          YORE_GREETD_OPTIONS: join(root, "bin/check"),
          YORE_HAND_OVER_ASKS: "2",
          YORE_HAND_OVER_SHOWS: "2",
        },
      }).status;
    return { put, has, run, told: () => read("told").trim().split("\n") };
  }

  test("the picture stays until the login screen is shown", () => {
    const { put, has, run, told } = start();
    expect([run("begin"), has("run/waiting"), run("wait")]).toEqual([0, true, 0]);
    put("greeter/ready", "");
    put("greeter/beat", "1");
    expect([run("run"), has("run/free"), run("end"), has("run")]).toEqual([0, true, 0, false]);
    expect(told()).toEqual(["update --status=yore:log-on", "deactivate", "quit --retain-splash"]);
  });

  // Before the display was given away: what is there. After: what comes then.
  test.each([
    ["the login screen is shown", ["ready"], "echo 1 > beat", true],
    ["a login in text from the first", ["text"], null, false],
    ["both ask at once", ["ready", "text"], null, false],
    ["nobody asks", [], null, false],
    ["it fails, and text comes", ["ready"], ": > text", false],
    ["it fails, and nothing comes", ["ready"], ":", false],
    ["it fails after it was shown, and text comes", ["ready"], "echo 1 > beat; : > text", false],
  ] as const)(
    "%s: plymouth goes, and its picture stays only under the login screen",
    (_, before, then, keeps) => {
      const { put, has, run, told } = start(then === null ? {} : { after: then });
      expect(run("begin")).toBe(0);
      for (const file of before) put(`greeter/${file}`, "");
      expect([run("run"), run("end")]).toEqual([then === null ? 1 : 0, 0]);
      expect(told()).toEqual([
        "update --status=yore:log-on",
        ...(then === null ? [] : ["deactivate"]),
        keeps ? "quit --retain-splash" : "quit",
      ]);
      expect([has("plymouth-is-there"), has("run")]).toEqual([false, false]);
    },
  );

  test("without Yore's login screen to come nothing is handed over", () => {
    for (const options of [{ login: "off" }, { check: "Yore\\nada\\n" }]) {
      const { put, has, run } = start(options);
      put("run/free", "");
      expect([run("begin"), has("run"), run("wait")]).toEqual([1, false, 1]);
      expect(has("told")).toBe(false);
    }
  });

  test("the disk check is read to its end, and said without its odd lines", () => {
    const { root, put, read } = folder();
    put("plymouth", `#!/bin/sh\necho "$*" >> "${root}/told"\n`, 0o755);
    put("timeout", '#!/bin/sh\nshift 3\nexec "$@"\n', 0o755);
    const check = (lines: string) => {
      put("told", "");
      const { status } = spawnSync(
        shell[0] ?? "",
        [...shell.slice(1), join(START_UP, "disk-check")],
        { timeout: 15_000, input: lines, env: { PATH: `${root}:/usr/bin:/bin` } },
      );
      return [status, ...read("told").trim().split("\n")];
    };
    const text = (part: number) =>
      `--text=The disk vda1 is being checked: ${String(part)} %. Please leave the computer on.`;
    expect(check("x\n1 5 0 /dev/a\n1 99999999999999999999 1 /dev/a\n\n1 5 10 /dev/vda1\n")).toEqual(
      [0, `display-message ${text(35)}`, `hide-message ${text(35)}`],
    );
    expect(check("")).toEqual([0, ""]);
  });
});

test("the picture's window is where the login's is", () => {
  const script = readFileSync(join(START_UP, "yore/yore.script"), "utf8");
  expect(script).toContain(`top = Math.Int((H / s - ${String(LOG_ON_HEIGHT)}) / 2);`);
});
