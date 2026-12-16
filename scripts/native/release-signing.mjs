import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { summarizeSigningIdentity } from "./native-desktop-package-record.mjs";

export const DEFAULT_ENTITLEMENTS_PATH = resolve(
  fileURLToPath(new URL("./entitlements/yore-desktop.plist", import.meta.url)),
);

export const CODESIGN_BIN = "/usr/bin/codesign";
export const XCRUN_BIN = "/usr/bin/xcrun";
export const DITTO_BIN = "/usr/bin/ditto";
export const HDIUTIL_BIN = "/usr/bin/hdiutil";
export const SPCTL_BIN = "/usr/sbin/spctl";
export const PLUTIL_BIN = "/usr/bin/plutil";

const REDACTED = "[REDACTED]";
const MAX_NOTARY_LOG_CHARS = 4000;

/**
 * @typedef {{ exitCode: number, stdout: string, stderr: string }} CommandResult
 * @typedef {(command: string[], options?: { cwd?: string }) => CommandResult | Promise<CommandResult>} CommandRunner
 * @typedef {{ kind: "keychain-profile" | "api-key" | "apple-id", args: string[], secrets: string[] }} NotarizationAuth
 * @typedef {{
 *   sign?: string,
 *   entitlements?: string,
 *   notarize?: boolean,
 *   staple?: boolean,
 *   archive?: "zip" | "dmg",
 *   archiveOutput?: string,
 *   notarizeDmg?: boolean,
 *   verifyGatekeeper?: boolean,
 *   skipGatekeeper?: boolean,
 *   dryRun?: boolean,
 *   record?: string,
 *   keychainProfile?: string,
 *   keychain?: string,
 *   key?: string,
 *   keyId?: string,
 *   issuer?: string,
 *   appleId?: string,
 *   teamId?: string,
 *   password?: string,
 * }} ReleaseSigningInput
 * @typedef {{
 *   mode: "adhoc" | "developer-id",
 *   identity: string,
 *   identitySummary: string | undefined,
 *   hardenedRuntime: boolean,
 *   timestamped: boolean,
 *   entitlementsPath: string | undefined,
 *   notarize: boolean,
 *   staple: boolean,
 *   archive: "zip" | "dmg" | undefined,
 *   archiveOutput: string | undefined,
 *   notarizeDmg: boolean,
 *   verifyGatekeeper: boolean,
 *   dryRun: boolean,
 *   recordPath: string | undefined,
 *   notaryAuth: NotarizationAuth | null,
 * }} ResolvedReleaseSigningConfig
 * @typedef {{
 *   path: string,
 *   relativePath: string,
 *   kind: "library" | "executable",
 *   depth: number,
 * }} SignableTarget
 */

/**
 * Default synchronous process runner backed by Bun.spawnSync.
 * @param {string[]} command
 * @param {{ cwd?: string }} [options]
 * @returns {CommandResult}
 */
