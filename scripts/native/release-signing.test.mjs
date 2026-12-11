import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  CODESIGN_BIN,
  DEFAULT_ENTITLEMENTS_PATH,
  DITTO_BIN,
  HDIUTIL_BIN,
  SPCTL_BIN,
  XCRUN_BIN,
  buildReleaseSigningPlan,
  classifyMachOFile,
  discoverSignableTargets,
  executeReleasePipeline,
  lintEntitlementsPlist,
  loadEntitlementsMetadata,
  redactCommand,
  redactText,
  resolveNotarizationAuth,
  resolveReleaseSigningConfig,
  signAppBundleInsideOut,
} from "./release-signing.mjs";
import { packageCompiledDesktop, parsePackageCliArgs } from "./package-compiled-desktop.mjs";

const DEV_ID = "Developer ID Application: Yore Labs Inc. (TEAM123456)";

/** Build a synthetic 64-bit little-endian Mach-O header with the given filetype (2 = execute, 6 = dylib). */
/** @param {number} filetype */
function fakeMachO(filetype) {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcffaedfe, 0); // MH_MAGIC_64 little-endian bytes: CF FA ED FE
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(filetype, 12);
  return buf;
}

/** Build a synthetic Java .class file header (0xCAFEBABE, major version 52 = Java 8). */
function fakeJavaClass() {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcafebabe, 0);
  buf.writeUInt16BE(0, 4); // minor version
  buf.writeUInt16BE(52, 6); // major version -> archCount would read 52 (> 32)
  return buf;
}

