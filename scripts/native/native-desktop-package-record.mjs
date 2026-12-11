import { z } from "zod";

export const PACKAGE_RECORD_SCHEMA_VERSION = 1;

const sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, "Expected 64-character lowercase SHA-256 hex digest");

export const signingModeSchema = z.enum(["adhoc", "developer-id"]);
export const releaseArchiveFormatSchema = z.enum(["zip", "dmg"]);
export const packageClassificationSchema = z.enum([
  "adhoc-local-compiled-desktop",
  "signed-release-compiled-desktop",
  "notarized-release-compiled-desktop",
]);

export const releaseArchiveRecordSchema = z.strictObject({
  format: releaseArchiveFormatSchema,
  path: z.string().min(1),
  sha256: sha256HexSchema,
});

const rawSigningRecordSchema = z.strictObject({
  mode: signingModeSchema,
  identitySummary: z.string().min(1).max(256).optional(),
  hardenedRuntime: z.boolean(),
  timestamped: z.boolean(),
  entitlementsSha256: sha256HexSchema.optional(),
  notarized: z.boolean(),
  submissionId: z.string().min(1).max(256).optional(),
  stapled: z.boolean(),
  gatekeeperAssessed: z.boolean(),
  archive: releaseArchiveRecordSchema.optional(),
});

export const packageSigningRecordSchema = rawSigningRecordSchema.check((ctx) => {
  const value = ctx.value;
  if (value.mode === "adhoc") {
    if (value.identitySummary !== undefined) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["identitySummary"],
        message: "Ad-hoc signing record must not include identitySummary",
      });
    }
    if (value.notarized) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["notarized"],
        message: "Ad-hoc builds cannot be notarized",
      });
    }
    if (value.stapled) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["stapled"],
        message: "Ad-hoc builds cannot be stapled",
      });
    }
    if (value.submissionId !== undefined) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["submissionId"],
        message: "Ad-hoc builds cannot have a notarization submissionId",
      });
    }
    if (value.gatekeeperAssessed) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["gatekeeperAssessed"],
        message: "Ad-hoc builds cannot be marked gatekeeperAssessed",
      });
    }
  } else if (value.identitySummary === undefined) {
    ctx.issues.push({
      code: "custom",
      input: value,
      path: ["identitySummary"],
      message: "Developer ID signing record requires identitySummary",
    });
  }

  if (value.notarized) {
    if (!value.hardenedRuntime) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["hardenedRuntime"],
        message: "Notarized builds require hardenedRuntime",
      });
    }
    if (!value.timestamped) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["timestamped"],
        message: "Notarized builds require a secure timestamp",
      });
    }
    if (value.submissionId === undefined) {
      ctx.issues.push({
        code: "custom",
        input: value,
        path: ["submissionId"],
        message: "Notarized builds require submissionId",
      });
    }
  } else if (value.submissionId !== undefined) {
    ctx.issues.push({
      code: "custom",
      input: value,
      path: ["submissionId"],
      message: "submissionId is only valid when notarized is true",
    });
  }

  if (value.stapled && !value.notarized) {
    ctx.issues.push({
      code: "custom",
      input: value,
      path: ["stapled"],
      message: "Stapled builds must be notarized",
    });
  }
});

export const nativeDesktopPackageRecordSchema = z
  .strictObject({
    schema: z.literal(PACKAGE_RECORD_SCHEMA_VERSION),
    classification: packageClassificationSchema,
    bun: z.string().min(1),
    revision: z.string().min(1),
    dirty: z.boolean(),
    resources: z.number().int().nonnegative(),
    angle: z.boolean(),
    signing: packageSigningRecordSchema.optional(),
  })
  .check((ctx) => {
    const record = ctx.value;
    const expected = classificationForSigning(record.signing);
    if (record.classification !== expected) {
      ctx.issues.push({
        code: "custom",
        input: record,
        path: ["classification"],
        message: `Classification "${record.classification}" does not match signing state (expected "${expected}")`,
      });
    }
  });

/** @typedef {z.infer<typeof signingModeSchema>} SigningMode */
/** @typedef {z.infer<typeof releaseArchiveFormatSchema>} ReleaseArchiveFormat */
/** @typedef {z.infer<typeof releaseArchiveRecordSchema>} ReleaseArchiveRecord */
/** @typedef {z.infer<typeof packageSigningRecordSchema>} PackageSigningRecord */
/** @typedef {z.infer<typeof packageClassificationSchema>} PackageClassification */
/** @typedef {z.infer<typeof nativeDesktopPackageRecordSchema>} NativeDesktopPackageRecord */

/**
 * Derive a safe, non-secret signing identity summary for provenance records.
 * Returns `undefined` for ad-hoc (`"-"`) signing.
 * @param {string} identity
 * @returns {string | undefined}
 */
export function summarizeSigningIdentity(identity) {
  const trimmed = identity.trim();
  if (!trimmed) throw new Error("Signing identity must not be empty");
  if (trimmed.includes("\r") || trimmed.includes("\n") || trimmed.includes("\0")) {
    throw new Error("Signing identity must not contain control characters or newlines");
  }
  if (/BEGIN\s+(?:RSA\s+|EC\s+|ENCRYPTED\s+)?PRIVATE\s+KEY/i.test(trimmed)) {
    throw new Error(
      "Signing identity must be a certificate name or hash, never private key material",
    );
  }
  if (trimmed === "-") return undefined;
  const normalized = trimmed.replace(/\s+/g, " ");
  if (/^[a-fA-F0-9]{40}$/.test(normalized)) {
    return `sha1:${normalized.slice(0, 12).toLowerCase()}...`;
  }
  if (normalized.length > 256) {
    return normalized.slice(0, 253) + "...";
  }
  return normalized;
}

