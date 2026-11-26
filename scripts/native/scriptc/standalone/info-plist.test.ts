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