export function defaultCommandRunner(command, options) {
  const result = Bun.spawnSync(command, {
    cwd: options?.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

/**
 * Scrub secret values and `--password` arguments from freeform text.
 * @param {string} text
 * @param {readonly string[]} [secrets]
 * @returns {string}
 */
export function redactText(text, secrets = []) {
  let out = text.replace(/(--password(?:=|\s+))(\S+)/g, `$1${REDACTED}`);
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join(REDACTED);
  }
  return out;
}

/**
 * Return a copy of a command array with passwords and secrets redacted.
 * @param {readonly string[]} command
 * @param {readonly string[]} [secrets]
 * @returns {string[]}
 */
export function redactCommand(command, secrets = []) {
  /** @type {string[]} */
  const redacted = [];
  for (let i = 0; i < command.length; i++) {
    const arg = command[i];
    if (arg === "--password" || arg === "-p") {
      redacted.push(arg);
      if (i + 1 < command.length) {
        redacted.push(REDACTED);
        i++;
      }
      continue;
    }
    if (arg.startsWith("--password=")) {
      redacted.push(`--password=${REDACTED}`);
      continue;
    }
    redacted.push(redactText(arg, secrets));
  }
  return redacted;
}

/**
 * @param {CommandRunner} runner
 * @param {string[]} command
 * @param {{ cwd?: string, secrets?: readonly string[], label?: string }} [options]
 * @returns {Promise<CommandResult>}
 */
async function execChecked(runner, command, options = {}) {
  const secrets = options.secrets ?? [];
  const result = await runner(command, { cwd: options.cwd });
  if (result.exitCode !== 0) {
    const safeCmd = redactCommand(command, secrets).join(" ");
    const detail = redactText((result.stderr || result.stdout).trim(), secrets);
    const prefix = options.label ? `${options.label} failed` : `${String(command[0])} failed`;
    throw new Error(
      `${prefix} (exit ${String(result.exitCode)}): ${safeCmd}${detail ? `\n${detail}` : ""}`,
    );
  }
  return result;
}

/**
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function nonEmpty(value) {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolve notarization authentication from CLI options and environment variables.
 * Supports keychain profile, App Store Connect API key, or Apple ID + app-specific password.
 * @param {ReleaseSigningInput} input
 * @param {Record<string, string | undefined>} [env]
 * @returns {NotarizationAuth | null}
 */
export function resolveNotarizationAuth(input, env = process.env) {
  const keychainProfile = nonEmpty(input.keychainProfile ?? env.YORE_NOTARY_KEYCHAIN_PROFILE);
  const keychain = nonEmpty(input.keychain ?? env.YORE_NOTARY_KEYCHAIN);

  const keyPath = nonEmpty(input.key ?? env.YORE_NOTARY_KEY_PATH);
  const keyId = nonEmpty(input.keyId ?? env.YORE_NOTARY_KEY_ID);
  const issuer = nonEmpty(input.issuer ?? env.YORE_NOTARY_ISSUER);

  const appleId = nonEmpty(input.appleId ?? env.YORE_NOTARY_APPLE_ID);
  const teamId = nonEmpty(input.teamId ?? env.YORE_NOTARY_TEAM_ID);
  const password = nonEmpty(input.password ?? env.YORE_NOTARY_PASSWORD);

  const hasKeychain = Boolean(keychainProfile || keychain);
  const hasApiKey = Boolean(keyPath || keyId || issuer);
  const hasAppleId = Boolean(appleId || teamId || password);

  if (keychain && !keychainProfile) {
    throw new Error(
      "--keychain / YORE_NOTARY_KEYCHAIN requires --keychain-profile / YORE_NOTARY_KEYCHAIN_PROFILE",
    );
  }
  if (hasApiKey && (!keyPath || !keyId || !issuer)) {
    const missing = [
      !keyPath ? "--key / YORE_NOTARY_KEY_PATH" : null,
      !keyId ? "--key-id / YORE_NOTARY_KEY_ID" : null,
      !issuer ? "--issuer / YORE_NOTARY_ISSUER" : null,
    ].filter((item) => item !== null);
    throw new Error(
      `Incomplete App Store Connect API key credentials; missing ${missing.join(", ")}`,
    );
  }
  if (hasAppleId && (!appleId || !teamId || !password)) {
    const missing = [
      !appleId ? "--apple-id / YORE_NOTARY_APPLE_ID" : null,
      !teamId ? "--team-id / YORE_NOTARY_TEAM_ID" : null,
      !password ? "--password / YORE_NOTARY_PASSWORD" : null,
    ].filter((item) => item !== null);
    throw new Error(`Incomplete Apple ID notarization credentials; missing ${missing.join(", ")}`);
  }

  const configuredCount = [hasKeychain, hasApiKey, hasAppleId].filter(Boolean).length;
  if (configuredCount > 1) {
    throw new Error(
      "Ambiguous notarization credentials: configure only one of keychain profile, App Store Connect API key, or Apple ID",
    );
  }

  if (hasKeychain && keychainProfile) {
    return {
      kind: "keychain-profile",
      args: [
        "--keychain-profile",
        keychainProfile,
        ...(keychain ? ["--keychain", resolve(keychain)] : []),
      ],
      secrets: [],
    };
  }
  if (hasApiKey && keyPath && keyId && issuer) {
    return {
      kind: "api-key",
      args: ["--key", resolve(keyPath), "--key-id", keyId, "--issuer", issuer],
      secrets: [],
    };
  }
  if (hasAppleId && appleId && teamId && password) {
    return {
      kind: "apple-id",
      args: ["--apple-id", appleId, "--team-id", teamId, "--password", password],
      secrets: [password],
    };
  }
  return null;
}

/**
 * Derive default archive path next to a `.app` bundle.
 * @param {string} bundlePath
 * @param {"zip" | "dmg"} format
 * @returns {string}
 */
export function defaultArchiveOutputPath(bundlePath, format) {
  const resolved = resolve(bundlePath);
  const stem = resolved.endsWith(".app") ? resolved.slice(0, -4) : resolved;
  return `${stem}.${format}`;
}

/**
 * Validate and resolve all release signing, notarization, stapling, archiving,
 * and Gatekeeper verification options from CLI flags and environment variables.
 * @param {ReleaseSigningInput} input
 * @param {{ bundlePath: string, env?: Record<string, string | undefined> }} context
 * @returns {ResolvedReleaseSigningConfig}
 */
export function resolveReleaseSigningConfig(input, context) {
  const env = context.env ?? process.env;
  const rawIdentity = input.sign ?? env.YORE_CODESIGN_IDENTITY ?? "-";
  const identity = rawIdentity.trim();
  if (!identity) {
    throw new Error("Signing identity must not be empty");
  }
  const identitySummary = summarizeSigningIdentity(identity);
  /** @type {"adhoc" | "developer-id"} */
  const mode = identity === "-" ? "adhoc" : "developer-id";

  const dryRun = Boolean(input.dryRun);
  const notarizeDmg = Boolean(input.notarizeDmg);
  const rawArchive = input.archive ?? nonEmpty(env.YORE_RELEASE_ARCHIVE);
  if (rawArchive !== undefined && rawArchive !== "zip" && rawArchive !== "dmg") {
    throw new Error(`Unsupported archive format "${rawArchive}"; expected "zip" or "dmg"`);
  }
  if (notarizeDmg && rawArchive === "zip") {
    throw new Error("--notarize-dmg cannot be combined with --archive zip");
  }

  const notarize = Boolean(input.notarize) || notarizeDmg;
  /** @type {"zip" | "dmg" | undefined} */
  const archive = rawArchive ?? (notarizeDmg ? "dmg" : notarize ? "zip" : undefined);
  const staple = input.staple ?? notarize;

  if (mode === "adhoc") {
    if (notarize) {
      throw new Error(
        "Cannot notarize with ad-hoc signing (--sign -); provide a Developer ID Application identity via --sign or YORE_CODESIGN_IDENTITY",
      );
    }
    if (staple) {
      throw new Error("Cannot staple with ad-hoc signing (--sign -)");
    }
    if (input.verifyGatekeeper === true) {
      throw new Error(
        "Cannot run Gatekeeper verification (--verify-gatekeeper) with ad-hoc signing (--sign -)",
      );
    }
  }

  if (staple && !notarize) {
    throw new Error("--staple requires --notarize");
  }

  if (input.verifyGatekeeper === true && input.skipGatekeeper === true) {
    throw new Error("Cannot specify both --verify-gatekeeper and --skip-gatekeeper");
  }
  if (notarize && input.skipGatekeeper === true) {
    throw new Error(
      "Gatekeeper verification cannot be skipped when --notarize is enabled; --skip-gatekeeper is only allowed for non-notarized or ad-hoc builds",
    );
  }

  const verifyGatekeeper =
    input.skipGatekeeper === true ? false : (input.verifyGatekeeper ?? notarize);

  const hardenedRuntime = mode === "developer-id";
  const timestamped = mode === "developer-id";

  const rawEntitlements = nonEmpty(input.entitlements ?? env.YORE_CODESIGN_ENTITLEMENTS);
  const entitlementsPath =
    rawEntitlements !== undefined
      ? resolve(rawEntitlements)
      : mode === "developer-id"
        ? DEFAULT_ENTITLEMENTS_PATH
        : undefined;

  const archiveOutput =
    archive !== undefined
      ? resolve(input.archiveOutput ?? defaultArchiveOutputPath(context.bundlePath, archive))
      : undefined;

  const notaryAuth = resolveNotarizationAuth(input, env);
  if (notarize && !notaryAuth && !dryRun) {
    throw new Error(
      "Notarization requires credentials: configure --keychain-profile (YORE_NOTARY_KEYCHAIN_PROFILE), " +
        "App Store Connect API key (--key/--key-id/--issuer or YORE_NOTARY_KEY_PATH/YORE_NOTARY_KEY_ID/YORE_NOTARY_ISSUER), " +
        "or Apple ID (--apple-id/--team-id/--password or YORE_NOTARY_APPLE_ID/YORE_NOTARY_TEAM_ID/YORE_NOTARY_PASSWORD)",
    );
  }

  const recordPath = nonEmpty(input.record) ? resolve(String(input.record)) : undefined;

  return {
    mode,
    identity,
    identitySummary,
    hardenedRuntime,
    timestamped,
    entitlementsPath,
    notarize,
    staple,
    archive,
    archiveOutput,
    notarizeDmg,
    verifyGatekeeper,
    dryRun,
    recordPath,
    notaryAuth,
  };
}

/**
 * Compute SHA-256 hex digest of a file.
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export async function sha256File(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

/**
 * Read, sanity-check XML structure, and hash an entitlements plist.
 * @param {string} entitlementsPath
 * @returns {Promise<{ path: string, sha256: string }>}
 */
export async function loadEntitlementsMetadata(entitlementsPath) {
  const resolved = resolve(entitlementsPath);
  const bytes = await readFile(resolved);
  const text = bytes.toString("utf8");
  assert.ok(
    text.includes("<plist") && text.includes("<dict>"),
    `Invalid entitlements plist XML: ${resolved}`,
  );
  return {
    path: resolved,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/**
 * Validate an entitlements plist using macOS `plutil -lint`.
 * @param {string} entitlementsPath
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function lintEntitlementsPlist(entitlementsPath, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  await execChecked(runner, [PLUTIL_BIN, "-lint", resolve(entitlementsPath)], {
    cwd: options.cwd,
    label: "plutil -lint",
  });
}

/**
 * Inspect the leading bytes of a file to classify Mach-O binaries without spawning `file`.
 * Returns `"executable"`, `"library"`, or `null` for non-Mach-O files.
 * @param {string} filePath
 * @returns {Promise<"executable" | "library" | null>}
 */
export async function classifyMachOFile(filePath) {
  let handle;
  try {
    handle = await open(filePath, "r");
    const header = Buffer.alloc(32);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < 16) return null;

    const magicBE = header.readUInt32BE(0);
    let filetype = null;
    if (magicBE === 0xfeedface || magicBE === 0xfeedfacf) {
      filetype = header.readUInt32BE(12);
    } else if (magicBE === 0xcefaedfe || magicBE === 0xcffaedfe) {
      filetype = header.readUInt32LE(12);
    } else if (
      magicBE === 0xcafebabe ||
      magicBE === 0xbebafeca ||
      magicBE === 0xcafebabf ||
      magicBE === 0xbfbafeca
    ) {
      const littleEndian = magicBE === 0xbebafeca || magicBE === 0xbfbafeca;
      const archCount = littleEndian ? header.readUInt32LE(4) : header.readUInt32BE(4);
      // Distinguish Mach-O universal headers (small slice counts) from Java .class files (0xCAFEBABE + major >= 45).
      if (archCount < 1 || archCount > 32) return null;
      const sliceOffset =
        magicBE === 0xcafebabe
          ? bytesRead >= 20
            ? header.readUInt32BE(16)
            : 0
          : magicBE === 0xbebafeca
            ? bytesRead >= 20
              ? header.readUInt32LE(16)
              : 0
            : 0;
      if (sliceOffset > 0) {
        const sliceHeader = Buffer.alloc(16);
        const sliceRead = await handle.read(sliceHeader, 0, sliceHeader.length, sliceOffset);
        if (sliceRead.bytesRead === 16) {
          const sliceMagic = sliceHeader.readUInt32BE(0);
          if (sliceMagic === 0xfeedface || sliceMagic === 0xfeedfacf) {
            filetype = sliceHeader.readUInt32BE(12);
          } else if (sliceMagic === 0xcefaedfe || sliceMagic === 0xcffaedfe) {
            filetype = sliceHeader.readUInt32LE(12);
          }
        }
      }
      if (filetype === null) {
        return /\.(?:dylib|so|node)$/i.test(filePath) ? "library" : "executable";
      }
    } else {
      return null;
    }

    // Mach-O filetype constants: MH_EXECUTE = 2, MH_DYLIB = 6, MH_BUNDLE = 8.
    if (filetype === 2) return "executable";
    if (filetype === 6 || filetype === 8) return "library";
    return /\.(?:dylib|so|node)$/i.test(filePath) ? "library" : "executable";
  } finally {
    await handle?.close();
  }
}

/**
 * Read CFBundleExecutable from Contents/Info.plist if present.
 * @param {string} bundlePath
 * @returns {Promise<string | undefined>}
 */
async function readBundleExecutableName(bundlePath) {
  try {
    const plist = await readFile(join(bundlePath, "Contents/Info.plist"), "utf8");
    const match = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Discover all nested Mach-O files under `<bundle>/Contents` in strict inside-out signing order:
 * deepest paths first, libraries before executables at equal depth, deterministic lexical tie-break.
 * Excludes the bundle's primary `Contents/MacOS/<CFBundleExecutable>` binary, which is signed
 * when signing the outer `.app` bundle.
 * @param {string} bundlePath
 * @returns {Promise<SignableTarget[]>}
 */
export async function discoverSignableTargets(bundlePath) {
  const contentsDir = join(resolve(bundlePath), "Contents");
  const mainExecutable = await readBundleExecutableName(bundlePath);
  const mainRelPath = mainExecutable ? `Contents/MacOS/${mainExecutable}` : undefined;

  /** @type {SignableTarget[]} */
  const targets = [];

  /** @param {string} directory */
  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name === "_CodeSignature") continue;
      const fullPath = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(resolve(bundlePath), fullPath).replaceAll("\\", "/");
      if (rel === mainRelPath) continue;
      const kind = await classifyMachOFile(fullPath);
      if (!kind) continue;
      targets.push({
        path: fullPath,
        relativePath: rel,
        kind,
        depth: rel.split("/").length,
      });
    }
  }

  await walk(contentsDir);

  targets.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth;
    if (a.kind !== b.kind) return a.kind === "library" ? -1 : 1;
    return a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0;
  });

  return targets;
}

