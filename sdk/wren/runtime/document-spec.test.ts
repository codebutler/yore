// A made app's document block (Project Properties ▸ App ▸ Document), as the
// project stores it; its documents are a lib/documents kind (R8).

import { describe, expect, test } from "bun:test";

const SPEC = {
  form: "f_jot",
  label: "Jotter",
  type: "jot",
  icon: "note",
  content: "text",
  share: false,
  exports: [],
};

describe("Export ▸ (project-model)", () => {
  test("exportNeedsMethod is the same rule", async () => {
    const { exportNeedsMethod } = await import("./project-model.ts");
    const none = new Set<string>();
    expect(exportNeedsMethod("text", "md", none)).toBe(false);
    expect(exportNeedsMethod("text", "pdf", none)).toBe(false);
    expect(exportNeedsMethod("text", "html", none)).toBe(true);
    expect(exportNeedsMethod("json", "pdf", none)).toBe(true);
    expect(exportNeedsMethod("json", "pdf", new Set(["txt"]))).toBe(false);
    expect(exportNeedsMethod("json", "csv", new Set(["csv"]))).toBe(false);
  });
});

describe("the app's document block (project-model)", () => {
  test("round-trips, only what is not a default written", async () => {
    const { appSpecRecord, parseAppSpec } = await import("./project-model.ts");
    const spec = parseAppSpec({
      document: {
        form: "f_jot",
        label: "Jotter",
        type: "jot",
        icon: "note",
        exports: ["md", "md"],
      },
    });
    expect(spec.document).toEqual({ ...SPEC, exports: ["md"] });
    expect(appSpecRecord(spec)).toEqual({
      document: { form: "f_jot", label: "Jotter", type: "jot", icon: "note", exports: ["md"] },
    });
    expect(parseAppSpec(null).document).toBeNull();
  });
  test("a view-only block has no type of its own, and needs the app's extensions", async () => {
    const { appSpecRecord, parseAppSpec, viewedExts } = await import("./project-model.ts");
    const document = { form: "f_view", label: "Archives", icon: "archive", content: "view" };
    const raw = { openExts: ["zip"], openWithExts: ["iso", "zip"], document };
    const spec = parseAppSpec(raw);
    expect(spec.document).toEqual({ ...document, type: "", share: false, exports: [] });
    expect(appSpecRecord(spec)).toEqual(raw);
    expect(viewedExts(spec)).toEqual(["zip", "iso"]);
    expect(viewedExts(parseAppSpec({ openExts: ["zip"] }))).toEqual([]);
    expect(() => parseAppSpec({ document })).toThrow("needs their extensions");
    for (const extra of [{ type: "zip" }, { exports: ["txt"] }, { share: true }])
      expect(() =>
        parseAppSpec({ ...raw, scheme: "arc", document: { ...document, ...extra } }),
      ).toThrow("no file type, Export or YoreLink");
  });
  test("refuses what cannot be one", async () => {
    const { parseAppSpec } = await import("./project-model.ts");
    const bad = (document: unknown) => {
      try {
        parseAppSpec({ document });
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    };
    expect(bad({ form: "f_jot", label: "a/b", type: "jot" })).toContain("with no slashes");
    expect(bad({ form: "f_jot", label: "J", type: "Not a type" })).toContain("is not a file type");
    expect(bad({ form: "f_jot", label: "J", type: "jot", content: "xml" })).toContain(
      "content must be text, json or view",
    );
    expect(bad({ form: "f_jot", label: "J", type: "jot", exports: ["png"] })).toContain(
      "is not an export format",
    );
    expect(bad({ form: "f_jot", label: "J", type: "jot", share: true })).toContain(
      "needs a URL scheme",
    );
  });
});
