// Mechanical forbid, app half: the Linux app must not type guest env either.
// The host half is sdk/lib/linux/internal/no-typed-guest-env.test.ts. Full rule:
// `.claude/rules/linux.md` ("NO host-typed guest input").
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const linuxApp = readFileSync(join(dir, "index.ts"), "utf8");

test("the Linux app must not grow its own typed-env workaround", () => {
  expect(linuxApp).not.toMatch(/GDK_USE_XSHM/);
  expect(linuxApp).not.toMatch(/QT_X11_NO_MITSHM/);
  expect(linuxApp).not.toMatch(/export DISPLAY/);
  expect(linuxApp).not.toMatch(/waylandproxyd/);
});