/**
 * Build the exact `codesign` argv for a library, nested executable, `.app` bundle, or `.dmg`.
 * Plain dylibs and DMGs never receive `--entitlements`; DMGs never receive `--options runtime`.
 * @param {{
 *   target: string,
 *   kind: "library" | "executable" | "bundle" | "dmg",
 *   config: ResolvedReleaseSigningConfig,
 * }} params
 * @returns {string[]}
 */
export function buildCodesignCommand({ target, kind, config }) {
  /** @type {string[]} */
  const args = [CODESIGN_BIN, "--force", "--sign", config.identity];
  if (config.timestamped) {
    args.push("--timestamp");
  }
  if (config.hardenedRuntime && kind !== "dmg") {
    args.push("--options", "runtime");
  }
  if (config.entitlementsPath && (kind === "executable" || kind === "bundle")) {
    args.push("--entitlements", config.entitlementsPath);
  }
  args.push(target);
  return args;
}

/**
 * Sign all nested Mach-O libraries and helpers inside-out, sign the outer `.app` bundle,
 * and verify the sealed bundle strictly. `beforeSeal` runs between the two, when the
 * nested code has its shipped bytes and the bundle's resources can still change.
 * @param {string} bundlePath
 * @param {ResolvedReleaseSigningConfig} config
 * @param {{
 *   runner?: CommandRunner,
 *   cwd?: string,
 *   nestedTargets?: SignableTarget[],
 *   beforeSeal?: (signed: SignableTarget[]) => Promise<void>,
 * }} [options]
 * @returns {Promise<{ signedTargets: SignableTarget[] }>}
 */
