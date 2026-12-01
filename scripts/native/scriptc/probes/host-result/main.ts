// Deliberate thenables pin host-result's adoption across Bun and scriptc.
/* oxlint-disable unicorn/no-thenable */
import { mapHostResult } from "../../../../../sdk/wren/host-result.ts";

const text = (value: unknown): string => String(value);
const result = mapHostResult(42, text);
console.log(`sync ${typeof result === "string" ? result : "WRONG promise"}`);
console.log(`promise ${await mapHostResult(Promise.resolve("later"), text)}`);
let invoked = false;
const thenable = {
  then(resolve: (value: string) => void) {
    invoked = true;
    resolve("adopted");
  },
};
const adopted = mapHostResult(thenable, text);
console.log(`deferred ${String(!invoked)}`);
console.log(`thenable ${await adopted}`);
const nested = {
  then(resolve: (value: Promise<string>) => void) {
    resolve(Promise.resolve("nested"));
  },
};
console.log(`nested promise ${await mapHostResult(nested, text)}`);
const nestedThenable = {
  then(resolve: (value: unknown) => void) {
    resolve(thenable);
  },
};
console.log(`nested thenable ${await mapHostResult(nestedThenable, text)}`);
let reads = 0;
const once = {
  get then() {
    if (++reads > 1) throw new Error("then read twice");
    return (resolve: (value: string) => void) => {
      resolve("once");
    };
  },
};
console.log(`getter ${await mapHostResult(once, text)} ${String(reads)}`);
const receiver = {
  label: "receiver",
  then(resolve: (value: string) => void) {
    resolve(this.label);
  },
};
console.log(`receiver ${await mapHostResult(receiver, text)}`);
async function rejected(value: unknown): Promise<void> {
  try {
    await mapHostResult(value, text);
  } catch (error) {
    console.log(`reject ${error instanceof Error ? error.message : String(error)}`);
  }
}
await rejected({
  get then(): unknown {
    throw new Error("getter");
  },
});
await rejected({
  then() {
    throw new Error("call");
  },
});
await rejected(Promise.reject(new Error("promise")));
const twice = {
  then(resolve: (value: unknown) => void, reject: (error: unknown) => void) {
    resolve(
      new Promise<string>((answer) => {
        queueMicrotask(() => {
          answer("first");
        });
      }),
    );
    reject(new Error("second"));
    resolve("third");
    throw new Error("fourth");
  },
};
console.log(`settled ${await mapHostResult(twice, text)}`);
