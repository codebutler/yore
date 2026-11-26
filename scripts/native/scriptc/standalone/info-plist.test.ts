import { expect, test } from "bun:test";
import { manifest as textManifest } from "../../../../apps/text/manifest.ts";
import { infoPlist } from "./info-plist.ts";

/** The value after `<key>name</key>` in a flat plist, as XML text. */
function valueOf(plist: string, key: string) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist);
  return match?.[1] ?? null;
}

/** Each `<dict>` inside CFBundleDocumentTypes' array. */
function documentTypes(plist: string) {
  const match = /<key>CFBundleDocumentTypes<\/key>\s*<array>([\s\S]*?<\/dict>)\s*<\/array>/.exec(
    plist,
  );
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/<dict>([\s\S]*?)<\/dict>/g)].map((entry) => entry[1] ?? "");
}

/** The strings of the array under `key` in `xml`. */
function arrayOf(xml: string, key: string) {
  const match = new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(xml);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/<string>([^<]*)<\/string>/g)].map((entry) => entry[1]);
}

test("a document app's Info.plist names it and lists what it opens, never as the default", () => {
  const plist = infoPlist({ ...textManifest, id: "text" }, "0.1.0");
  expect(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(valueOf(plist, "CFBundleIdentifier")).toBe("computer.yore.text");
  expect(valueOf(plist, "CFBundleName")).toBe("Text");
  expect(valueOf(plist, "CFBundleShortVersionString")).toBe("0.1.0");
  expect(valueOf(plist, "CFBundlePackageType")).toBe("APPL");
  expect(valueOf(plist, "NSCameraUsageDescription")).toBeTruthy();
  expect(valueOf(plist, "NSMicrophoneUsageDescription")).toBeTruthy();
  const types = documentTypes(plist);
  expect(types).toHaveLength(1);
  const [type = ""] = types;
  const extensions = arrayOf(type, "CFBundleTypeExtensions");
  expect(extensions).toContain("txt");
  expect(extensions).toContain("md");
  // A secondary opener's extension is listed too, and only once.
  expect(extensions).toContain("wap");
  expect(extensions.filter((extension) => extension === "txt")).toHaveLength(1);
  expect(arrayOf(type, "CFBundleTypeMIMETypes")).toEqual(["text/plain"]);
  expect(valueOf(type, "LSHandlerRank")).toBe("Alternate");
});

test("an app that opens nothing declares no document types", () => {
  const plist = infoPlist({ label: "Clock", kind: "app", icon: "px-clock", id: "clock" }, "1.2.3");
  expect(plist).not.toContain("CFBundleDocumentTypes");
  expect(valueOf(plist, "CFBundleIdentifier")).toBe("computer.yore.clock");
});

test("record kinds are not extensions, and values are escaped", () => {
  const plist = infoPlist(
    {
      label: "Fish & Chips",
      kind: "app",
      icon: "px-image",
      id: "fish",
      opens: ["image", "folder", "page"],
      secondaryOpens: ["music", { type: "file", ext: [".PNG", "gif"] }],
    },
    "1.0.0",
  );
  expect(valueOf(plist, "CFBundleName")).toBe("Fish &amp; Chips");
  const [type = ""] = documentTypes(plist);
  expect(arrayOf(type, "CFBundleTypeExtensions")).toEqual(["page", "png", "gif"]);
  expect(valueOf(type, "LSHandlerRank")).toBe("Alternate");
});

/** Each `<dict>` inside CFBundleURLTypes' array. */
function urlTypes(plist: string) {
  const match = /<key>CFBundleURLTypes<\/key>\s*<array>([\s\S]*?<\/dict>)\s*<\/array>/.exec(plist);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/<dict>([\s\S]*?)<\/dict>/g)].map((entry) => entry[1] ?? "");
}

test("an app whose opens are record kinds lists their content types, as an Alternate", async () => {
  // Brush opens images, Amp music, Stickies notes: what each kind of
  // record holds, never an extension of its own.
  const expected: Record<string, string> = {
    brush: "public.image",
    amp: "public.audio",
    stickies: "public.plain-text",
  };
  for (const [id, contentType] of Object.entries(expected)) {
    const { manifest } = (await import(`../../../../apps/${id}/manifest.ts`)) as {
      manifest: Parameters<typeof infoPlist>[0];
    };
    const types = documentTypes(infoPlist({ ...manifest, id }, "1.0.0"));
    const listing = types.find((type) => arrayOf(type, "LSItemContentTypes").length > 0);
    expect(listing ? arrayOf(listing, "LSItemContentTypes") : []).toEqual([contentType]);
    expect(listing ? valueOf(listing, "LSHandlerRank") : null).toBe("Alternate");
  }
});

test("content types sit in a document type of their own, apart from extensions", () => {
  // macOS ignores a document type's extensions when it also names content
  // types, so the two never share one.
  const types = documentTypes(
    infoPlist(
      { label: "Mixed", kind: "app", id: "mixed", opens: ["image", "page"], openMimes: ["x/y"] },
      "1.0.0",
    ),
  );
  expect(types).toHaveLength(2);
  const [byExtension = "", byContent = ""] = types;
  expect(arrayOf(byExtension, "CFBundleTypeExtensions")).toEqual(["page"]);
  expect(arrayOf(byExtension, "LSItemContentTypes")).toEqual([]);
  expect(arrayOf(byContent, "LSItemContentTypes")).toEqual(["public.image"]);
  expect(arrayOf(byContent, "CFBundleTypeExtensions")).toEqual([]);
});

test("the bundle claims the app's own URL scheme and the schemes its manifest declares", () => {
  const own = urlTypes(infoPlist({ label: "Clock", kind: "app", id: "clock" }, "1.0.0"));
  expect(own).toHaveLength(1);
  expect(arrayOf(own[0] ?? "", "CFBundleURLSchemes")).toEqual(["clock"]);
  expect(valueOf(own[0] ?? "", "CFBundleURLName")).toBe("computer.yore.clock");
  const declared = urlTypes(
    infoPlist(
      { label: "Surf", kind: "app", id: "surf", schemes: ["yore", "https", "Surf"], scheme: "x" },
      "1.0.0",
    ),
  );
  expect(arrayOf(declared[0] ?? "", "CFBundleURLSchemes")).toEqual(["surf", "x", "yore", "https"]);
  // `file:` is the Mac's own: files reach an app as documents.
  const files = urlTypes(
    infoPlist({ label: "Filer", kind: "app", id: "filer", schemes: ["yfp", "file"] }, "1.0.0"),
  );
  expect(arrayOf(files[0] ?? "", "CFBundleURLSchemes")).toEqual(["filer", "yfp"]);
});
