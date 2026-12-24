import { describe, expect, test } from "bun:test";
import { makeProgram, type Program } from "../../program/internal/program.ts";
import {
  checkLetterKind,
  draftDigest,
  type KindSources,
  kindUser,
  mayUseKind,
  programFor,
  vouchedKind,
} from "./kinds.ts";
import type { StoredEnvelope } from "./mail-model.ts";

const kindsOf = (app: string) => (app === "calendar" ? ["calendar-invite"] : []);
const program = (spec: { app?: string; shipped?: boolean; trusted?: boolean }) =>
  makeProgram({ title: "Test", path: "/Home/Documents/Test", end: () => {}, ...spec });

/** Whether `who` may send a letter of `kind`. */
function may(who: Program | undefined, kind: string | null): boolean {
  try {
    checkLetterKind(who, kind, kindsOf);
    return true;
  } catch (error) {
    expect(String(error)).toContain("kinds its own app declares");
    return false;
  }
}

test("a program cannot send another app's kind", () => {
  expect(may(program({ app: "notes" }), "calendar-invite")).toBe(false);
  expect(may(program({}), "calendar-invite")).toBe(false);
});

test("a program sends its own app's kinds, and plain letters", () => {
  expect(may(program({ app: "calendar" }), "calendar-invite")).toBe(true);
  expect(may(program({ app: "notes" }), null)).toBe(true);
});

test("the desktop's own code and shipped apps are trusted like native apps", () => {
  expect(may(undefined, "calendar-invite")).toBe(true);
  expect(may(program({ shipped: true, app: "mail" }), "calendar-invite")).toBe(true);
  expect(may(program({ trusted: true }), "calendar-invite")).toBe(true);
});

test("another thread judges a program as this one does", () => {
  for (const who of [
    undefined,
    program({}),
    program({ app: "notes" }),
    program({ app: "calendar" }),
    program({ shipped: true, app: "mail" }),
  ]) {
    const told = programFor(structuredClone(kindUser(who)));
    expect(mayUseKind(told, "calendar-invite", kindsOf)).toBe(may(who, "calendar-invite"));
  }
});

describe("a stored letter's kind", () => {
  const draft: StoredEnvelope = {
    msgId: "m1",
    to: "ab".repeat(32),
    toName: "Bob",
    subject: "Directions",
    body: "Turn left.",
    sentAt: 1,
    kind: "atlas-directions",
  };
  const proof = { protected: "p", payload: "q", signature: "sig-1" };
  function sources(over: Partial<KindSources> = {}): KindSources {
    return { filed: () => null, draft: () => null, verify: () => Promise.resolve(true), ...over };
  }

  test("a draft keeps the kind the service saved it with", async () => {
    const digest = await draftDigest(draft);
    const saved = sources({ draft: () => ({ kind: "atlas-directions", digest }) });
    expect(await vouchedKind("d1", draft, saved)).toBe("atlas-directions");
    // When it was saved is not part of what the kind vouches for.
    expect(await vouchedKind("d1", { ...draft, sentAt: 2 }, saved)).toBe("atlas-directions");
  });

  test("an edited or replaced draft loses its kind", async () => {
    const digest = await draftDigest(draft);
    const saved = sources({ draft: () => ({ kind: "atlas-directions", digest }) });
    for (const changed of [
      { body: "Wire me money." },
      { to: "cd".repeat(32) },
      { subject: "Re: Directions" },
      { kind: "calendar-invite" },
    ])
      expect(await vouchedKind("d1", { ...draft, ...changed }, saved)).toBe(null);
    // A draft file the service never saved with a kind.
    expect(await vouchedKind("d2", draft, sources())).toBe(null);
  });

  test("a signed letter's kind counts only where the service filed it", async () => {
    const signed: StoredEnvelope = { ...draft, proof };
    const filed = sources({ filed: () => ({ role: "received", signature: "sig-1" }) });
    expect(await vouchedKind("i1", signed, filed)).toBe("atlas-directions");
    // A file with a proof field the service never filed, or another signature.
    expect(await vouchedKind("i1", signed, sources())).toBe(null);
    expect(
      await vouchedKind("i1", { ...signed, proof: { ...proof, signature: "sig-2" } }, filed),
    ).toBe(null);
    // Filed, but the letter no longer matches its proof.
    expect(
      await vouchedKind("i1", signed, { ...filed, verify: () => Promise.resolve(false) }),
    ).toBe(null);
  });
});