export async function signAppBundleInsideOut(bundlePath, config, options = {}) {
  const { signedTargets } = await signNestedCode(bundlePath, config, options);
  await options.beforeSeal?.(signedTargets);
  await sealAppBundle(bundlePath, config, options);
  return { signedTargets };
}

/**
 * Sign every nested Mach-O library and helper inside-out, leaving the outer
 * `.app` unsealed. Signing rewrites a file's bytes, so a hash of a nested
 * library is only the shipped one once this has run.
 * @param {string} bundlePath
 * @param {ResolvedReleaseSigningConfig} config
 * @param {{ runner?: CommandRunner, cwd?: string, nestedTargets?: SignableTarget[] }} [options]
 * @returns {Promise<{ signedTargets: SignableTarget[] }>}
 */
export async function signNestedCode(bundlePath, config, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolvedBundle = resolve(bundlePath);
  const nestedTargets = options.nestedTargets ?? (await discoverSignableTargets(resolvedBundle));

  for (const target of nestedTargets) {
    const command = buildCodesignCommand({
      target: target.path,
      kind: target.kind,
      config,
    });
    await execChecked(runner, command, {
      cwd: options.cwd,
      label: `codesign (${target.relativePath})`,
    });
  }
  return { signedTargets: nestedTargets };
}

