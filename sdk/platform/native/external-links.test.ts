import { expect, test } from "bun:test";
import { createNativeExternalLinks } from "./external-links.ts";

for (const [platform, executable] of [
  ["darwin", "/usr/bin/open"],
  ["linux", "/usr/bin/xdg-open"],
] as const)
  test(`external web links on ${platform} use an executable and one URL argument without a shell`, () => {
    const calls: { executable: string; args: readonly string[] }[] = [];
    const links = createNativeExternalLinks({
      platform,
      reportError(error) {
        throw error;
      },
      launch(program, args, done) {
        calls.push({ executable: program, args });
        done(null);
      },
    });
    links.open("https://example.com/docs?q=%24%28echo%29");
    expect(calls).toEqual([{ executable, args: ["https://example.com/docs?q=%24%28echo%29"] }]);
  });

test("unsupported platforms, relative addresses and non-web schemes are explicit", () => {
  expect(() =>
    createNativeExternalLinks({ platform: "win32", reportError() {}, launch() {} }),
  ).toThrow("unavailable");
  let launches = 0;
  const links = createNativeExternalLinks({
    platform: "darwin",
    reportError() {},
    launch() {
      launches++;
    },
  });
  for (const url of ["/relative", "file:///tmp/a", "javascript:alert(1)"])
    expect(() => {
      links.open(url);
    }).toThrow();
  expect(launches).toBe(0);
});

test("asynchronous exit failures and synchronous launch failures reach host reporting", () => {
  for (const synchronous of [false, true]) {
    const failure = new Error("open failed");
    const reported: unknown[] = [];
    const links = createNativeExternalLinks({
      platform: "darwin",
      reportError: (error) => {
        reported.push(error);
      },
      launch(_executable, _args, done) {
        if (synchronous) throw failure;
        done(failure);
      },
    });
    expect(() => {
      links.open("http://example.com/");
    }).not.toThrow();
    expect(reported).toEqual([failure]);
  }
});
