// js/host-commands.js — the shared desktop host-command registry (#106 item 5,
// §11–12 of docs/terminal.md). Desktop verbs (`open`, `quit`) are COMMANDS,
// not shell builtins: each entry matches the kernel/runner command contract —
//   ({ argv, env, cwd, stdin, stdout, stderr }) => number | Promise<number>
// — so BOTH shells reach the desktop through their normal command path:
//   • the JS shell registers them as kernel builtins (`installHostCommands`
//     in session.js) and resolves them via its ordinary kernel.spawn miss
//     path (exec.js anticipated exactly this seam);
//   • the ash (sh.wasm) tab consults the registry in its spawn callbacks
//     (sh-session.js) BEFORE the wasm applet map, so `open calc` works in the
//     ash tab — including inside pipelines and `$()`, which a shell builtin
//     never could (the fork wall, §23.4).
//
// Dependency-light by design: a pure factory over an injected `desktop`
// (the app-registry handoff lives in js/apps/terminal/desktop.js), so this
// module loads headless under `bun test` with a fake.

const enc = new TextEncoder();

/**
 * Build the host-command map.
 * @param {{ open: (target: string, args?: string[]) => Promise<void>,
 *           quit: (target: string) => Promise<void> }} desktop
 * @returns {Map<string, (ctx: {
 *   argv: string[], stdout: { write: (b: Uint8Array) => void },
 *   stderr: { write: (b: Uint8Array) => void },
 * }) => Promise<number>>}
 */
export function createHostCommands(desktop) {
  const m = new Map();
  const err = (ctx, s) => ctx.stderr.write(enc.encode(s));

  m.set("open", async (ctx) => {
    if (!ctx.argv[1]) {
      err(ctx, "open: usage: open <app|path>\n");
      return 1;
    }
    try {
      await desktop.open(ctx.argv[1], ctx.argv.slice(2));
      return 0;
    } catch (e) {
      err(ctx, `open: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  m.set("quit", async (ctx) => {
    try {
      await desktop.quit(ctx.argv[1]);
      return 0;
    } catch (e) {
      err(ctx, `quit: ${e?.message ?? e}\n`);
      return 1;
    }
  });

  return m;
}

/**
 * Register every host command as a kernel JS builtin (the JS shell's path).
 * @param {{ register: (name: string, fn: Function) => void }} kernel
 * @param {Parameters<typeof createHostCommands>[0]} desktop
 * @returns {string[]} the registered command names (for completion lists)
 */
export function installHostCommands(kernel, desktop) {
  const m = createHostCommands(desktop);
  for (const [name, fn] of m) kernel.register(name, fn);
  return [...m.keys()];
}
