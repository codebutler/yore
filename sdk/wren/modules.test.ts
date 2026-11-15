// `import "<name>" for …` loads a module the embedder registered (VMOptions
// .modules; wren_host.c's loadModuleFn): lazily, once, on both backends. A
// module sees "main"'s plumbing by importing "main", and an import may be
// repeated (the fork's idempotent import), so a REPL line or a second
// concatenated file can state it again.

import { expect, test } from "bun:test";
import { createVM } from "./index.ts";

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a registered module loads once, on first import`, async () => {
    let out = "";
    const errors: string[] = [];
    const vm = await createVM({
      thread,
      write: (text) => (out += text),
      onError: (_type, module, line, message) =>
        errors.push(`${module}:${String(line)}: ${message}`),
      library: 'class Plumbing_ { static word { "plumbing" } }',
      modules: {
        greetings:
          'import "main" for Plumbing_\n' +
          'System.print("loaded")\n' +
          'class Greeter { static hi { "hello " + Plumbing_.word } }',
      },
    });
    try {
      expect(out).toBe("");
      expect(await vm.interpret('import "greetings" for Greeter\nSystem.print(Greeter.hi)')).toBe(
        0,
      );
      // Repeated, and aliased: the module does not run again.
      expect(
        await vm.interpret(
          'import "greetings" for Greeter\nimport "greetings" for Greeter as G\nSystem.print(G.hi)',
        ),
      ).toBe(0);
      expect(out).toBe("loaded\nhello plumbing\nhello plumbing\n");
      // A name a `var` declared cannot be taken by an import.
      expect(await vm.interpret('var Taken = 1\nimport "greetings" for Greeter as Taken')).toBe(1);
      errors.length = 0;
      expect(await vm.interpret('import "nowhere" for Thing')).toBe(2);
      expect(errors[0]).toContain("Could not load module 'nowhere'.");
    } finally {
      await vm.dispose();
    }
  });
}
