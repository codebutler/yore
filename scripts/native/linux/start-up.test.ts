// The start-up picture's switch (start-up/yore-start-up) and the way from it to
// the login screen (start-up/hand-over), over a tree that has a computer's files
// and programs that do as they are told. Whatever goes wrong, the computer still
// starts and somebody can still log in.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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

const PICTURE = "usr/bin/plymouthd\nusr/share/plymouth/themes/yore/yore.script\n";
const PLAIN = "init\n";
const ENTRY = "title Arch\nsort-key arch\ninitrd /linux.img\noptions root=/dev/a rw quiet\n";
const CONF = "etc/mkinitcpio.conf.d/zz-yore-start-up.conf";
const TEXT = "boot/linux-yore-text.img";
const TEXT_ENTRY = "boot/loader/entries/-yore-text-arch.conf";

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
  ])
    cpSync(join(START_UP, name), join(lib, name));
  for (const name of ["yore", "yore-1.5", "yore-dark-2"])
    put(`usr/share/plymouth/themes/${name}/${name}.plymouth`, "theme");
  put("usr/share/plymouth/themes/yore/yore.script", "script");
  for (const path of ["initcpio/install/yore-start-up", "initcpio/install/plymouth"])
    put(`usr/lib/${path}`, "hook");
  put("usr/lib/plymouth/script.so", "");
  put("proc/cmdline", "root=/dev/a rw quiet");
  put("boot/linux.img", PLAIN);
  put(
    "etc/mkinitcpio.d/linux.preset",
    `ALL_kver=7.1\nPRESETS=('default')\ndefault_image="${root}/boot/linux.img"\ndefault_options="-S autodetect"\n`,
  );
  if (boot === "systemd-boot") put("boot/loader/entries/arch.conf", ENTRY);
  if (boot === "GRUB") {
    put("boot/grub/grub.cfg", "menuentry 'Arch' {\n}\n");
    put("etc/grub.d/10_linux", "", 0o755);
    put("etc/default/grub", 'A=1\nGRUB_CMDLINE_LINUX_DEFAULT="loglevel=3 quiet"\nB=2\n');
  }
  put(
    "bin/mkinitcpio",
    `#!/bin/bash
. "$2"
echo "\${yore_options[*]} \${yore_kver:-$ALL_kver}" >> "${root}/built"
[ ! -e "${root}/fails" ] || ! grep -qx "$(wc -l < "${root}/built" | tr -d ' ')" "${root}/fails" || { echo "==> ERROR: no"; exit 1; }
printf '${PLAIN.trim()}\\n' > "$yore_image"
case "\${yore_options[*]}" in *plymouth,yore-start-up*) ;; *) [ ! -e "${root}/${CONF}" ] || printf '${PICTURE.replaceAll("\n", "\\n")}' >> "$yore_image" ;; esac
`,
    0o755,
  );
  put("bin/lsinitcpio", '#!/bin/sh\ncat "$2"\n', 0o755);
  put("bin/systemctl", `#!/bin/sh\necho "$@" >> "${root}/systemctl"\n`, 0o755);
  put("bin/sync", "#!/bin/sh\n", 0o755);
  put(
    "bin/grub-mkconfig",
    `#!/bin/sh\n[ ! -x "${root}/etc/grub.d/42_yore_text" ] || extra="menuentry yore-text"\nprintf 'menuentry\\n%s\\n' "$extra" > "$2"\n`,
    0o755,
  );
  return {
    root,
    put,
    ...rest,
    run: (args: string, answer = "") => {
      const done = spawnSync(
        shell[0] ?? "",
        [...shell.slice(1), join(START_UP, "yore-start-up"), ...args.split(" ")],
        {
          encoding: "utf8",
          timeout: 15_000,
          input: answer,
          env: { PATH: `${root}/bin:/usr/bin:/bin`, YORE_START_UP_ROOT: root, TMPDIR: root },
        },
      );
      return { said: done.stdout.trim(), why: done.stderr.trim(), status: done.status };
    },
    /** Everything there but the notes of the programs. */
    files: () =>
      [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })]
        .filter((path) => !/^(built|fails|systemctl)$/.test(path))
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
    expect(read("built")).toBe("-S autodetect -S plymouth,yore-start-up 7.1\n-S autodetect 7.1\n");
    expect([read(TEXT), read("boot/linux.img")]).toEqual([PLAIN, PLAIN + PICTURE]);
    expect(read(TEXT_ENTRY).split("\n").slice(1).join("\n")).toBe(
      "title Arch (start as text)\ninitrd /linux-yore-text.img\noptions root=/dev/a rw\noptions plymouth.enable=0\n",
    );
    expect(read("boot/loader/entries/arch.conf")).toBe(ENTRY);
    expect(read("etc/plymouth/plymouthd.conf")).toContain("Theme=yore\n");
    expect(run("status").said).toContain("on\n");
    expect(run("off").status).toBe(0);
    expect(files()).toEqual(before);
    expect(run("status").said).toBe("off");
  });

  test("what fails is taken back, and the entry stays as long as the picture does", () => {
    const { run, files, put, read, has } = computer(shell);
    const before = files();
    // The first is the image without the picture, the second the one with it.
    for (const at of [1, 2]) {
      put("built", "");
      put("fails", `${String(at)}\n`);
      expect(run("on").status).toBe(1);
      expect(files()).toEqual(before);
    }
    put("fails", "");
    expect(run("on").status).toBe(0);
    put("built", "");
    put("fails", "1\n");
    expect(run("off").status).toBe(1);
    expect([read("boot/linux.img"), has(TEXT), has(TEXT_ENTRY)]).toEqual([
      PLAIN + PICTURE,
      true,
      true,
    ]);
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

  test("a new kernel gets a new image without the picture, and only while it is on", () => {
    const { run, put, read, has } = computer(shell);
    expect([run("renew").status, has("built")]).toEqual([0, false]);
    run("on");
    put(TEXT, "old");
    put("built", "");
    expect(run("renew").status).toBe(0);
    expect(read(TEXT)).toBe(PLAIN);
    put(TEXT, "old");
    put("built", "");
    put("fails", "1\n");
    expect(run("renew").why).toContain("do not count on it");
    expect(read(TEXT)).toBe("old");
  });

  test("the kernel's line is shown, changed after a yes, and given back", () => {
    for (const [boot, file, then] of [
      ["systemd-boot", "boot/loader/entries/arch.conf", "root=/dev/a rw quiet splash loglevel=3\n"],
      ["GRUB", "etc/default/grub", '="loglevel=3 quiet splash"\nB=2\n'],
    ] as const) {
      const { run, read } = computer(shell, boot);
      const before = read(file);
      expect(run("line off").status).toBe(1);
      expect(run("line on", "\n").said).toContain("Nothing was changed");
      expect(read(file)).toBe(before);
      expect(run("line on", "y\n").status).toBe(0);
      expect(read(file)).toEndWith(then);
      expect(run("line on").said).toContain("that way already");
      expect(run("line off", "yes\n").status).toBe(0);
      expect(read(file)).toBe(before);
    }
    const { run, put, read } = computer(shell, "GRUB");
    put("etc/default/grub", 'GRUB_CMDLINE_LINUX_DEFAULT="$(cat /x)"\n');
    expect(run("line on", "y\n").why).toContain("not plain");
    expect(read("etc/default/grub")).toBe('GRUB_CMDLINE_LINUX_DEFAULT="$(cat /x)"\n');
  });

  test("GRUB's entry is its first one with the other image", () => {
    const { put, root } = folder();
    cpSync(join(START_UP, "grub"), join(root, "42_yore_text"));
    const entry = (name: string) => `menuentry '${name}' --class arch 'gnulinux-${name}' {
	savedefault
	linux	/vmlinuz root=/dev/a rw quiet splash
	initrd	/ucode.img /${name}.img
}`;
    put("10_linux", `#!/bin/sh\ncat <<'END'\n${entry("A")}\n${entry("B")}\nEND\n`, 0o755);
    // Only an image that is there is offered, and none is in this /boot.
    const script = readFileSync(join(root, "42_yore_text"), "utf8");
    const say = () =>
      spawnSync(shell[0] ?? "", [...shell.slice(1), join(root, "42_yore_text")], {
        encoding: "utf8",
      }).stdout;
    expect(say()).toBe("");
    writeFileSync(join(root, "42_yore_text"), script.replace('/boot/"', `${root}/"`));
    put("A-yore-text.img", "image");
    expect(say()).toBe(`menuentry 'A (start as text)' --class arch 'yore-text-A' {
	linux /vmlinuz root=/dev/a rw plymouth.enable=0
	initrd	/ucode.img /A-yore-text.img
}
`);
  });

  /** A start whose plymouth notes what it is told, and is there until it quits. */
  function start(options: { readonly login?: string; readonly check?: string } = {}) {
    const { root, put, read, has } = folder();
    put("plymouth-is-there", "");
    put(
      "bin/plymouth",
      `#!/bin/sh
case $1 in
  --ping) [ -e "${root}/plymouth-is-there" ]; exit ;;
  quit) rm -f "${root}/plymouth-is-there" ;;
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

  test("a login in text, or none that asks, gets a display without plymouth", () => {
    for (const file of ["greeter/text", null]) {
      const { put, run, told } = start();
      run("begin");
      if (file) put(file, "");
      expect([run("run"), run("end")]).toEqual([1, 0]);
      expect(told()).toEqual(["update --status=yore:log-on", "quit"]);
    }
  });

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
