import { expect, test } from "bun:test";
import { generateKeypair, signBytes } from "../../../system/identity/internal/keys.ts";
import { systemTranscript } from "../../../system/identity/internal/system-signature.ts";
import { bytesToHex } from "../../../std/hex.ts";
import {
  applyRoomRecord,
  emptyAuthority,
  selectFounderCandidate,
  type AuthorityState,
} from "./room-authority.ts";
import { PendingRoomJoins } from "./pending-room-joins.ts";
import {
  openRoomPayload,
  sealRoomPayload,
  sameRoomPassword,
  isDuplicateLine,
  presenceTimeReason,
  roomMessageMatchesMode,
  legacySelfClaimTs,
  parseStoredAuthorityMeta,
  type FounderRecord,
  type OpsRecord,
  type TopicRecord,
  type KickRecord,
  type RoomMode,
} from "./room-records.ts";

const alice = generateKeypair();
const bob = generateKeypair();
const mallory = generateKeypair();
const slug = "forgery-room";
const password = "correct password";
const now = 100_000;
type Key = typeof alice;

async function signed(
  key: Key,
  tag: `yore-${string}-v${number}`,
  fields: readonly (string | number)[],
) {
  return bytesToHex(await signBytes(key.nostrPrivKey, systemTranscript(tag, fields)));
}
async function founder(
  key: Key,
  createdTs = now,
  room = slug,
  mode: RoomMode = "private",
): Promise<FounderRecord> {
  return {
    rv: 2,
    mode,
    slug: room,
    signer: key.nostrPubkey,
    createdTs,
    sig: await signed(key, "yore-chat-founder-v1", [mode, room, key.nostrPubkey, createdTs]),
  };
}
async function topic(
  key: Key,
  ts = now + 1,
  text = "topic",
  room = slug,
  mode: RoomMode = "private",
): Promise<TopicRecord> {
  return {
    rv: 2,
    mode,
    slug: room,
    signer: key.nostrPubkey,
    ts,
    text,
    sig: await signed(key, "yore-chat-topic-v1", [mode, room, key.nostrPubkey, ts, text]),
  };
}
async function kick(key: Key, target = bob.nostrPubkey, ts = now + 1): Promise<KickRecord> {
  return {
    rv: 2,
    mode: "private",
    slug,
    signer: key.nostrPubkey,
    target,
    ts,
    reason: "",
    sig: await signed(key, "yore-chat-kick-v1", ["private", slug, key.nostrPubkey, ts, target, ""]),
  };
}
async function ops(
  key: Key,
  founderCreatedTs: number,
  seq: number,
  members: string[],
): Promise<OpsRecord> {
  const sorted = [...members].sort();
  return {
    rv: 2,
    mode: "private",
    slug,
    founder: key.nostrPubkey,
    founderCreatedTs,
    seq,
    ops: sorted,
    sig: await signed(key, "yore-chat-ops-v1", [
      "private",
      slug,
      key.nostrPubkey,
      founderCreatedTs,
      seq,
      sorted.join(","),
    ]),
  };
}
async function apply(
  state: AuthorityState,
  record: unknown,
  me = alice.nostrPubkey,
  at = now,
  source: "self" | "live" | "backfill" = "live",
) {
  return applyRoomRecord(state, record, {
    slug,
    mode: "private",
    me,
    now: at,
    curatedOwner: null,
    source,
  });
}

test("a sealed kick replay is a duplicate and cannot re-emit a kick", async () => {
  const initial = (await apply(emptyAuthority(), await founder(alice))).state;
  const record = await kick(alice);
  const first = await apply(initial, record);
  const replay = await apply(first.state, record);
  expect(first.accepted).toBe(true);
  expect(replay.accepted).toBe(false);
  expect(replay.state).toBe(first.state);
});

test("a newer kick is accepted after a replay on both the op and target desktops", async () => {
  const firstKick = await kick(alice, bob.nostrPubkey, now + 1);
  const secondKick = await kick(alice, bob.nostrPubkey, now + 2);
  for (const me of [alice.nostrPubkey, bob.nostrPubkey]) {
    const initial = (await apply(emptyAuthority(), await founder(alice), me)).state;
    const first = await apply(initial, firstKick, me);
    const replay = await apply(first.state, firstKick, me);
    const second = await apply(replay.state, secondKick, me);
    expect(first.accepted).toBe(true);
    expect(replay.accepted).toBe(false);
    expect(second.accepted).toBe(true);
    expect(second.state.muted).toEqual([bob.nostrPubkey]);
    expect(second.state.kickTsByTarget[bob.nostrPubkey]).toBe(now + 2);
    expect((await apply(second.state, firstKick, me)).accepted).toBe(false);
  }
});

