import { expect, test } from "bun:test";
import type {
  ProfileArchive,
  ProfileArchiveContents,
  ProfileImportChoices,
} from "../../sdk/system/profile-migration.ts";
import { createProfileImport } from "./profile-import.ts";

/** Archives by name, each signed by whom its name says. */
function panel(isOurs = false) {
  const brought: ProfileImportChoices[] = [];
  const archive = (signed: ProfileArchiveContents["signed"]): ProfileArchive => ({
    contents: {
      exportedAt: 0,
      origin: "x",
      documents: { files: 0, bytes: 0, versions: 0 },
      apps: { files: 0, bytes: 0 },
      settings: 0,
      buddies: [],
      signed,
    },
    identity: (passphrase) =>
      passphrase === "right"
        ? Promise.resolve({ screenName: "Ada", pubkey: "ab".repeat(32), isOurs })
        : Promise.reject(new Error("another passphrase")),
    bring(choices) {
      brought.push(choices);
      return Promise.resolve({ brought: [], beside: [], left: [], needsRestart: false });
    },
  });
  const profile = createProfileImport({
    open: (path) => Promise.resolve(archive(path as ProfileArchiveContents["signed"])),
    earlierIdentities: () => Promise.resolve([]),
    useIdentity: () => Promise.resolve(),
    restart: () => Promise.resolve(),
  });
  return { profile, brought };
}

test("what was chosen for one archive is not chosen for the next", async () => {
  const { profile } = panel();
  await profile.open("other");
  profile.setPassphrase("right");
  await profile.unlock();
  profile.setBeThem(true);
  expect(profile.canBring.get()).toBe(true);
  // One the user signed asks for no passphrase: nothing hidden holds it back.
  await profile.open("user");
  expect(profile.beThem.get()).toBe(false);
  expect(profile.passphrase.get()).toBe("");
  expect(profile.canBring.get()).toBe(true);
});

test("the letters of one nobody signed are offered to its user alone, and off at first", async () => {
  const { profile, brought } = panel();
  await profile.open("nobody");
  expect(profile.canTakeLetters.get()).toBe(false);
  profile.setPassphrase("wrong");
  await profile.unlock();
  expect(profile.canTakeLetters.get()).toBe(false);
  profile.setPassphrase("right");
  await profile.unlock();
  expect(profile.canTakeLetters.get()).toBe(false);
  profile.setBeThem(true);
  expect(profile.canTakeLetters.get()).toBe(true);
  expect(profile.letters.get()).toBe(false);
  profile.letters.set(true);
  // Not its user after all: what was said is not said any more.
  profile.setBeThem(false);
  profile.setBeThem(true);
  expect(profile.letters.get()).toBe(false);
  profile.letters.set(true);
  await profile.bring(false);
  expect(brought).toMatchObject([{ passphrase: "right", become: true, letters: true }]);
});

test("one somebody else signed has no such choice, and its user here needs not become them", async () => {
  const other = panel().profile;
  await other.open("other");
  other.setPassphrase("right");
  await other.unlock();
  other.setBeThem(true);
  expect(other.canTakeLetters.get()).toBe(false);
  const ours = panel(true).profile;
  await ours.open("nobody");
  ours.setPassphrase("right");
  await ours.unlock();
  expect(ours.canTakeLetters.get()).toBe(true);
});
