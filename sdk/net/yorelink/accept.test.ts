// A `<scheme>:join?…` link asks before it joins, whatever app it names.

import { expect, test } from "bun:test";
import type { MessageDialogOptions } from "../../system/dialog.ts";
import { setDialogWorkerTransport } from "../../system/dialog/internal/transport.ts";
import { acceptInvite } from "./accept.ts";
import { roomIdForSecret } from "./invite.ts";

const LINK = new URL(`page:join?s=secret123456&k=${"a".repeat(64)}`);

async function withAnswer<T>(
  answer: boolean,
  run: () => Promise<T>,
): Promise<{ value: T; asked: { message: string; opts: MessageDialogOptions }[] }> {
  const asked: { message: string; opts: MessageDialogOptions }[] = [];
  const release = setDialogWorkerTransport({
    confirm: (message: string, opts: MessageDialogOptions) => {
      asked.push({ message, opts });
      return Promise.resolve(answer);
    },
  } as Parameters<typeof setDialogWorkerTransport>[0]);
  try {
    return { value: await run(), asked };
  } finally {
    release();
  }
}

test("an invite is joined only once the user agrees, and Enter does not", async () => {
  const no = await withAnswer(false, () => acceptInvite(LINK, "Page"));
  expect(no.value).toBe("declined");
  expect(no.asked).toHaveLength(1);
  expect(no.asked[0]?.message).toStartWith("Join this live Page document?");
  expect(no.asked[0]?.opts.defaultButton).toBe("cancel");

  const yes = await withAnswer(true, () => acceptInvite(LINK, "Page"));
  expect(yes.value).toEqual({
    roomId: await roomIdForSecret("secret123456"),
    secret: "secret123456",
    hostPubkey: "a".repeat(64),
  });
});

test("a link that is no invite asks nothing", async () => {
  const { value, asked } = await withAnswer(true, () => acceptInvite(new URL("page:new"), "Page"));
  expect(value).toBeNull();
  expect(asked).toEqual([]);
});
