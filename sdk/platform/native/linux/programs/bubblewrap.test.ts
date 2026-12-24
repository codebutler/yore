import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBareSandbox, openSandbox } from "./bubblewrap.ts";

test.if(process.platform === "linux")("a folder that was opened is given as that", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-sandbox-"));
  const sandbox = openSandbox(
    {
      folder: "/game",
      folders: [{ from: () => openSync(folder, "r"), to: "/game", writable: true }],
      environment: {},
    },
    ["true"],
  );
  try {
    expect(sandbox.command.join(" ")).toMatch(/ --bind-fd 3 \/game /);
    expect(sandbox.command.join(" ")).not.toContain(folder);
  } finally {
    sandbox.close();
    rmSync(folder, { recursive: true });
  }
});

test("what was opened is closed when a folder can't be", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-sandbox-"));
  const path = join(folder, "socket");
  writeFileSync(path, "");
  const wayland = { path, hold: openSync(folder, "r") };
  let opened = -1;
  const folders = [
    {
      from: () => {
        opened = openSync(folder, "r");
        return opened;
      },
      to: "/one",
    },
    {
      from: (): number => {
        throw new Error("it is a link");
      },
      to: "/two",
    },
  ];
  try {
    expect(() => openSandbox({ folder: "/", folders, environment: {}, wayland }, ["true"])).toThrow(
      "it is a link",
    );
    expect(opened).toBeGreaterThan(-1);
    for (const file of [opened, wayland.hold]) expect(() => fstatSync(file)).toThrow();
    expect(existsSync(path)).toBe(false);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

// The program is told "saved", and it would be gone with the sandbox.
test.if(process.platform === "linux")("nothing can be saved in a folder that is covered", () => {
  const sandbox = openSandbox(
    {
      folder: "/",
      folders: [{ from: "/srv", to: "/home", writable: true }],
      covers: ["/home/Documents/Work"],
      environment: {},
    },
    ["true"],
  );
  try {
    const text = sandbox.command.join(" ");
    const cover = " --tmpfs /home/Documents/Work --remount-ro /home/Documents/Work ";
    expect(text).toContain(cover);
    // Else the folder would be put over the cover.
    expect(text.indexOf(cover)).toBeGreaterThan(text.indexOf(" --bind /srv /home "));
  } finally {
    sandbox.close();
  }
});

// Opening the pipes for its filter needs the system's C library.
test.if(process.platform === "linux")("only what is named is in a sandbox", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-sandbox-"));
  const sandbox = openSandbox(
    {
      folder: "/folder",
      folders: [{ from: folder, to: "/folder", writable: true }],
      environment: { LANG: "C" },
    },
    ["true"],
  );
  try {
    const { command } = sandbox;
    const text = command.join(" ");
    expect(command[0]).toBe("bwrap");
    // Never the session's network: its services' abstract sockets are in it.
    expect(command).toContain("--unshare-net");
    expect(text).not.toContain("resolv.conf");
    expect(command).toContain("--unshare-pid");
    expect(command).toContain("--clearenv");
    expect(text).toContain(`--bind ${folder} /folder`);
    // No socket of the sound server, which also records.
    expect(text).not.toMatch(/pulse|pipewire|\/run\/user\/\d|X11|dbus/);
    // All of the user's that is bound is that one folder.
    const bound = command.flatMap((arg, at) => (arg === "--bind" ? [command[at + 1]] : []));
    expect(bound).toEqual([folder]);
  } finally {
    sandbox.close();
    rmSync(folder, { recursive: true });
  }
});

const bubblewrap = Bun.file("/usr/bin/bwrap");
const isSetuid = (await bubblewrap.exists()) && ((await bubblewrap.stat()).mode & 0o4000) !== 0;
test.if(process.platform === "linux")(
  "a program has the Internet only if it can be kept from what is nearer",
  () => {
    const folder = mkdtempSync(join(tmpdir(), "yore-sandbox-"));
    /** The sandbox where `yore-internet --check` does this. */
    const commandWhere = (check: string) => {
      const through = join(folder, "yore-internet");
      writeFileSync(through, `#!/bin/sh\n${check}\n`);
      chmodSync(through, 0o755);
      const sandbox = openSandbox(
        { folder: "/", folders: [], environment: {}, network: { through } },
        ["true"],
      );
      sandbox.close();
      return { command: sandbox.command, through };
    };
    try {
      if (!isSetuid) {
        const { command, through } = commandWhere("echo 192.0.2.3");
        expect(command.slice(0, 2)).toEqual([through, "bwrap"]);
        expect(command).not.toContain("--unshare-net");
        // Else it would go on when what holds its network is killed.
        expect(command).toContain("--die-with-parent");
        // This computer's own names a server that does not answer in there.
        expect(command.join(" ")).toMatch(/ --ro-bind-data \d+ \/etc\/resolv\.conf /);
      }
      for (const check of ["exit 1", "exit 0", "echo 192.0.2.3; exit 1", "echo something"]) {
        const { command } = commandWhere(check);
        expect(command[0]).toBe("bwrap");
        expect(command).toContain("--unshare-net");
        expect(command).not.toContain("/etc/resolv.conf");
      }
    } finally {
      rmSync(folder, { recursive: true });
    }
  },
);

test.if(process.platform === "linux")("a bare sandbox holds the programs and nothing else", () => {
  const sandbox = openBareSandbox(["/usr/bin/true"]);
  try {
    const { command } = sandbox;
    for (const apart of ["--unshare-net", "--unshare-pid", "--clearenv", "--die-with-parent"])
      expect(command).toContain(apart);
    const bound = command.flatMap((arg, at) => (/bind/.test(arg) ? [command[at + 1] ?? ""] : []));
    expect(bound).not.toEqual([]);
    for (const path of bound) expect(path).toMatch(/^\/(usr|bin|sbin|lib|lib64|etc\/ld.so.cache)$/);
    expect(command.slice(-2)).toEqual(["--", "/usr/bin/true"]);
  } finally {
    sandbox.close();
  }
});
