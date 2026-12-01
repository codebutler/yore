import { expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { bindHost, stub } from "./bindings/index.ts";
import { Clipboard } from "./generated/system/clipboard/Clipboard.ts";

// A microtask queued by a synchronous implementation must not interrupt the
// program. This reaches the generated binding, VM adapter and wasm loader.
test("a synchronous generated service reply reaches Wren before microtasks", async () => {
  const order: string[] = [];
  const vm = await createTestVM({
    stdlib: true,
    hosts: {
      bindings: [
        stub(Clipboard, {
          read: () => {
            queueMicrotask(() => order.push("microtask"));
            return "clipboard";
          },
        }),
      ],
    },
    methods: {
      after: () => {
        order.push("after");
        return "";
      },
    },
  });
  try {
    expect(
      await vm.interpret(
        'import "system/clipboard" for Clipboard\nSystem.print(Clipboard.read())\nHost.call("after", "")',
      ),
    ).toBe(0);
    expect(vm.output()).toBe("clipboard\n");
    expect(order).toEqual(["after", "microtask"]);
    expect(vm.errors()).toEqual([]);
  } finally {
    await vm.dispose();
  }
});

for (const binary of [false, true]) {
  test(`mixed synchronous and asynchronous calls preserve queued interprets (${binary ? "binary" : "text"})`, async () => {
    let release: () => void = () => {};
    let started: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const text = (arg: string) =>
      arg === "wait"
        ? new Promise<string>((resolve) => {
            release = () => {
              resolve("resumed");
            };
            started();
          })
        : arg;
    const vm = await createTestVM({
      methods: { echo: text },
      binMethods: {
        echo: (bytes) => {
          const result = text(new TextDecoder().decode(bytes));
          return typeof result === "string"
            ? new TextEncoder().encode(result)
            : result.then((value) => new TextEncoder().encode(value));
        },
      },
    });
    const call = binary ? "Host.callBin" : "Host.call";
    try {
      const first = vm.interpret(
        `System.print(${call}("echo", "before"))\nSystem.print(${call}("echo", "wait"))\nSystem.print(${call}("echo", "after"))`,
      );
      await ready;
      const second = vm.interpret('System.print("queued")');
      expect(vm.output()).toBe("before\n");
      release();
      expect(await first).toBe(0);
      expect(await second).toBe(0);
      expect(vm.output()).toBe("before\nresumed\nafter\nqueued\n");
      expect(vm.errors()).toEqual([]);
    } finally {
      await vm.dispose();
    }
  });

  for (const asynchronous of [false, true])
    test(`host errors abort the fiber and leave the next interpret usable (${String(binary)}, ${String(asynchronous)})`, async () => {
      const fail = () => {
        if (asynchronous) return Promise.reject(new Error("host failed"));
        throw new Error("host failed");
      };
      const vm = await createTestVM({ methods: { fail }, binMethods: { fail } });
      const call = binary ? "Host.callBin" : "Host.call";
      try {
        expect(await vm.interpret(`${call}("fail", "")\nSystem.print("unreachable")`)).toBe(2);
        expect(vm.errors()[0]?.message).toBe("host failed");
        expect(vm.output()).toBe("");
        expect(await vm.interpret('System.print("next")')).toBe(0);
        expect(vm.output()).toBe("next\n");
      } finally {
        await vm.dispose();
      }
    });
}

test("synchronous generated binary replies reach Wren before microtasks", async () => {
  const order: string[] = [];
  const vm = await createTestVM({
    stdlib: true,
    hosts: {
      bindings: [
        stub(Clipboard, {
          readImage: () => {
            queueMicrotask(() => order.push("microtask"));
            return new Uint8Array([0, 255, 42]);
          },
        }),
      ],
    },
    methods: {
      after: () => {
        order.push("after");
        return "";
      },
    },
  });
  try {
    expect(
      await vm.interpret(
        'import "system/clipboard" for Clipboard\nSystem.print(Clipboard.readImage().bytes.toList)\nHost.call("after", "")',
      ),
    ).toBe(0);
    expect(vm.output()).toBe("[0, 255, 42]\n");
    expect(order).toEqual(["after", "microtask"]);
    expect(vm.errors()).toEqual([]);
  } finally {
    await vm.dispose();
  }
});

test("thenables keep asynchronous semantics through a generated binding", async () => {
  // A deliberate thenable verifies the same adoption that await used.
  const value = {
    // oxlint-disable-next-line unicorn/no-thenable
    then(resolve: (value: string) => void) {
      resolve("answer");
    },
  };
  // Implementations are normally typed to native promises, but third-party
  // adapters and promises from other realms must retain await's adoption.
  const bindings = bindHost([stub(Clipboard, { read: () => value as unknown as Promise<string> })]);
  try {
    const read = bindings.methods["system/clipboard.Clipboard.read"];
    if (!read) throw new Error("Clipboard.read is not bound");
    const result = read("");
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toBe('"answer"');
  } finally {
    bindings.dispose();
  }
  const vm = await createTestVM({ methods: { thenable: () => value } });
  try {
    expect(await vm.interpret('System.print(Host.call("thenable", ""))')).toBe(0);
    expect(vm.output()).toBe("answer\n");
  } finally {
    await vm.dispose();
  }
});
