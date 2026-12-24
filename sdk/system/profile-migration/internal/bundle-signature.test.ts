import { expect, test } from "bun:test";
import {
  PROFILE_BUNDLE_SECTIONS,
  exportProfileBundle,
  parseProfileBundle,
  type ProfileBundleSection,
} from "../../../platform/profile-bundle.ts";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { profileBundleSigner, signProfileBundle } from "./bundle-signature.ts";

const ann = generateKeypair();
const encoder = new TextEncoder();

// oxlint-disable-next-line typescript/require-await -- In-memory chunk iterable.
async function* once(text: string): AsyncGenerator<Uint8Array> {
  yield encoder.encode(text);
}

async function archive(note: string, keys: typeof ann | null): Promise<string> {
  const bytes: Uint8Array[] = [];
  for await (const chunk of exportProfileBundle(
    {
      bundleId: "one",
      exportedAt: 1,
      homeBackend: "opfs",
      origin: "https://yore.example",
      inventory: { owners: [], localSettingCount: 0, uncovered: [] },
      hostMounts: { schema: 1, owner: "yore-host-mounts", grants: [] },
    },
    Object.fromEntries(
      PROFILE_BUNDLE_SECTIONS.map((section) => [section, () => once(`${section} ${note}`)]),
    ) as Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>>,
    keys ? { sign: (bundle) => signProfileBundle(keys, bundle) } : {},
  ))
    bytes.push(chunk);
  return new TextDecoder().decode(Buffer.concat(bytes));
}

async function signerOf(text: string): Promise<string | null> {
  for await (const event of parseProfileBundle(once(text)))
    if (event.kind === "end") return profileBundleSigner(event);
  throw new Error("no end");
}

const footerOf = (text: string) => JSON.parse(text.trimEnd().split("\n").at(-1) ?? "") as unknown[];

test("an archive says whose it is, and one without a signature nobody's", async () => {
  expect(await signerOf(await archive("a", ann))).toBe(ann.nostrPubkey);
  expect(await signerOf(await archive("a", null))).toBeNull();
});

test("a signature is of one archive only", async () => {
  const [mine, changed] = [await archive("a", ann), await archive("b", null)];
  // Somebody made another one, whole in itself, and put the signature of the first on it.
  const lines = changed.trimEnd().split("\n");
  const footer = [...footerOf(changed), footerOf(mine)[4]];
  const forged = `${[...lines.slice(0, -1), JSON.stringify(footer)].join("\n")}\n`;
  expect(signerOf(forged)).rejects.toThrow("changed after its export");
  // Nor does another key's name on it make it theirs.
  const other = mine.replaceAll(ann.nostrPubkey, generateKeypair().nostrPubkey);
  expect(signerOf(other)).rejects.toThrow("changed after its export");
});

test("a signature that is none is a damaged archive", async () => {
  const text = await archive("a", ann);
  expect(signerOf(text.replace(ann.nostrPubkey, "nobody"))).rejects.toThrow(
    "Invalid profile bundle signature",
  );
});
