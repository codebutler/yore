import { describe, expect, test } from "bun:test";
import {
  PACKAGE_RECORD_SCHEMA_VERSION,
  classificationForSigning,
  createNativeDesktopPackageRecord,
  parseNativeDesktopPackageRecord,
  serializeNativeDesktopPackageRecord,
  summarizeSigningIdentity,
  withReleaseVerification,
} from "./native-desktop-package-record.mjs";

const SAMPLE_SHA = "a".repeat(64);
const SAMPLE_ARCHIVE_SHA = "b".repeat(64);

describe("summarizeSigningIdentity", () => {
  test("returns undefined for ad-hoc identity", () => {
    expect(summarizeSigningIdentity("-")).toBeUndefined();
    expect(summarizeSigningIdentity("  -  ")).toBeUndefined();
  });

  test("normalizes Developer ID names and abbreviates 40-char SHA-1 hashes", () => {
    expect(summarizeSigningIdentity("  Developer ID Application:   Yore Labs (TEAM123456)  ")).toBe(
      "Developer ID Application: Yore Labs (TEAM123456)",
    );
    expect(summarizeSigningIdentity("ABCDEF0123456789ABCDEF0123456789ABCDEF01")).toBe(
      "sha1:abcdef012345...",
    );
  });

  test("rejects empty strings, newlines, and private key material", () => {
    expect(() => summarizeSigningIdentity("   ")).toThrow(/empty/i);
    expect(() => summarizeSigningIdentity("Developer ID\nInjected")).toThrow(/control/i);
    expect(() => summarizeSigningIdentity("-----BEGIN PRIVATE KEY----- MIIEvA...")).toThrow(
      /private key/i,
    );
  });
});