/**
 * Sign the outer `.app` bundle, sealing its resources, and verify it strictly.
 * @param {string} bundlePath
 * @param {ResolvedReleaseSigningConfig} config
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function sealAppBundle(bundlePath, config, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolvedBundle = resolve(bundlePath);
  const bundleCommand = buildCodesignCommand({
    target: resolvedBundle,
    kind: "bundle",
    config,
  });
  await execChecked(runner, bundleCommand, {
    cwd: options.cwd,
    label: "codesign (bundle)",
  });

  await execChecked(
    runner,
    [CODESIGN_BIN, "--verify", "--deep", "--strict", "--verbose=2", resolvedBundle],
    {
      cwd: options.cwd,
      label: "codesign --verify",
    },
  );
}

/**
 * Create a `.zip` archive preserving parent directory (`Yore.app`) via `ditto`.
 * @param {string} bundlePath
 * @param {string} zipPath
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function createZipArchive(bundlePath, zipPath, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolvedZip = resolve(zipPath);
  await mkdir(dirname(resolvedZip), { recursive: true });
  await rm(resolvedZip, { force: true });
  await execChecked(
    runner,
    [DITTO_BIN, "-c", "-k", "--keepParent", resolve(bundlePath), resolvedZip],
    {
      cwd: options.cwd,
      label: "ditto zip archive",
    },
  );
  return resolvedZip;
}

/**
 * Create a compressed `.dmg` disk image containing `<BundleName>.app` via `hdiutil`,
 * and sign the `.dmg` when Developer ID signing is enabled.
 * @param {string} bundlePath
 * @param {string} dmgPath
 * @param {ResolvedReleaseSigningConfig} config
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function createDmgArchive(bundlePath, dmgPath, config, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolvedBundle = resolve(bundlePath);
  const resolvedDmg = resolve(dmgPath);
  await mkdir(dirname(resolvedDmg), { recursive: true });
  await rm(resolvedDmg, { force: true });

  const stageDir = await mkdtemp(join(dirname(resolvedDmg), ".yore-dmg-stage-"));
  try {
    const bundleName = basename(resolvedBundle);
    const volumeName = bundleName.endsWith(".app") ? bundleName.slice(0, -4) : bundleName;
    await cp(resolvedBundle, join(stageDir, bundleName), {
      recursive: true,
      verbatimSymlinks: true,
    });
    await execChecked(
      runner,
      [
        HDIUTIL_BIN,
        "create",
        "-volname",
        volumeName,
        "-srcfolder",
        stageDir,
        "-ov",
        "-format",
        "UDZO",
        resolvedDmg,
      ],
      {
        cwd: options.cwd,
        label: "hdiutil create dmg",
      },
    );
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }

  if (config.mode === "developer-id") {
    const signCmd = buildCodesignCommand({ target: resolvedDmg, kind: "dmg", config });
    await execChecked(runner, signCmd, {
      cwd: options.cwd,
      label: "codesign (dmg)",
    });
  }

  return resolvedDmg;
}

const notarySubmitResponseSchema = z.looseObject({
  id: z.string().min(1),
  status: z.string().min(1),
  message: z.string().optional(),
});

/**
 * Parse notarytool JSON response if valid JSON matching the expected structure.
 * @param {string} stdout
 * @returns {z.infer<typeof notarySubmitResponseSchema> | null}
 */
function parseNotaryJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = notarySubmitResponseSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Submit an archive to Apple's notarization service (`xcrun notarytool submit --wait --output-format json`).
 * On non-Accepted status, automatically fetches `xcrun notarytool log <id>` for actionable diagnostics.
 * All credential secrets are redacted from error messages.
 * @param {string} archivePath
 * @param {NotarizationAuth} auth
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 * @returns {Promise<{ submissionId: string, status: string, message?: string }>}
 */
export async function submitForNotarization(archivePath, auth, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const submitCmd = [
    XCRUN_BIN,
    "notarytool",
    "submit",
    resolve(archivePath),
    "--wait",
    "--output-format",
    "json",
    ...auth.args,
  ];
  const result = await runner(submitCmd, { cwd: options.cwd });
  const parsed = parseNotaryJson(result.stdout);

  if (result.exitCode === 0 && parsed && parsed.status === "Accepted") {
    return {
      submissionId: parsed.id,
      status: parsed.status,
      ...(parsed.message ? { message: parsed.message } : {}),
    };
  }

  let logSummary = "";
  if (parsed?.id) {
    const logCmd = [XCRUN_BIN, "notarytool", "log", parsed.id, ...auth.args];
    try {
      const logResult = await runner(logCmd, { cwd: options.cwd });
      const rawLog = (logResult.stdout || logResult.stderr).trim();
      if (rawLog) {
        const redacted = redactText(rawLog, auth.secrets);
        logSummary =
          redacted.length > MAX_NOTARY_LOG_CHARS
            ? redacted.slice(0, MAX_NOTARY_LOG_CHARS) + "\n...[truncated]"
            : redacted;
      }
    } catch (logError) {
      const message = logError instanceof Error ? logError.message : String(logError);
      logSummary = `Failed to retrieve notarytool log: ${redactText(message, auth.secrets)}`;
    }
  }

  const safeCmd = redactCommand(submitCmd, auth.secrets).join(" ");
  const statusDetail = parsed
    ? `status=${parsed.status}, submissionId=${parsed.id}${parsed.message ? `, message=${redactText(parsed.message, auth.secrets)}` : ""}`
    : `exit=${String(result.exitCode)}, output=${redactText((result.stderr || result.stdout).trim(), auth.secrets)}`;

  throw new Error(
    `Apple notarization failed (${statusDetail})\nCommand: ${safeCmd}` +
      (logSummary ? `\nNotary log:\n${logSummary}` : ""),
  );
}

/**
 * Staple and validate an Apple notarization ticket on a `.app` or `.dmg`.
 * @param {string} targetPath
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function stapleAndValidate(targetPath, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolved = resolve(targetPath);
  await execChecked(runner, [XCRUN_BIN, "stapler", "staple", resolved], {
    cwd: options.cwd,
    label: `stapler staple (${basename(resolved)})`,
  });
  await execChecked(runner, [XCRUN_BIN, "stapler", "validate", resolved], {
    cwd: options.cwd,
    label: `stapler validate (${basename(resolved)})`,
  });
}

/**
 * Assess a signed/notarized `.app` bundle with Gatekeeper (`spctl --assess`).
 * @param {string} bundlePath
 * @param {{ runner?: CommandRunner, cwd?: string }} [options]
 */
export async function assessGatekeeper(bundlePath, options = {}) {
  const runner = options.runner ?? defaultCommandRunner;
  const resolved = resolve(bundlePath);
  await execChecked(runner, [SPCTL_BIN, "--assess", "--type", "execute", "--verbose=4", resolved], {
    cwd: options.cwd,
    label: "spctl Gatekeeper assessment",
  });
}

