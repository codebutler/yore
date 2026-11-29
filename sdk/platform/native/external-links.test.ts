import { expect, test } from "bun:test";
import { createNativeExternalLinks } from "./external-links.ts";

test("external web links use an executable and one URL argument without a shell", () => {
  const calls: { executable: string; args: readonly string[] }[] = [];
  const links = createNativeExternalLinks({
    platform: "darwin",
    reportError(error) {
      throw error;
    },
    launch(executable, args, done) {
      calls.push({ executable, args });
      done(null);
    },
  });
  links.open("https://example.com/docs?q=%24%28echo%29");
  expect(calls).toEqual([
    { executable: "/usr/bin/open", args: ["https://example.com/docs?q=%24%28echo%29"] },
  ]);
});

test("unsupported platforms, relative addresses and non-web schemes are explicit", () => {
  expect(() =>
    createNativeExternalLinks({ platform: "linux", reportError() {}, launch() {} }),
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
