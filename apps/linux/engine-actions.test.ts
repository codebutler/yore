import { expect, mock, test } from "bun:test";
import { UnsupportedJspiError, DebianImageUnavailableError } from "../../sdk/lib/linux.ts";
import { bootFallbackMessage, createBootFallback, resetSelectedEngine } from "./engine-actions.ts";

test("concurrent requests share the choice, save NOMMU once and retry", async () => {
  let decide!: (ok: boolean) => void;
  const ask = mock(
    () =>
      new Promise<boolean>((resolve) => {
        decide = resolve;
      }),
  );
  const save = mock();
  const run = createBootFallback(ask, save);
  const action = mock(() => {
    if (!save.mock.calls.length) return Promise.reject(new UnsupportedJspiError());
    return Promise.resolve("console");
  });
  const both = Promise.all([run(action), run(action)]);
  await Promise.resolve();
  expect(ask).toHaveBeenCalledTimes(1);
  decide(true);
  expect(await both).toEqual(["console", "console"]);
  expect(save.mock.calls).toEqual([["nommu", true]]);
  expect(action).toHaveBeenCalledTimes(4);
});
test("cancel rethrows the original error and leaves the engine alone", async () => {
  const save = mock();
  const run = createBootFallback(() => Promise.resolve(false), save);
  const error = new UnsupportedJspiError();
  const action = mock(() => Promise.reject(error));
  expect(await run(action).catch((e: unknown) => e)).toBe(error);
  expect(action).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});
test("an ordinary boot error never offers an engine switch", async () => {
  const ask = mock(() => Promise.resolve(true));
  const error = new Error("This browser lacks JSPI support");
  const run = createBootFallback(ask, mock());
  expect(await run(() => Promise.reject(error)).catch((e: unknown) => e)).toBe(error);
  expect(ask).not.toHaveBeenCalled();
});
test("engine-specific operations can boot only after switching", async () => {
  const run = createBootFallback(() => Promise.resolve(true), mock());
  const action = mock((): Promise<void> => Promise.reject(new UnsupportedJspiError()));
  const boot = mock(async () => {});
  await run(action, boot);
  expect(action).toHaveBeenCalledTimes(1);
  expect(boot).toHaveBeenCalledTimes(1);
});
test("Reset forwards each checkbox choice and skips a cancelled dialog", async () => {
  const reset = mock(async () => {});
  for (const choice of [null, false, true]) {
    await resetSelectedEngine(
      choice,
      reset,
      createBootFallback(() => Promise.resolve(false), mock()),
      mock(),
    );
  }
  expect(reset.mock.calls).toEqual([[{ deleteHome: false }], [{ deleteHome: true }]]);
});
test("unsupported Reset boots the fallback without resetting it", async () => {
  const reset = mock(() => Promise.reject(new UnsupportedJspiError()));
  const boot = mock(async () => {});
  expect(
    await resetSelectedEngine(
      true,
      reset,
      createBootFallback(() => Promise.resolve(true), mock()),
      boot,
    ),
  ).toBe("switched");
  expect(reset).toHaveBeenCalledTimes(1);
  expect(boot).toHaveBeenCalledTimes(1);
});
test("an unavailable Debian image offers nix-wasm and says why", async () => {
  const asked: string[] = [];
  const save = mock();
  const run = createBootFallback((reason) => {
    asked.push(bootFallbackMessage(reason));
    return Promise.resolve(true);
  }, save);
  for (const reason of ["unpublished", "unreachable", "abi"] as const) {
    let failed = false;
    const action = mock(() => {
      if (failed) return Promise.resolve("console");
      failed = true;
      return Promise.reject(new DebianImageUnavailableError(reason, "no image"));
    });
    expect(await run(action)).toBe("console");
  }
  // An unavailable image is passing: the switch is for this session only.
  expect(save.mock.calls).toEqual([
    ["nommu", false],
    ["nommu", false],
    ["nommu", false],
  ]);
  expect(asked).toHaveLength(3);
  for (const message of asked) {
    expect(message).toStartWith("The Debian system image isn't available right now: ");
    expect(message).toEndWith("Use nix-wasm until Linux quits?");
  }
  expect(asked[0]).toContain("hasn't been published yet");
  expect(asked[2]).toContain("newer Linux engine");
});
test("the JSPI message still names the browsers", () => {
  expect(bootFallbackMessage(new UnsupportedJspiError())).toContain("WebAssembly JSPI");
});
