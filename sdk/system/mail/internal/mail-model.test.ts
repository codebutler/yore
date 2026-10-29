import { test, expect } from "bun:test";
import {
  shortPub,
  fromText,
  relTime,
  replySubject,
  forwardSubject,
  replyBody,
  forwardBody,
  isMailPubkey,
  publicEnvelope,
  type MailItem,
  type StoredEnvelope,
} from "./mail-model.ts";

const HEX = "a".repeat(64);

function item(env: StoredEnvelope): MailItem {
  return { id: "x", envelope: publicEnvelope(env) };
}

test("shortPub truncates with an ellipsis", () => {
  expect(shortPub(null)).toBe("");
  expect(shortPub("")).toBe("");
  expect(shortPub(HEX)).toBe("aaaaaaaaaaaa…");
});

test("fromText shows sender in Inbox, recipient elsewhere", () => {
  expect(fromText(item({ fromName: "Alice", from: HEX }), "Inbox")).toBe("Alice");
  expect(fromText(item({ from: HEX }), "Inbox")).toBe("aaaaaaaaaaaa…");
  expect(fromText(item({ toName: "Bob", to: HEX }), "Sent")).toBe("To: Bob");
  expect(fromText(item({ to: HEX }), "Outbox")).toBe("To: aaaaaaaaaaaa…");
});

test("relTime buckets by age", () => {
  const now = 10_000_000_000;
  expect(relTime(0, now)).toBe("");
  expect(relTime(now - 30_000, now)).toBe("just now");
  expect(relTime(now - 5 * 60_000, now)).toBe("5m ago");
  expect(relTime(now - 3 * 3_600_000, now)).toBe("3h ago");
  expect(relTime(now - 2 * 86_400_000, now)).toBe("2d ago");
  // ≥7d falls back to a locale date string (non-empty, not a relative bucket).
  const old = relTime(now - 30 * 86_400_000, now);
  expect(old).not.toMatch(/ago|just now/);
  expect(old.length).toBeGreaterThan(0);
});

test("reply/forward subjects don't double-prefix", () => {
  expect(replySubject("Hello")).toBe("Re: Hello");
  expect(replySubject("Re: Hello")).toBe("Re: Hello");
  expect(replySubject(undefined)).toBe("Re: ");
  expect(forwardSubject("Hi")).toBe("Fwd: Hi");
  expect(forwardSubject("Fwd: Hi")).toBe("Fwd: Hi");
});

test("replyBody quotes the original with attribution", () => {
  const out = replyBody(
    publicEnvelope({ from: HEX, fromName: "Alice", body: "line1\nline2" }),
    "Jan 1",
  );
  expect(out).toContain("On Jan 1, Alice wrote:");
  expect(out).toContain("> line1");
  expect(out).toContain("> line2");
});

test("forwardBody builds the forwarded header block", () => {
  const out = forwardBody(
    publicEnvelope({ from: HEX, fromName: "Alice", subject: "Hi", body: "orig" }),
    "Jan 1",
  );
  expect(out).toContain("Forwarded message");
  expect(out).toContain("From: Alice <" + HEX + ">");
  expect(out).toContain("Subject: Hi");
  expect(out).toContain("orig");
});

test("reply and forward never quote a custom-kind invite's room password", () => {
  const password = "secret-room-password";
  const invite = publicEnvelope({
    from: HEX,
    fromName: "Alice",
    subject: "Design review invitation",
    kind: "calendar-invite",
    body: JSON.stringify({ event: "Design review", meeting: { password } }),
  });
  const reply = replyBody(invite, "Jan 1");
  const forward = forwardBody(invite, "Jan 1");
  expect(reply).toContain("Alice wrote:");
  expect(forward).toContain("Subject: Design review invitation");
  for (const body of [reply, forward]) {
    expect(body).not.toContain(password);
    expect(body).not.toContain("meeting");
    expect(body).not.toContain('{"');
  }
  expect(
    forwardBody(publicEnvelope({ ...invite, kind: "future-custom-kind" }), "Jan 1"),
  ).not.toContain(password);
});

test("isMailPubkey validates 64-hex", () => {
  expect(isMailPubkey(HEX)).toBe(true);
  expect(isMailPubkey(HEX.toUpperCase())).toBe(false); // lowercase only
  expect(isMailPubkey("abc")).toBe(false);
  expect(isMailPubkey(null)).toBe(false);
});
