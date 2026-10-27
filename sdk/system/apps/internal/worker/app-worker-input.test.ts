import { expect, test } from "bun:test";
import { deliverWorkerInput } from "./app-worker-input.ts";

test("an unavailable measure aborts one input without faulting later input", () => {
  const reported: unknown[] = [];
  const error = new Error("measure timed out");
  expect(
    deliverWorkerInput(
      () => {
        throw error;
      },
      (failure) => reported.push(failure),
    ),
  ).toEqual({ type: "ignored" });
  expect(reported).toEqual([error]);
  expect(
    deliverWorkerInput(
      () => ({ type: "consume" }),
      () => {},
    ),
  ).toEqual({
    type: "consume",
  });
});
