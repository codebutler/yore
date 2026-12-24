import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, mock, test } from "bun:test";
import { parsePeerPolicy, peerPolicy } from "./peer-policy.ts";

const asked: string[] = [];
let agree: readonly string[] | undefined;
let answer: string | null = null;
await mock.module("../../dialog.ts", () => ({
  messageDialog: (message: string, options: { agree?: readonly string[] }) => {
    return fixturePromise(() => {
      asked.push(message);
      agree = options.agree;
      return answer;
    });
  },
}));
const notified: string[] = [];
await mock.module("../../notify.ts", () => ({
  notify: (text: string) => {
    notified.push(text);
  },
}));
const { askPeer } = await import("./peer-request.ts");

const KEY = "c".repeat(64);
const request = {
  pubkey: KEY,
  name: "Ada",
  grant: "shell",
  title: "Remote Shell",
  wants: "open a remote shell",
};

test("a stored policy keeps only well-formed entries", () => {
  expect(parsePeerPolicy(null)).toEqual({ trusted: [], blocked: [] });
  expect(parsePeerPolicy("not json")).toEqual({ trusted: [], blocked: [] });
  expect(
    parsePeerPolicy(
      JSON.stringify({
        trusted: [{ pubkey: KEY, name: "Ada", grants: ["view", 3] }, { pubkey: "short" }],
        blocked: [{ pubkey: "d".repeat(64), name: 7 }],
      }),
    ),
  ).toEqual({
    trusted: [{ pubkey: KEY, name: "Ada", grants: ["view"] }],
    blocked: [{ pubkey: "d".repeat(64), name: "" }],
  });
});

test("trusted and blocked requesters are answered without a dialog", async () => {
  const policy = peerPolicy("yore.test.peerPolicy.answers");
  asked.length = 0;
  answer = "Always Allow";
  expect(await askPeer(policy, request)).toBe("allow");
  expect(asked.length).toBe(1);
  // Another computer opens the question, so what lets it in waits; a refusal does not.
  expect(agree).toEqual(["Allow Once", "Always Allow"]);
  expect(policy.decide(KEY, "shell")).toBe("trusted");

  expect(await askPeer(policy, request)).toBe("allow");
  expect(asked.length).toBe(1);
  expect(notified.at(-1)).toContain("is trusted to open a remote shell");

  policy.forget(KEY);
  answer = "Block";
  expect(await askPeer(policy, request)).toBe("block");
  expect(asked.length).toBe(2);
  expect(await askPeer(policy, request)).toBe("block");
  expect(asked.length).toBe(2);

  policy.forget(KEY);
  answer = "Allow Once";
  expect(await askPeer(policy, request)).toBe("allow");
  expect(policy.decide(KEY, "shell")).toBe("ask");
  answer = null;
  expect(await askPeer(policy, request)).toBe("deny");
  expect(asked.length).toBe(4);
  // The name is theirs to choose: it stays one name, before the start of the key.
  await askPeer(policy, { ...request, name: "Ada\n\nIt is\u202e verified." });
  expect(asked.at(-1)).toStartWith("Allow Ada It is verified. (cccccccccccc…) to open");
});
