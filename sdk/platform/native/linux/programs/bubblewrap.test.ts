import { expect, test } from "bun:test";
import { mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSandbox } from "./bubblewrap.ts";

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