/** Create a temporary synthetic `.app` bundle with nested Mach-O dylibs, helper executable, and non-Mach-O resources. */
async function createSyntheticAppBundle() {
  const root = await mkdtemp(join(tmpdir(), "yore-signing-test-"));
  const app = join(root, "Yore.app");
  await mkdir(join(app, "Contents/MacOS"), { recursive: true });
  await mkdir(join(app, "Contents/Resources/native/angle/angle/out/YoreMetal"), {
    recursive: true,
  });
  await mkdir(join(app, "Contents/Resources/runtime/apps/calc"), { recursive: true });
  await mkdir(join(app, "Contents/_CodeSignature"), { recursive: true });

  await writeFile(
    join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Yore</string>
<key>CFBundleIdentifier</key><string>computer.yore.desktop</string>
</dict></plist>\n`,
  );
  await writeFile(join(app, "Contents/MacOS/Yore"), fakeMachO(2));
  await writeFile(join(app, "Contents/MacOS/yore-helper"), fakeMachO(2));
  await writeFile(join(app, "Contents/Resources/native/libyore-skia.dylib"), fakeMachO(6));
  await writeFile(join(app, "Contents/Resources/native/libSDL3.dylib"), fakeMachO(6));
  await writeFile(
    join(app, "Contents/Resources/native/angle/angle/out/YoreMetal/libEGL.dylib"),
    fakeMachO(6),
  );
  await writeFile(
    join(app, "Contents/Resources/native/angle/angle/out/YoreMetal/libGLESv2.dylib"),
    fakeMachO(6),
  );
  await writeFile(
    join(app, "Contents/Resources/runtime/apps/calc/index.ts"),
    "export const x = 1;\n",
  );
  await writeFile(join(app, "Contents/Resources/runtime/FakeJava.class"), fakeJavaClass());
  // Files under _CodeSignature must be ignored during discovery.
  await writeFile(join(app, "Contents/_CodeSignature/CodeResources"), fakeMachO(6));

  return { root, app };
}

describe("entitlements plist", () => {
  test("repo default entitlements plist has required hardened-runtime keys and valid XML", async () => {
    const meta = await loadEntitlementsMetadata(DEFAULT_ENTITLEMENTS_PATH);
    expect(meta.sha256).toMatch(/^[a-f0-9]{64}$/);
    const xml = await readFile(DEFAULT_ENTITLEMENTS_PATH, "utf8");
    expect(xml).toContain("com.apple.security.cs.allow-jit");
    expect(xml).toContain("com.apple.security.cs.allow-unsigned-executable-memory");
    expect(xml).toContain("com.apple.security.cs.disable-library-validation");
    expect(xml).toContain("com.apple.security.device.camera");
    expect(xml).toContain("com.apple.security.device.audio-input");

    if (process.platform === "darwin") {
      await lintEntitlementsPlist(DEFAULT_ENTITLEMENTS_PATH);
    }
  });
});

describe("release signing config resolution and validation", () => {
  test("defaults to ad-hoc signing with no notarization, stapling, archive, or Gatekeeper", () => {
    const config = resolveReleaseSigningConfig({}, { bundlePath: "/tmp/Yore.app", env: {} });
    expect(config.mode).toBe("adhoc");
    expect(config.identity).toBe("-");
    expect(config.identitySummary).toBeUndefined();
    expect(config.hardenedRuntime).toBe(false);
    expect(config.timestamped).toBe(false);
    expect(config.entitlementsPath).toBeUndefined();
    expect(config.notarize).toBe(false);
    expect(config.staple).toBe(false);
    expect(config.archive).toBeUndefined();
    expect(config.verifyGatekeeper).toBe(false);
  });

  test("resolves Developer ID defaults and environment variables, with CLI flags taking precedence", () => {
    const config = resolveReleaseSigningConfig(
      { notarize: true, archive: "dmg" },
      {
        bundlePath: "/tmp/Yore.app",
        env: {
          YORE_CODESIGN_IDENTITY: DEV_ID,
          YORE_RELEASE_ARCHIVE: "zip",
          YORE_NOTARY_KEYCHAIN_PROFILE: "yore-notary",
        },
      },
    );
    expect(config.mode).toBe("developer-id");
    expect(config.identitySummary).toBe(DEV_ID);
    expect(config.hardenedRuntime).toBe(true);
    expect(config.timestamped).toBe(true);
    expect(config.entitlementsPath).toBe(DEFAULT_ENTITLEMENTS_PATH);
    expect(config.notarize).toBe(true);
    expect(config.staple).toBe(true);
    expect(config.archive).toBe("dmg");
    expect(config.archiveOutput).toBe("/tmp/Yore.dmg");
    expect(config.verifyGatekeeper).toBe(true);
    expect(config.notaryAuth?.kind).toBe("keychain-profile");
  });

  test("rejects invalid option combinations and incomplete credentials", () => {
    expect(() =>
      resolveReleaseSigningConfig(
        { notarize: true, keychainProfile: "p" },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/ad-hoc/i);

    expect(() =>
      resolveReleaseSigningConfig({ staple: true }, { bundlePath: "/tmp/Yore.app", env: {} }),
    ).toThrow(/ad-hoc/i);

    expect(() =>
      resolveReleaseSigningConfig(
        { verifyGatekeeper: true },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/ad-hoc/i);

    expect(() =>
      resolveReleaseSigningConfig(
        { sign: DEV_ID, staple: true },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/--staple requires --notarize/i);

    expect(() =>
      resolveReleaseSigningConfig(
        { sign: DEV_ID, notarize: true, skipGatekeeper: true, keychainProfile: "p" },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/Gatekeeper verification cannot be skipped/i);

    expect(() =>
      resolveReleaseSigningConfig(
        { sign: DEV_ID, notarizeDmg: true, archive: "zip", keychainProfile: "p" },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/--notarize-dmg cannot be combined with --archive zip/i);

    // Live notarization without credentials must fail fast.
    expect(() =>
      resolveReleaseSigningConfig(
        { sign: DEV_ID, notarize: true },
        { bundlePath: "/tmp/Yore.app", env: {} },
      ),
    ).toThrow(/Notarization requires credentials/i);

    // Incomplete API key or Apple ID credentials fail even in dry-run.
    expect(() => resolveNotarizationAuth({ key: "/tmp/AuthKey.p8", keyId: "ABC" }, {})).toThrow(
      /Incomplete App Store Connect API key/i,
    );

    expect(() =>
      resolveNotarizationAuth({ appleId: "dev@example.com", teamId: "TEAM" }, {}),
    ).toThrow(/Incomplete Apple ID/i);

    expect(() => resolveNotarizationAuth({ keychain: "/tmp/login.keychain-db" }, {})).toThrow(
      /--keychain-profile/i,
    );

    // Ambiguous auth modes rejected.
    expect(() =>
      resolveNotarizationAuth(
        {
          keychainProfile: "p",
          key: "/tmp/AuthKey.p8",
          keyId: "KID",
          issuer: "ISS",
        },
        {},
      ),
    ).toThrow(/Ambiguous notarization credentials/i);
  });

  test("redacts passwords in commands and error text", () => {
    const secret = "abcd-efgh-ijkl-mnop";
    const redactedCmd = redactCommand(
      [XCRUN_BIN, "notarytool", "submit", "/tmp/Yore.zip", "--password", secret],
      [secret],
    );
    expect(redactedCmd).not.toContain(secret);
    expect(redactedCmd).toContain("[REDACTED]");

    const redactedMsg = redactText(`failed with --password=${secret} and raw ${secret}`, [secret]);
    expect(redactedMsg).not.toContain(secret);
    expect(redactedMsg).toContain("[REDACTED]");
  });
});

describe("Mach-O discovery and inside-out signing order", () => {
  test("discovers nested Mach-O binaries deepest-first and excludes primary bundle executable and Java classes", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      expect(
        await classifyMachOFile(join(app, "Contents/Resources/runtime/FakeJava.class")),
      ).toBeNull();
      const targets = await discoverSignableTargets(app);
      const relPaths = targets.map((t) => `${t.kind}:${t.relativePath}`);
      expect(relPaths).toEqual([
        "library:Contents/Resources/native/angle/angle/out/YoreMetal/libEGL.dylib",
        "library:Contents/Resources/native/angle/angle/out/YoreMetal/libGLESv2.dylib",
        "library:Contents/Resources/native/libSDL3.dylib",
        "library:Contents/Resources/native/libyore-skia.dylib",
        "executable:Contents/MacOS/yore-helper",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("ad-hoc flow signs inside-out with '-' and no hardened runtime or entitlements", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      /** @type {string[][]} */
      const commands = [];
      const config = resolveReleaseSigningConfig({}, { bundlePath: app, env: {} });
      await signAppBundleInsideOut(app, config, {
        runner(cmd) {
          commands.push(cmd);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });
      // 5 nested targets + 1 outer bundle + 1 codesign --verify
      expect(commands).toHaveLength(7);
      for (const cmd of commands.slice(0, 6)) {
        expect(cmd.slice(0, 4)).toEqual([CODESIGN_BIN, "--force", "--sign", "-"]);
        expect(cmd).not.toContain("--options");
        expect(cmd).not.toContain("--timestamp");
        expect(cmd).not.toContain("--entitlements");
      }
      expect(commands[5]?.at(-1)).toBe(app);
      expect(commands[6]).toEqual([
        CODESIGN_BIN,
        "--verify",
        "--deep",
        "--strict",
        "--verbose=2",
        app,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("Developer ID flow applies hardened runtime + timestamp inside-out, entitlements only on executables/bundle", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      /** @type {string[][]} */
      const commands = [];
      const config = resolveReleaseSigningConfig({ sign: DEV_ID }, { bundlePath: app, env: {} });
      await signAppBundleInsideOut(app, config, {
        runner(cmd) {
          commands.push(cmd);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });

      expect(commands).toHaveLength(7);
      // First 4 are nested dylibs: hardened runtime + timestamp, NO entitlements.
      for (const dylibCmd of commands.slice(0, 4)) {
        expect(dylibCmd).toContain("--timestamp");
        expect(dylibCmd).toContain("--options");
        expect(dylibCmd).toContain("runtime");
        expect(dylibCmd).not.toContain("--entitlements");
      }
      // 5th is nested helper executable: gets entitlements BEFORE outer bundle.
      expect(commands[4]?.at(-1)).toEndWith("Contents/MacOS/yore-helper");
      expect(commands[4]).toContain("--entitlements");
      expect(commands[4]).toContain(DEFAULT_ENTITLEMENTS_PATH);

      // 6th is outer .app bundle: gets entitlements, signed strictly AFTER all nested Mach-Os.
      expect(commands[5]).toEqual([
        CODESIGN_BIN,
        "--force",
        "--sign",
        DEV_ID,
        "--timestamp",
        "--options",
        "runtime",
        "--entitlements",
        DEFAULT_ENTITLEMENTS_PATH,
        app,
      ]);

      // 7th is strict deep verification.
      expect(commands[6]).toEqual([
        CODESIGN_BIN,
        "--verify",
        "--deep",
        "--strict",
        "--verbose=2",
        app,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("notarization, stapling, archiving, and Gatekeeper pipeline", () => {
  test("executes zip notarization (keychain profile), staples .app, re-zips stapled .app, and assesses Gatekeeper", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      const zipPath = join(root, "Yore.zip");
      const config = resolveReleaseSigningConfig(
        {
          sign: DEV_ID,
          notarize: true,
          archive: "zip",
          keychainProfile: "yore-release-profile",
        },
        { bundlePath: app, env: {} },
      );
      const entMeta = await loadEntitlementsMetadata(DEFAULT_ENTITLEMENTS_PATH);
      /** @type {string[][]} */
      const commands = [];
      let dittoCount = 0;

      const result = await executeReleasePipeline({
        bundlePath: app,
        config,
        entitlementsSha256: entMeta.sha256,
        async runner(cmd) {
          commands.push(cmd);
          if (cmd[0] === DITTO_BIN) {
            dittoCount++;
            await writeFile(cmd[5], `zip-bytes-pass-${String(dittoCount)}`);
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd[0] === XCRUN_BIN && cmd[1] === "notarytool" && cmd[2] === "submit") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: "99999999-aaaa-bbbb-cccc-dddddddddddd",
                status: "Accepted",
                message: "Processing complete",
              }),
              stderr: "",
            };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });

      // Verify post-sign pipeline sequence:
      // 0..6: inside-out codesign (5 nested + 1 bundle + 1 verify)
      // 7: ditto submission zip
      // 8: notarytool submit --wait --output-format json --keychain-profile
      // 9: stapler staple Yore.app
      // 10: stapler validate Yore.app
      // 11: ditto re-zip stapled Yore.app
      // 12: spctl --assess --type execute --verbose=4 Yore.app
      expect(commands[7]).toEqual([DITTO_BIN, "-c", "-k", "--keepParent", app, zipPath]);
      expect(commands[8]).toEqual([
        XCRUN_BIN,
        "notarytool",
        "submit",
        zipPath,
        "--wait",
        "--output-format",
        "json",
        "--keychain-profile",
        "yore-release-profile",
      ]);
      expect(commands[9]).toEqual([XCRUN_BIN, "stapler", "staple", app]);
      expect(commands[10]).toEqual([XCRUN_BIN, "stapler", "validate", app]);
      expect(commands[11]).toEqual([DITTO_BIN, "-c", "-k", "--keepParent", app, zipPath]);
      expect(commands[12]).toEqual([
        SPCTL_BIN,
        "--assess",
        "--type",
        "execute",
        "--verbose=4",
        app,
      ]);

      const expectedSha = createHash("sha256").update("zip-bytes-pass-2").digest("hex");
      expect(result.signing).toEqual({
        mode: "developer-id",
        identitySummary: DEV_ID,
        hardenedRuntime: true,
        timestamped: true,
        entitlementsSha256: entMeta.sha256,
        notarized: true,
        submissionId: "99999999-aaaa-bbbb-cccc-dddddddddddd",
        stapled: true,
        gatekeeperAssessed: true,
        archive: {
          format: "zip",
          path: basename(zipPath),
          sha256: expectedSha,
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("executes --notarize-dmg with ASC API key, signs DMG, staples both .app and .dmg, and assesses Gatekeeper", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      const dmgPath = join(root, "Yore.dmg");
      const keyPath = join(root, "AuthKey_TEST123.p8");
      const config = resolveReleaseSigningConfig(
        {
          sign: DEV_ID,
          notarizeDmg: true,
          key: keyPath,
          keyId: "TEST123KEY",
          issuer: "11111111-2222-3333-4444-555555555555",
        },
        { bundlePath: app, env: {} },
      );
      const entMeta = await loadEntitlementsMetadata(DEFAULT_ENTITLEMENTS_PATH);
      /** @type {string[][]} */
      const commands = [];

      const result = await executeReleasePipeline({
        bundlePath: app,
        config,
        entitlementsSha256: entMeta.sha256,
        async runner(cmd) {
          commands.push(cmd);
          if (cmd[0] === HDIUTIL_BIN) {
            await writeFile(cmd.at(-1) ?? "", "dmg-image-bytes");
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd[0] === XCRUN_BIN && cmd[1] === "notarytool" && cmd[2] === "submit") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: "dmg-submission-001",
                status: "Accepted",
              }),
              stderr: "",
            };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });

      // 7: hdiutil create
      expect(commands[7]?.[0]).toBe(HDIUTIL_BIN);
      expect(commands[7]).toContain("-volname");
      expect(commands[7]).toContain("Yore");
      expect(commands[7]?.at(-1)).toBe(dmgPath);
      // 8: codesign dmg (timestamped, no --options runtime, no --entitlements)
      expect(commands[8]).toEqual([
        CODESIGN_BIN,
        "--force",
        "--sign",
        DEV_ID,
        "--timestamp",
        dmgPath,
      ]);
      // 9: notarytool submit dmg with ASC API key
      expect(commands[9]).toEqual([
        XCRUN_BIN,
        "notarytool",
        "submit",
        dmgPath,
        "--wait",
        "--output-format",
        "json",
        "--key",
        keyPath,
        "--key-id",
        "TEST123KEY",
        "--issuer",
        "11111111-2222-3333-4444-555555555555",
      ]);
      // 10-13: staple & validate both .app and .dmg
      expect(commands[10]).toEqual([XCRUN_BIN, "stapler", "staple", app]);
      expect(commands[11]).toEqual([XCRUN_BIN, "stapler", "validate", app]);
      expect(commands[12]).toEqual([XCRUN_BIN, "stapler", "staple", dmgPath]);
      expect(commands[13]).toEqual([XCRUN_BIN, "stapler", "validate", dmgPath]);
      // 14: Gatekeeper assess
      expect(commands[14]).toEqual([
        SPCTL_BIN,
        "--assess",
        "--type",
        "execute",
        "--verbose=4",
        app,
      ]);

      expect(result.signing.archive?.format).toBe("dmg");
      expect(result.signing.archive?.path).toBe("Yore.dmg");
      expect(result.signing.stapled).toBe(true);
      expect(result.signing.gatekeeperAssessed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rejected notarization fetches notarytool log and redacts Apple ID password from errors", async () => {
    const { root, app } = await createSyntheticAppBundle();
    try {
      const secretPassword = "super-secret-app-password-9876";
      const config = resolveReleaseSigningConfig(
        {
          sign: DEV_ID,
          notarize: true,
          appleId: "release@yore.computer",
          teamId: "TEAM123456",
          password: secretPassword,
        },
        { bundlePath: app, env: {} },
      );
      /** @type {string[][]} */
      const commands = [];

      let thrown = "";
      await executeReleasePipeline({
        bundlePath: app,
        config,
        async runner(cmd) {
          commands.push(cmd);
          if (cmd[0] === DITTO_BIN) {
            await writeFile(cmd[5], "zip-bytes");
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd[0] === XCRUN_BIN && cmd[1] === "notarytool" && cmd[2] === "submit") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: "rejected-sub-42",
                status: "Invalid",
                message: "Processing complete",
              }),
              stderr: "",
            };
          }
          if (cmd[0] === XCRUN_BIN && cmd[1] === "notarytool" && cmd[2] === "log") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                status: "Invalid",
                issues: [
                  {
                    severity: "error",
                    path: "Yore.app/Contents/Resources/native/libSDL3.dylib",
                    message: "The binary is not signed with a valid Developer ID certificate.",
                  },
                ],
              }),
              stderr: "",
            };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      }).catch((/** @type {unknown} */ err) => {
        thrown = err instanceof Error ? err.message : String(err);
      });

      expect(thrown).toContain("status=Invalid");
      expect(thrown).toContain("rejected-sub-42");
      expect(thrown).toContain("libSDL3.dylib");
      expect(thrown).not.toContain(secretPassword);
      expect(thrown).toContain("[REDACTED]");

      // Confirm notarytool log was fetched with the submission ID.
      const logCall = commands.find(
        (cmd) => cmd[0] === XCRUN_BIN && cmd[1] === "notarytool" && cmd[2] === "log",
      );
      expect(logCall?.[3]).toBe("rejected-sub-42");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("dry-run plan inspection and CLI argument parsing", () => {
  test("dry-run builds a complete redacted plan without requiring Apple credentials or a built library", async () => {
    const result = await packageCompiledDesktop({
      output: "/tmp/Yore.app",
      sign: DEV_ID,
      notarizeDmg: true,
      dryRun: true,
      env: {},
    });
    expect(result.dryRun).toBe(true);
    if (!result.dryRun) throw new Error("Expected dryRun result");
    expect(result.plan.mode).toBe("developer-id");
    expect(result.plan.hardenedRuntime).toBe(true);
    expect(result.plan.timestamped).toBe(true);
    expect(result.plan.notarize).toBe(true);
    expect(result.plan.notaryAuthMode).toBe("unconfigured");
    expect(result.plan.staple).toBe(true);
    expect(result.plan.verifyGatekeeper).toBe(true);
    expect(result.plan.archive).toEqual({ format: "dmg", path: "/tmp/Yore.dmg" });
    expect(result.plan.entitlements?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.plan.warnings.length).toBeGreaterThan(0);
    expect(result.plan.steps.map((s) => s.phase)).toEqual([
      "sign-nested",
      "sign-bundle",
      "verify-signature",
      "archive",
      "sign-archive",
      "notarize",
      "staple",
      "staple",
      "staple",
      "staple",
      "gatekeeper",
    ]);
  });

  test("dry-run plan redacts Apple ID password when supplied", () => {
    const secret = "never-leak-me-1234";
    const config = resolveReleaseSigningConfig(
      {
        sign: DEV_ID,
        notarize: true,
        dryRun: true,
        appleId: "release@yore.computer",
        teamId: "TEAM123456",
        password: secret,
      },
      { bundlePath: "/tmp/Yore.app", env: {} },
    );
    const plan = buildReleaseSigningPlan({
      bundlePath: "/tmp/Yore.app",
      config,
    });
    const serialized = JSON.stringify(plan);
    expect(serialized).not.toContain(secret);
    expect(serialized).toContain("[REDACTED]");
  });

  test("parsePackageCliArgs parses release signing flags cleanly", () => {
    const parsed = parsePackageCliArgs([
      "--output",
      "/tmp/Yore.app",
      "--sign",
      DEV_ID,
      "--notarize-dmg",
      "--no-staple",
      "--keychain-profile",
      "yore-ci",
      "--record",
      "/tmp/Yore.record.json",
      "--dry-run",
    ]);
    expect(parsed.output).toBe("/tmp/Yore.app");
    expect(parsed.sign).toBe(DEV_ID);
    expect(parsed.notarizeDmg).toBe(true);
    expect(parsed.staple).toBe(false);
    expect(parsed.keychainProfile).toBe("yore-ci");
    expect(parsed.record).toBe("/tmp/Yore.record.json");
    expect(parsed.dryRun).toBe(true);

    const adhoc = parsePackageCliArgs(["--output", "/tmp/Yore.app", "--sign", "-"]);
    expect(adhoc.sign).toBe("-");

    expect(() => parsePackageCliArgs(["--unknown-flag"])).toThrow(/Unknown/i);
    expect(() => parsePackageCliArgs(["--sign", "--notarize"])).toThrow(/Missing value/i);
  });
});