/**
 * @param {PackageSigningRecord | undefined} signing
 * @returns {PackageClassification}
 */
export function classificationForSigning(signing) {
  if (!signing || signing.mode === "adhoc") return "adhoc-local-compiled-desktop";
  if (signing.notarized) return "notarized-release-compiled-desktop";
  return "signed-release-compiled-desktop";
}

/**
 * Return a signing record with deterministic canonical key order.
 * @param {PackageSigningRecord} signing
 * @returns {PackageSigningRecord}
 */
function canonicalSigning(signing) {
  const parsed = packageSigningRecordSchema.parse(signing);
  return {
    mode: parsed.mode,
    ...(parsed.identitySummary !== undefined ? { identitySummary: parsed.identitySummary } : {}),
    hardenedRuntime: parsed.hardenedRuntime,
    timestamped: parsed.timestamped,
    ...(parsed.entitlementsSha256 !== undefined
      ? { entitlementsSha256: parsed.entitlementsSha256 }
      : {}),
    notarized: parsed.notarized,
    ...(parsed.submissionId !== undefined ? { submissionId: parsed.submissionId } : {}),
    stapled: parsed.stapled,
    gatekeeperAssessed: parsed.gatekeeperAssessed,
    ...(parsed.archive !== undefined
      ? {
          archive: {
            format: parsed.archive.format,
            path: parsed.archive.path,
            sha256: parsed.archive.sha256,
          },
        }
      : {}),
  };
}

/**
 * Return a package record with deterministic canonical key order.
 * @param {NativeDesktopPackageRecord} record
 * @returns {NativeDesktopPackageRecord}
 */
function canonicalRecord(record) {
  const parsed = nativeDesktopPackageRecordSchema.parse(record);
  return {
    schema: parsed.schema,
    classification: parsed.classification,
    bun: parsed.bun,
    revision: parsed.revision,
    dirty: parsed.dirty,
    resources: parsed.resources,
    angle: parsed.angle,
    ...(parsed.signing !== undefined ? { signing: canonicalSigning(parsed.signing) } : {}),
  };
}

/**
 * Construct and validate a native desktop package provenance record.
 * @param {{
 *   bun: string,
 *   revision: string,
 *   dirty: boolean,
 *   resources: number,
 *   angle: boolean,
 *   signing?: PackageSigningRecord,
 * }} input
 * @returns {NativeDesktopPackageRecord}
 */
export function createNativeDesktopPackageRecord(input) {
  const signing = input.signing !== undefined ? canonicalSigning(input.signing) : undefined;
  return canonicalRecord({
    schema: PACKAGE_RECORD_SCHEMA_VERSION,
    classification: classificationForSigning(signing),
    bun: input.bun,
    revision: input.revision,
    dirty: input.dirty,
    resources: input.resources,
    angle: input.angle,
    ...(signing !== undefined ? { signing } : {}),
  });
}

/**
 * Return a new package record updated with post-signing release verification results
 * (notarization submission ID, stapling status, Gatekeeper assessment, archive metadata).
 * @param {NativeDesktopPackageRecord} record
 * @param {{
 *   notarized?: boolean,
 *   submissionId?: string,
 *   stapled?: boolean,
 *   gatekeeperAssessed?: boolean,
 *   archive?: ReleaseArchiveRecord,
 * }} update
 * @returns {NativeDesktopPackageRecord}
 */
export function withReleaseVerification(record, update) {
  const base = parseNativeDesktopPackageRecord(record);
  const existingSigning = base.signing ?? {
    mode: "adhoc",
    hardenedRuntime: false,
    timestamped: false,
    notarized: false,
    stapled: false,
    gatekeeperAssessed: false,
  };
  const nextSigning = canonicalSigning({
    ...existingSigning,
    ...(update.notarized !== undefined ? { notarized: update.notarized } : {}),
    ...(update.submissionId !== undefined ? { submissionId: update.submissionId } : {}),
    ...(update.stapled !== undefined ? { stapled: update.stapled } : {}),
    ...(update.gatekeeperAssessed !== undefined
      ? { gatekeeperAssessed: update.gatekeeperAssessed }
      : {}),
    ...(update.archive !== undefined ? { archive: update.archive } : {}),
  });
  return createNativeDesktopPackageRecord({
    bun: base.bun,
    revision: base.revision,
    dirty: base.dirty,
    resources: base.resources,
    angle: base.angle,
    signing: nextSigning,
  });
}

/**
 * Parse and validate an unknown value as a native desktop package record.
 * @param {unknown} value
 * @returns {NativeDesktopPackageRecord}
 */
export function parseNativeDesktopPackageRecord(value) {
  return canonicalRecord(nativeDesktopPackageRecordSchema.parse(value));
}

/**
 * Serialize a package record deterministically with 2-space indentation and trailing newline.
 * @param {NativeDesktopPackageRecord} record
 * @returns {string}
 */
export function serializeNativeDesktopPackageRecord(record) {
  return JSON.stringify(canonicalRecord(record), null, 2) + "\n";
}