/**
 * Build a deterministic, redacted execution plan for `--dry-run` or CI inspection
 * without requiring live Apple credentials or executing external commands.
 * @param {{
 *   bundlePath: string,
 *   config: ResolvedReleaseSigningConfig,
 *   entitlementsSha256?: string,
 *   nestedTargets?: readonly SignableTarget[],
 * }} params
 */
export function buildReleaseSigningPlan({
  bundlePath,
  config,
  entitlementsSha256,
  nestedTargets = [],
}) {
  const resolvedBundle = resolve(bundlePath);
  const secrets = config.notaryAuth?.secrets ?? [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {Array<{ phase: string, description: string, command: string[] }>} */
  const steps = [];

  if (nestedTargets.length > 0) {
    for (const target of nestedTargets) {
      steps.push({
        phase: "sign-nested",
        description: `Sign nested ${target.kind}: ${target.relativePath}`,
        command: redactCommand(
          buildCodesignCommand({ target: target.path, kind: target.kind, config }),
          secrets,
        ),
      });
    }
  } else {
    steps.push({
      phase: "sign-nested",
      description:
        "Discover and sign all nested Mach-O libraries and helpers under Contents/ (deepest first; dylibs without entitlements, helpers with entitlements)",
      command: redactCommand(
        buildCodesignCommand({
          target: join(resolvedBundle, "Contents/Resources/native/<nested-macho>"),
          kind: "library",
          config,
        }),
        secrets,
      ),
    });
  }

  steps.push({
    phase: "sign-bundle",
    description: `Sign outer app bundle (${config.mode})`,
    command: redactCommand(
      buildCodesignCommand({ target: resolvedBundle, kind: "bundle", config }),
      secrets,
    ),
  });

  steps.push({
    phase: "verify-signature",
    description: "Verify deep strict code signature",
    command: [CODESIGN_BIN, "--verify", "--deep", "--strict", "--verbose=2", resolvedBundle],
  });

  if (config.archive === "zip" && config.archiveOutput) {
    steps.push({
      phase: "archive",
      description: config.notarize
        ? "Create submission .zip archive via ditto"
        : "Create distributable .zip archive via ditto",
      command: [DITTO_BIN, "-c", "-k", "--keepParent", resolvedBundle, config.archiveOutput],
    });
  } else if (config.archive === "dmg" && config.archiveOutput) {
    const bundleName = basename(resolvedBundle);
    const volumeName = bundleName.endsWith(".app") ? bundleName.slice(0, -4) : bundleName;
    steps.push({
      phase: "archive",
      description: "Create compressed .dmg image via hdiutil",
      command: [
        HDIUTIL_BIN,
        "create",
        "-volname",
        volumeName,
        "-srcfolder",
        "<dmg-staging-dir>",
        "-ov",
        "-format",
        "UDZO",
        config.archiveOutput,
      ],
    });
    if (config.mode === "developer-id") {
      steps.push({
        phase: "sign-archive",
        description: "Sign .dmg with Developer ID + secure timestamp",
        command: redactCommand(
          buildCodesignCommand({ target: config.archiveOutput, kind: "dmg", config }),
          secrets,
        ),
      });
    }
  }

  if (config.notarize && config.archiveOutput) {
    const authArgs = config.notaryAuth ? config.notaryAuth.args : ["<notarytool-auth-flags>"];
    if (!config.notaryAuth) {
      warnings.push(
        "No notarization credentials configured (allowed in --dry-run; required for live --notarize)",
      );
    }
    steps.push({
      phase: "notarize",
      description: "Submit archive to Apple notary service and wait for acceptance",
      command: redactCommand(
        [
          XCRUN_BIN,
          "notarytool",
          "submit",
          config.archiveOutput,
          "--wait",
          "--output-format",
          "json",
          ...authArgs,
        ],
        secrets,
      ),
    });

    if (config.staple) {
      steps.push({
        phase: "staple",
        description: "Staple notarization ticket to .app bundle",
        command: [XCRUN_BIN, "stapler", "staple", resolvedBundle],
      });
      steps.push({
        phase: "staple",
        description: "Validate stapled ticket on .app bundle",
        command: [XCRUN_BIN, "stapler", "validate", resolvedBundle],
      });

      if (config.archive === "dmg") {
        steps.push({
          phase: "staple",
          description: "Staple notarization ticket to .dmg image",
          command: [XCRUN_BIN, "stapler", "staple", config.archiveOutput],
        });
        steps.push({
          phase: "staple",
          description: "Validate stapled ticket on .dmg image",
          command: [XCRUN_BIN, "stapler", "validate", config.archiveOutput],
        });
      } else if (config.archive === "zip") {
        steps.push({
          phase: "rearchive-stapled",
          description: "Rebuild distributable .zip from stapled .app bundle",
          command: [DITTO_BIN, "-c", "-k", "--keepParent", resolvedBundle, config.archiveOutput],
        });
      }
    }
  }

  if (config.verifyGatekeeper) {
    steps.push({
      phase: "gatekeeper",
      description: "Assess bundle with macOS Gatekeeper (spctl)",
      command: [SPCTL_BIN, "--assess", "--type", "execute", "--verbose=4", resolvedBundle],
    });
  }

  return {
    dryRun: config.dryRun,
    bundle: resolvedBundle,
    mode: config.mode,
    identitySummary: config.identitySummary ?? null,
    hardenedRuntime: config.hardenedRuntime,
    timestamped: config.timestamped,
    entitlements: config.entitlementsPath
      ? {
          path: config.entitlementsPath,
          ...(entitlementsSha256 ? { sha256: entitlementsSha256 } : {}),
        }
      : null,
    notarize: config.notarize,
    notaryAuthMode: config.notaryAuth
      ? config.notaryAuth.kind
      : config.notarize
        ? "unconfigured"
        : null,
    staple: config.staple,
    verifyGatekeeper: config.verifyGatekeeper,
    archive:
      config.archive && config.archiveOutput
        ? { format: config.archive, path: config.archiveOutput }
        : null,
    warnings,
    steps,
  };
}

/**
 * Execute the full release signing, archiving, notarization, stapling, and Gatekeeper
 * verification pipeline on a staged or finalized `.app` bundle. `beforeSeal` runs once
 * the nested code is signed and before the bundle is sealed: the place to record hashes
 * of the nested code as it ships.
 * @param {{
 *   bundlePath: string,
 *   config: ResolvedReleaseSigningConfig,
 *   entitlementsSha256?: string,
 *   runner?: CommandRunner,
 *   cwd?: string,
 *   beforeSeal?: (signed: SignableTarget[]) => Promise<void>,
 * }} params
 */
export async function executeReleasePipeline({
  bundlePath,
  config,
  entitlementsSha256,
  runner = defaultCommandRunner,
  cwd,
  beforeSeal,
}) {
  const resolvedBundle = resolve(bundlePath);
  const { signedTargets } = await signAppBundleInsideOut(resolvedBundle, config, {
    runner,
    cwd,
    beforeSeal,
  });

  /** @type {string | undefined} */
  let archivePath;
  if (config.archive === "zip" && config.archiveOutput) {
    archivePath = await createZipArchive(resolvedBundle, config.archiveOutput, { runner, cwd });
  } else if (config.archive === "dmg" && config.archiveOutput) {
    archivePath = await createDmgArchive(resolvedBundle, config.archiveOutput, config, {
      runner,
      cwd,
    });
  }

  let notarized = false;
  /** @type {string | undefined} */
  let submissionId;
  let stapled = false;

  if (config.notarize) {
    assert.ok(config.notaryAuth, "Notarization credentials are required for live notarization");
    assert.ok(archivePath, "Notarization requires a submission archive");
    const submission = await submitForNotarization(archivePath, config.notaryAuth, { runner, cwd });
    notarized = true;
    submissionId = submission.submissionId;

    if (config.staple) {
      await stapleAndValidate(resolvedBundle, { runner, cwd });
      if (config.archive === "dmg") {
        await stapleAndValidate(archivePath, { runner, cwd });
      } else if (config.archive === "zip") {
        // Zip files cannot carry a stapled ticket directly; re-zip the stapled .app for distribution.
        archivePath = await createZipArchive(resolvedBundle, archivePath, { runner, cwd });
      }
      stapled = true;
    }
  }

  let gatekeeperAssessed = false;
  if (config.verifyGatekeeper) {
    await assessGatekeeper(resolvedBundle, { runner, cwd });
    gatekeeperAssessed = true;
  }

  /** @type {{ format: "zip" | "dmg", path: string, sha256: string } | undefined} */
  let archiveRecord;
  if (config.archive && archivePath) {
    const info = await stat(archivePath);
    assert.ok(info.isFile(), `Expected archive file at ${archivePath}`);
    archiveRecord = {
      format: config.archive,
      path: basename(archivePath),
      sha256: await sha256File(archivePath),
    };
  }

  return {
    signedTargets,
    archiveOutput: archivePath,
    signing: {
      mode: config.mode,
      ...(config.identitySummary !== undefined ? { identitySummary: config.identitySummary } : {}),
      hardenedRuntime: config.hardenedRuntime,
      timestamped: config.timestamped,
      ...(entitlementsSha256 !== undefined ? { entitlementsSha256 } : {}),
      notarized,
      ...(submissionId !== undefined ? { submissionId } : {}),
      stapled,
      gatekeeperAssessed,
      ...(archiveRecord !== undefined ? { archive: archiveRecord } : {}),
    },
  };
}
