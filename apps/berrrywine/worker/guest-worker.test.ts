import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../../vendor/sucrase/sucrase.mjs";
import { required } from "../../../sdk/std/testing/required.ts";

const { code } = transform(readFileSync(new URL("./guest-worker.ts", import.meta.url), "utf8"), {
  transforms: ["typescript"],
  disableESTransforms: true,
});
interface Scope {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
  postMessage(value: unknown): unknown;
  location?: unknown;
}
function bootstrap(
  location: unknown,
  loadModule: (url: string) => Promise<unknown>,
  postResult?: unknown,
) {
  const messages: unknown[] = [];
  const scope: Scope = {
    onmessage: null,
    onerror: null,
    location,
    postMessage(value) {
      expect(this).toBe(scope);
      messages.push(value);
      return postResult;
    },
  };
  // oxlint-disable-next-line typescript/no-implied-eval -- Run the emitted classic bootstrap with its module loader supplied at the test boundary.
  const run = new Function(
    "self",
    "globalThis",
    "loadModule",
    code.replace(/\bimport\(/g, "loadModule("),
  );
  Reflect.apply(run, undefined, [scope, { Bun: { main: "/native/wine-worker.ts" } }, loadModule]);
  return { scope, messages };
}

test("Wine bootstrap preserves queued message and native scope identity", async () => {
  type Complete = (value: unknown) => void;
  let complete: Complete | null = null;
  const moduleReady = new Promise<unknown>((resolve) => {
    complete = resolve;
  });
  const urls: string[] = [];
  const fixture = bootstrap(
    { href: "https://wine.test/apps/berrrywine/worker/guest-worker.ts" },
    (url) => {
      urls.push(url);
      return moduleReady;
    },
  );
  const first = { type: "boot" },
    second = { type: "input" },
    third = { type: "quit" };
  required(fixture.scope.onmessage, "bootstrap installs its queue")({ data: first });
  required(fixture.scope.onmessage, "bootstrap retains its queue")({ data: second });
  const seen: unknown[] = [];
  required<Complete>(
    complete,
    "module gate has its resolver",
  )({
    createGuestMain(scope: unknown) {
      expect(scope).toBe(fixture.scope);
      return (message: unknown) => {
        seen.push(message);
      };
    },
  });
  await moduleReady;
  required(fixture.scope.onmessage, "bootstrap installs its live handler")({ data: third });
  // A literal specifier: the browser resolves it against the worker's URL,
  // and a packaged executable compiles the module into the worker's entry.
  expect(urls).toEqual(["./guest-main.ts"]);
  expect(seen).toEqual([first, second, third]);
  expect(seen[0]).toBe(first);
  expect(seen[1]).toBe(second);
  expect(seen[2]).toBe(third);
});

test("Wine bootstrap names guest-main literally, with or without a script location", async () => {
  // It once built the URL from location or Bun.main; an executable compiled
  // ahead of time (iOS) refused that computed module ("/$bunfs/root/guest-main.ts").
  const urls: string[] = [];
  const fixture = bootstrap(undefined, (url) => {
    urls.push(url);
    return Promise.resolve({ createGuestMain: () => () => {} });
  });
  await Promise.resolve();
  expect(urls).toEqual(["./guest-main.ts"]);
  required(
    fixture.scope.onerror,
    "bootstrap installs its script-error reporter",
  )({ message: "script failed" });
  expect(fixture.messages).toEqual([{ type: "fatal", message: "script failed" }]);
});

test("Wine invalid module reports a fatal error and preserves reporter completion adoption", async () => {
  let assimilated = 0;
  const completion = {
    // oxlint-disable-next-line unicorn/no-thenable -- The reporter intentionally returns a thenable to verify native Promise adoption.
    then(resolve: (value: undefined) => void) {
      assimilated++;
      resolve(undefined);
    },
  };
  const fixture = bootstrap(undefined, () => Promise.resolve({ createGuestMain: 7 }), completion);
  for (let turn = 0; turn < 8 && assimilated === 0; turn++) await Promise.resolve();
  expect(fixture.messages).toEqual([
    { type: "fatal", message: "Missing createGuestMain worker entry point" },
  ]);
  expect(assimilated).toBe(1);
});
