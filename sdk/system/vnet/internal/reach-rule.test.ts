// Who may reach this computer's own listeners, stated here a second time and
// read from the sources: a new listener, a new row and a new way to open a
// socket each change this file, and with it the review.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { answers, REACH } from "./reach.ts";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const SKIPPED = new Set(["node_modules", "generated"]);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.[jt]sx?$/.test(name) && !/(?:\.test|-test|\.typecheck)\.[jt]sx?$/.test(name))
      out.push(path);
  }
  return out;
}

const code = ["apps", "sdk", "shell"]
  .flatMap((dir) => sources(join(ROOT, dir)))
  .map((path) => ({
    file: relative(ROOT, path),
    text: readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""),
  }));

/** Each match of `pattern` in the sources, as "file: first group". */
const found = (pattern: RegExp) =>
  code
    .flatMap(({ file, text }) =>
      [...text.matchAll(pattern)].map(
        (m) => `${file}: ${(m[1] ?? "").replace(/\s+/g, " ").replace(/^ |,? $/g, "")}`,
      ),
    )
    .sort();

test("the table", () => {
  expect(REACH as unknown).toEqual({
    http: ["guest", "terminal", "browser", "neighbor", "tailnet"],
    https: ["guest", "terminal", "browser", "neighbor", "tailnet"],
    irc: ["guest", "terminal", "emulated"],
    oscar: ["guest", "terminal", "emulated"],
    smtp: ["guest"],
    imap: ["guest"],
    "9p": ["guest"],
    smb: ["guest"],
    ctl: ["guest"],
    socks5: ["guest"],
    shell: ["guest", "terminal", "shipped"],
    program: ["guest", "terminal", "desktop", "browser", "emulated", "shipped", "program"],
  });
});

test("a service without a row and an opener that cannot be told are refused", () => {
  for (const service of [undefined, "", "tcp", "constructor", "toString", "__proto__"])
    expect([service, answers(service, "guest")]).toEqual([service, false]);
  for (const service of Object.keys(REACH)) expect(answers(service, null)).toBe(false);
});

test("every listener names its service", () => {
  // The app runtime's registerService (a program's tray services) takes an id first.
  const listeners = code
    .filter(({ file }) => file !== "sdk/system/vnet/internal/services.ts")
    .flatMap(({ file, text }) =>
      [
        ...text.matchAll(/\bregister(?:Udp)?Service\(\{([\s\S]*?)\bon(?:Connection|Datagram)\b/g),
      ].map((m) => `${file}: ${/\bservice: ([^,\n]+),/.exec(m[1] ?? "")?.[1] ?? "none"}`),
    );
  expect(listeners.sort()).toEqual([
    'sdk/net/socket.ts: "program"',
    'sdk/net/socket.ts: "program"',
    'sdk/system/shell-server/internal/ssh.ts: "shell"',
    'sdk/system/shell-server/internal/tcp.ts: "shell"',
    'sdk/system/smb/internal/wiring.ts: "smb"',
    'sdk/system/smb/internal/wiring.ts: "smb"',
    'sdk/system/vnet/internal/guest-ctl/tcp.ts: "ctl"',
    'sdk/system/vnet/internal/ninep-tcp.ts: "9p"',
    "sdk/system/vnet/internal/proxy/index.ts: binding.protocol",
    'sdk/system/vnet/internal/socks5.ts: "socks5"',
  ]);
});

test("every connection this computer opens says for whom", () => {
  expect(found(/\bhost(?:Udp)?Connect\((?!\s*host: )([^;]*?)\)/g)).toEqual([
    'apps/berrrywine/wine-worker-shell.ts: host, port, "emulated"',
    'sdk/lib/gecko/controller.ts: gateway, port, "browser"',
    'sdk/lib/gecko/controller.ts: host, port, "browser", scopeIndex',
    'sdk/lib/gecko/transport.ts: host, port, "browser"',
    "sdk/net/socket.ts: host, port, openerFor(options.program",
    "sdk/net/socket.ts: host, port, openerFor(options.program",
    'sdk/net/ssh.ts: host, port, "terminal"',
    'sdk/system/appletalk/internal/operations.ts: host, port, "desktop"',
    "sdk/system/kernel/internal/wasi/net-backend.ts: host, port, opener",
    'sdk/system/smb/internal/wiring.ts: host, port, "desktop"',
    'sdk/system/smb/internal/wiring.ts: host, port, "desktop"',
    'sdk/system/vnet.ts: host, port, "desktop"',
    'sdk/system/vnet/internal/guest-services.ts: host, port, "guest"',
  ]);
  expect(found(/\bgetSharedNetProvider\((?!\s*opener: )([^)]*)\)/g)).toEqual([
    'apps/executor/executor-window.ts: "emulated"',
    'sdk/lib/sh/internal/ash/sh-session.ts: "terminal"',
  ]);
  // The stack itself is asked for a socket in these places and no other.
  expect(found(/\b(\w+\.(?:tcp\.connect|udp\.open))\(/g)).toEqual([
    "sdk/system/vnet.ts: connectOn.tcp.connect",
    "sdk/system/vnet.ts: liveStack.udp.open",
    "sdk/system/vnet/internal/services.ts: stack.udp.open",
  ]);
});
