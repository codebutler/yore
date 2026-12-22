import { expect, test } from "bun:test";
import { compilerFlags } from "./build-rtc.mjs";

// CMake's Ninja generator writes CMAKE_C_FLAGS into each compile command as
// is, and the command runs through the shell: the flags must split back into
// exactly the three arguments, spaces and quotes in the paths included.
test("compiler flags survive a shell split with spaces in the paths", () => {
  const paths = {
    config: "/Users/me/Library/Caches/Yore Native/rtc/build-ios-sim/yore-mbedtls-config.h",
    source: "/Users/me/Library/Caches/Yore Native/rtc/src",
    build: "/Users/me/it's here/build-ios-sim",
  };
  const split = Bun.spawnSync(["/bin/sh", "-c", `printf '%s\\n' ${compilerFlags(paths)}`]);
  expect(split.stdout.toString().split("\n").slice(0, -1)).toEqual([
    `-DMBEDTLS_USER_CONFIG_FILE="${paths.config}"`,
    `-ffile-prefix-map=${paths.source}=rtc`,
    `-ffile-prefix-map=${paths.build}=rtc-build`,
  ]);
});

test("compiler flags without spaces are left unquoted", () => {
  expect(compilerFlags({ config: "/c/x.h", source: "/s", build: "/b" })).toBe(
    `"-DMBEDTLS_USER_CONFIG_FILE=\\"/c/x.h\\"" -ffile-prefix-map=/s=rtc -ffile-prefix-map=/b=rtc-build`,
  );
});