test("overlapping joins reject a different password before either settles", async () => {
  const mismatches: string[] = [];
  const pending = new PendingRoomJoins<string>((room, mode) => mismatches.push(`${room}:${mode}`));
  let finish!: (value: string) => void;
  const first = pending.join(
    "private-room",
    "correct",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const noPassword = pending
    .join("private-room", null, () => Promise.resolve("wrong"))
    .then(
      () => "resolved",
      () => "rejected",
    );
  const wrongPassword = pending
    .join("private-room", "wrong", () => Promise.resolve("wrong"))
    .then(
      () => "resolved",
      () => "rejected",
    );
  const outcomes = await Promise.race([
    Promise.all([noPassword, wrongPassword]),
    new Promise<string[]>((resolve) =>
      setTimeout(() => {
        resolve(["timed out"]);
      }, 100),
    ),
  ]);
  const same = pending.join("private-room", "correct", () => Promise.resolve("different"));
  finish("joined");
  expect(outcomes).toEqual(["rejected", "rejected"]);
  expect(mismatches).toEqual(["private-room:private", "private-room:private"]);
  expect(await first).toBe("joined");
  expect(await same).toBe("joined");
});

test("discovery chooses the earliest signed claim, then lexical signer", async () => {
  const later = await founder(alice, now + 2);
  const tieHigh = await founder(bob, now);
  const tieLow = await founder(mallory, now);
  const winner = [tieHigh, tieLow].sort((a, b) => a.signer.localeCompare(b.signer))[0];
  expect(selectFounderCandidate([later, tieHigh, tieLow])).toEqual(winner);
  expect(selectFounderCandidate([])).toBeNull();
});

// Original failure: a self-signed non-holder claim was accepted as founder on a fresh desktop.
test("a non-holder's plaintext and wrong-key founder forgery cannot found a private room", async () => {
  const record = await founder(mallory);
  expect((await openRoomPayload(record, password, slug, "rmeta")).reason).toBe(
    "plaintext-in-private",
  );
  expect(
    (
      await openRoomPayload(
        await sealRoomPayload(record, "wrong password", slug, "rmeta"),
        password,
        slug,
        "rmeta",
      )
    ).reason,
  ).toBe("unseal");
  expect(emptyAuthority().founder).toBeNull();
});

test("plaintext and wrong-key topic and kick never reach authority", async () => {
  const initial = (
    await apply(emptyAuthority(), await founder(alice), alice.nostrPubkey, now, "self")
  ).state;
  for (const [record, action] of [
    [await topic(mallory), "topic"],
    [await kick(mallory), "kick"],
  ] as const) {
    expect((await openRoomPayload(record, password, slug, action)).reason).toBe(
      "plaintext-in-private",
    );
    expect(
      (
        await openRoomPayload(
          await sealRoomPayload(record, "wrong password", slug, action),
          password,
          slug,
          action,
        )
      ).reason,
    ).toBe("unseal");
  }
  expect(initial.topic).toBeNull();
  expect(initial.muted).toEqual([]);
});

test("a password holder without op rights cannot set topic or kick", async () => {
  const initial = (
    await apply(emptyAuthority(), await founder(alice), alice.nostrPubkey, now, "self")
  ).state;
  for (const [record, action] of [
    [await topic(bob), "topic"],
    [await kick(bob), "kick"],
  ] as const) {
    const opened = await openRoomPayload(
      await sealRoomPayload(record, password, slug, action),
      password,
      slug,
      action,
    );
    expect(opened.reason).toBeUndefined();
    expect((await apply(initial, opened.value)).reason).toBe("not-op");
  }
  expect(initial.topic).toBeNull();
  expect(initial.muted).toEqual([]);
});

test("backfilled claims must be signed and bound to room and mode", async () => {
  const good = await founder(alice);
  expect(
    (
      await apply(
        emptyAuthority(),
        { ...good, sig: "0".repeat(128) },
        bob.nostrPubkey,
        now,
        "backfill",
      )
    ).reason,
  ).toBe("bad-sig");
  expect(
    (
      await apply(
        emptyAuthority(),
        await founder(alice, now, "other"),
        bob.nostrPubkey,
        now,
        "backfill",
      )
    ).reason,
  ).toBe("wrong-room");
  expect(
    (
      await apply(
        emptyAuthority(),
        await founder(alice, now, slug, "public"),
        bob.nostrPubkey,
        now,
        "backfill",
      )
    ).reason,
  ).toBe("wrong-room");
  expect(
    (
      await apply(
        emptyAuthority(),
        { founderPubkey: mallory.nostrPubkey },
        bob.nostrPubkey,
        now,
        "backfill",
      )
    ).reason,
  ).toBe("legacy-shape");
  const adopted = (await apply(emptyAuthority(), good, bob.nostrPubkey, now, "backfill")).state;
  expect(adopted.founder?.signer).toBe(alice.nostrPubkey);
  const tampered = { ...(await topic(alice)), text: "tampered" };
  expect((await apply(adopted, tampered)).reason).toBe("bad-sig");
});

test("cross-room topic and sealed public founder replay fail", async () => {
  const base = (await apply(emptyAuthority(), await founder(alice))).state;
  expect((await apply(base, await topic(alice, now + 1, "x", "other"))).reason).toBe("wrong-room");
  const publicClaim = await founder(alice, now, slug, "public");
  const opened = await openRoomPayload(
    await sealRoomPayload(publicClaim, password, slug, "rmeta"),
    password,
    slug,
    "rmeta",
  );
  expect((await apply(emptyAuthority(), opened.value)).reason).toBe("wrong-room");
});

test("ops and topic rollbacks and future topic are rejected", async () => {
  let state = (await apply(emptyAuthority(), await founder(alice))).state;
  state = (await apply(state, await ops(alice, now, 2, [bob.nostrPubkey]))).state;
  expect((await apply(state, await ops(alice, now, 1, []))).reason).toBe("stale-seq");
  state = (await apply(state, await topic(alice, 200_000))).state;
  expect((await apply(state, await topic(alice, 100_000))).reason).toBe("stale-topic");
  expect((await apply(state, await topic(alice, now + 300_001))).reason).toBe("future-ts");
});

test("simultaneous self-claims converge on the earlier founder", async () => {
  const a = await founder(alice, 1000);
  const b = await founder(bob, 1100);
  let aState = (await apply(emptyAuthority(), a, alice.nostrPubkey, 1100, "self")).state;
  let bState = (await apply(emptyAuthority(), b, bob.nostrPubkey, 1100, "self")).state;
  expect((await apply(aState, b, alice.nostrPubkey, 1101)).event).toBe("founder-conflict");
  const yielded = await apply(bState, a, bob.nostrPubkey, 1101);
  expect(yielded.event).toBe("founder-yield");
  bState = yielded.state;
  expect(aState.founder?.signer).toBe(bState.founder?.signer);
  const tieA = await founder(alice, 1000);
  const tieB = await founder(bob, 1000);
  const lower = tieA.signer < tieB.signer ? tieA : tieB;
  const higher = tieA === lower ? tieB : tieA;
  aState = (await apply(emptyAuthority(), higher, higher.signer, 1000, "self")).state;
  expect((await apply(aState, lower, higher.signer, 1001)).state.founder?.signer).toBe(
    lower.signer,
  );
});

test("a smaller claim wins inside 60 seconds, but cannot take over after it", async () => {
  const ours = await founder(alice, 1000);
  const smaller = await founder(bob, 0);
  const initial = (await apply(emptyAuthority(), ours, alice.nostrPubkey, 1000, "self")).state;
  expect((await apply(initial, smaller, alice.nostrPubkey, 31_000)).event).toBe("founder-yield");
  expect((await apply(initial, smaller, alice.nostrPubkey, 62_000)).event).toBe("founder-conflict");
  const adopted = (await apply(emptyAuthority(), ours, bob.nostrPubkey, 1000, "backfill")).state;
  expect((await apply(adopted, smaller, bob.nostrPubkey, 1001)).event).toBe("founder-conflict");
});

test("ops from a yielded founder cannot attach to the winner", async () => {
  const old = await founder(bob, 1100);
  const winner = await founder(alice, 1000);
  const first = (await apply(emptyAuthority(), old, bob.nostrPubkey, 1100, "self")).state;
  const yielded = (await apply(first, winner, bob.nostrPubkey, 1101)).state;
  expect(
    (await apply(yielded, await ops(bob, 1100, 1, [mallory.nostrPubkey]), bob.nostrPubkey, 1101))
      .reason,
  ).toBe("not-founder");
});

test("private record envelopes open only under the matching password", async () => {
  const record = await founder(alice);
  const sealed = await sealRoomPayload(
    { rv: 2, founderRecord: record },
    password,
    slug,
    "meta-at-rest",
  );
  expect((await openRoomPayload(sealed, password, slug, "meta-at-rest")).value).toEqual({
    rv: 2,
    founderRecord: record,
  });
  expect((await openRoomPayload(sealed, "another", slug, "meta-at-rest")).reason).toBe("unseal");
});

test("stored authority records are parsed before they can be restored", async () => {
  const record = await founder(alice);
  expect(
    parseStoredAuthorityMeta({
      rv: 2,
      founderRecord: record,
      opsRecord: null,
      topicRecord: null,
      mutedPubkeys: [],
      kickTsByTarget: { [bob.nostrPubkey]: now + 2 },
    })?.founderRecord,
  ).toEqual(record);
  expect(
    parseStoredAuthorityMeta({
      rv: 2,
      founderRecord: record,
      opsRecord: null,
      topicRecord: null,
      mutedPubkeys: [bob.nostrPubkey],
      kickTsByTarget: { [bob.nostrPubkey]: now + 2 },
    })?.kickTsByTarget[bob.nostrPubkey],
  ).toBe(now + 2);
  expect(
    parseStoredAuthorityMeta({
      rv: 2,
      founderRecord: { ...record, signer: "invalid" },
      opsRecord: null,
      topicRecord: null,
      mutedPubkeys: [],
    }),
  ).toBeNull();
  const base = {
    rv: 2,
    founderRecord: record,
    opsRecord: null,
    topicRecord: null,
    mutedPubkeys: [bob.nostrPubkey],
  };
  expect(parseStoredAuthorityMeta(base)?.kickTsByTarget).toEqual({});
  expect(parseStoredAuthorityMeta({ ...base, kickTsByTarget: { invalid: now } })).toBeNull();
  expect(
    parseStoredAuthorityMeta({ ...base, kickTsByTarget: { [bob.nostrPubkey]: NaN } }),
  ).toBeNull();
});

test("oversized topic and kick reasons are rejected", async () => {
  const state = (await apply(emptyAuthority(), await founder(alice))).state;
  expect((await apply(state, { ...(await topic(alice)), text: "x".repeat(1025) })).reason).toBe(
    "too-long",
  );
  expect((await apply(state, { ...(await kick(alice)), reason: "x".repeat(257) })).reason).toBe(
    "too-long",
  );
});

test("curated rooms reject founder claims while their owner's topic is valid", async () => {
  const ctx = {
    slug,
    mode: "public" as const,
    me: bob.nostrPubkey,
    now,
    curatedOwner: alice.nostrPubkey,
    curated: true,
  };
  expect(
    (await applyRoomRecord(emptyAuthority(), await founder(bob, now, slug, "public"), ctx)).reason,
  ).toBe("curated");
  expect(
    (
      await applyRoomRecord(
        emptyAuthority(),
        await topic(alice, now + 1, "ok", slug, "public"),
        ctx,
      )
    ).accepted,
  ).toBe(true);
});

test("joining a slug with another password throws without disclosing passwords", () => {
  expect(() => {
    sameRoomPassword("one", "two", slug);
  }).toThrow(`Already in ${slug} with a different password`);
  expect(() => {
    sameRoomPassword(null, "one", slug);
  }).toThrow();
  expect(() => {
    sameRoomPassword("one", "one", slug);
  }).not.toThrow();
});

test("replayed private chat line is dropped and stale presence expires", () => {
  expect(isDuplicateLine({ msgId: "line-1", privateRoom: true }, "line-1", true)).toBe(true);
  expect(isDuplicateLine({ msgId: "line-1" }, "line-1", true)).toBe(false);
  expect(presenceTimeReason(69_000, 100_000)).toBe("stale-presence");
  expect(presenceTimeReason(70_000, 100_000)).toBeNull();
});

test("legacy self-ownership heals at its original timestamp, foreign legacy meta does not", () => {
  expect(
    legacySelfClaimTs({ founderPubkey: alice.nostrPubkey, createdTs: 42 }, alice.nostrPubkey),
  ).toBe(42);
  expect(
    legacySelfClaimTs({ founderPubkey: mallory.nostrPubkey, createdTs: 42 }, alice.nostrPubkey),
  ).toBeNull();
  expect(
    legacySelfClaimTs(
      { rv: 2, founderPubkey: alice.nostrPubkey, createdTs: 42 },
      alice.nostrPubkey,
    ),
  ).toBeNull();
});

test("public history excludes new private lines and private history excludes public lines", () => {
  expect(roomMessageMatchesMode({}, "public")).toBe(true);
  expect(roomMessageMatchesMode({ privateRoom: true }, "public")).toBe(false);
  expect(roomMessageMatchesMode({}, "private")).toBe(false);
  expect(roomMessageMatchesMode({ privateRoom: true }, "private")).toBe(true);
});