describe("native desktop package record schema", () => {
  test("parses legacy ad-hoc records without a signing field for backward compatibility", () => {
    const legacy = {
      schema: 1,
      classification: "adhoc-local-compiled-desktop",
      bun: "1.4.2",
      revision: "3ee1026419",
      dirty: false,
      resources: 1200,
      angle: true,
    };
    const parsed = parseNativeDesktopPackageRecord(legacy);
    expect(parsed).toEqual(legacy);
    expect(parsed.signing).toBeUndefined();
  });

  test("creates ad-hoc, signed-release, and notarized-release records", () => {
    const adhoc = createNativeDesktopPackageRecord({
      bun: "1.4.2",
      revision: "deadbeef",
      dirty: true,
      resources: 42,
      angle: false,
      signing: {
        mode: "adhoc",
        hardenedRuntime: false,
        timestamped: false,
        notarized: false,
        stapled: false,
        gatekeeperAssessed: false,
      },
    });
    expect(adhoc.schema).toBe(PACKAGE_RECORD_SCHEMA_VERSION);
    expect(adhoc.classification).toBe("adhoc-local-compiled-desktop");

    const preSeal = createNativeDesktopPackageRecord({
      bun: "1.4.2",
      revision: "deadbeef",
      dirty: false,
      resources: 42,
      angle: true,
      signing: {
        mode: "developer-id",
        identitySummary: "Developer ID Application: Yore Labs (TEAM123456)",
        hardenedRuntime: true,
        timestamped: true,
        entitlementsSha256: SAMPLE_SHA,
        notarized: false,
        stapled: false,
        gatekeeperAssessed: false,
      },
    });
    expect(preSeal.classification).toBe("signed-release-compiled-desktop");

    const finalized = withReleaseVerification(preSeal, {
      notarized: true,
      submissionId: "11111111-2222-3333-4444-555555555555",
      stapled: true,
      gatekeeperAssessed: true,
      archive: {
        format: "dmg",
        path: "Yore.dmg",
        sha256: SAMPLE_ARCHIVE_SHA,
      },
    });
    expect(finalized.classification).toBe("notarized-release-compiled-desktop");
    expect(finalized.signing?.submissionId).toBe("11111111-2222-3333-4444-555555555555");
    expect(finalized.signing?.archive).toEqual({
      format: "dmg",
      path: "Yore.dmg",
      sha256: SAMPLE_ARCHIVE_SHA,
    });
    // Original pre-seal record must remain unchanged.
    expect(preSeal.signing?.notarized).toBe(false);
    expect(preSeal.classification).toBe("signed-release-compiled-desktop");
  });

  test("rejects invalid signing combinations and extra secret fields", () => {
    const base = {
      schema: 1,
      bun: "1.4.2",
      revision: "deadbeef",
      dirty: false,
      resources: 10,
      angle: true,
    };

    // Ad-hoc cannot be notarized, stapled, Gatekeeper-assessed, or carry identitySummary.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "adhoc-local-compiled-desktop",
        signing: {
          mode: "adhoc",
          hardenedRuntime: false,
          timestamped: false,
          notarized: true,
          submissionId: "abc",
          stapled: false,
          gatekeeperAssessed: false,
        },
      }),
    ).toThrow();

    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "adhoc-local-compiled-desktop",
        signing: {
          mode: "adhoc",
          identitySummary: "Developer ID Application: Should Not Be Here",
          hardenedRuntime: false,
          timestamped: false,
          notarized: false,
          stapled: false,
          gatekeeperAssessed: false,
        },
      }),
    ).toThrow();

    // Developer ID requires identitySummary.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "signed-release-compiled-desktop",
        signing: {
          mode: "developer-id",
          hardenedRuntime: true,
          timestamped: true,
          notarized: false,
          stapled: false,
          gatekeeperAssessed: false,
        },
      }),
    ).toThrow();

    // Notarized requires hardenedRuntime + timestamped + submissionId.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "notarized-release-compiled-desktop",
        signing: {
          mode: "developer-id",
          identitySummary: "Developer ID Application: Yore (TEAM)",
          hardenedRuntime: false,
          timestamped: true,
          notarized: true,
          submissionId: "sub-1",
          stapled: false,
          gatekeeperAssessed: true,
        },
      }),
    ).toThrow();

    // Stapled requires notarized.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "signed-release-compiled-desktop",
        signing: {
          mode: "developer-id",
          identitySummary: "Developer ID Application: Yore (TEAM)",
          hardenedRuntime: true,
          timestamped: true,
          notarized: false,
          stapled: true,
          gatekeeperAssessed: false,
        },
      }),
    ).toThrow();

    // Classification mismatch rejected.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "adhoc-local-compiled-desktop",
        signing: {
          mode: "developer-id",
          identitySummary: "Developer ID Application: Yore (TEAM)",
          hardenedRuntime: true,
          timestamped: true,
          notarized: false,
          stapled: false,
          gatekeeperAssessed: false,
        },
      }),
    ).toThrow(/classification/i);

    // Unknown/secret keys rejected strictly.
    expect(() =>
      parseNativeDesktopPackageRecord({
        ...base,
        classification: "signed-release-compiled-desktop",
        signing: {
          mode: "developer-id",
          identitySummary: "Developer ID Application: Yore (TEAM)",
          hardenedRuntime: true,
          timestamped: true,
          notarized: false,
          stapled: false,
          gatekeeperAssessed: false,
          password: "secret-app-password",
        },
      }),
    ).toThrow();
  });

  test("serializes deterministically regardless of input property insertion order", () => {
    const first = parseNativeDesktopPackageRecord({
      angle: true,
      resources: 500,
      dirty: false,
      revision: "0123456789abcdef",
      bun: "1.4.2",
      classification: "notarized-release-compiled-desktop",
      schema: 1,
      signing: {
        archive: {
          sha256: SAMPLE_ARCHIVE_SHA,
          path: "Yore.zip",
          format: "zip",
        },
        gatekeeperAssessed: true,
        stapled: true,
        submissionId: "sub-123",
        notarized: true,
        entitlementsSha256: SAMPLE_SHA,
        timestamped: true,
        hardenedRuntime: true,
        identitySummary: "Developer ID Application: Yore Labs (TEAM)",
        mode: "developer-id",
      },
    });

    const second = createNativeDesktopPackageRecord({
      bun: "1.4.2",
      revision: "0123456789abcdef",
      dirty: false,
      resources: 500,
      angle: true,
      signing: {
        mode: "developer-id",
        identitySummary: "Developer ID Application: Yore Labs (TEAM)",
        hardenedRuntime: true,
        timestamped: true,
        entitlementsSha256: SAMPLE_SHA,
        notarized: true,
        submissionId: "sub-123",
        stapled: true,
        gatekeeperAssessed: true,
        archive: {
          format: "zip",
          path: "Yore.zip",
          sha256: SAMPLE_ARCHIVE_SHA,
        },
      },
    });

    expect(serializeNativeDesktopPackageRecord(first)).toBe(
      serializeNativeDesktopPackageRecord(second),
    );
    expect(classificationForSigning(undefined)).toBe("adhoc-local-compiled-desktop");
  });
});
