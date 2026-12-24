import { expect, test } from "bun:test";
import { mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBareSandbox, openSandbox } from "./bubblewrap.ts";

test.if(process.platform === "linux")("a folder that was opened is given as that", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-sandbox-"));
  const sandbox = openSandbox(
    {
      folder: "/game",
      folders: [{ from: openSync(folder, "r"), to: "/game", writable: true }],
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
