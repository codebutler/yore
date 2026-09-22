import { describe, expect, test } from "bun:test";
import { deliverSearch, type PendingSearch, type SearchActions } from "./code-editor-search.ts";

function recorder(): SearchActions & { readonly calls: PendingSearch[] } {
  const calls: PendingSearch[] = [];
  return {
    calls,
    openSearch: () => calls.push("open-search"),
    findNext: () => calls.push("find-next"),
    findPrevious: () => calls.push("find-previous"),
  };
}

describe("code editor search", () => {
  test("queues Find until the editor handle exists", () => {
    const queue: PendingSearch[] = [];
    deliverSearch(null, "open-search", queue);
    deliverSearch(null, "find-next", queue);
    expect(queue).toEqual(["open-search", "find-next"]);
  });

  test("runs a queued Find once the handle is mounted", () => {
    const handle = recorder();
    const queue: PendingSearch[] = [];
    deliverSearch(handle, "open-search", queue);
    deliverSearch(handle, "find-previous", queue);
    expect(handle.calls).toEqual(["open-search", "find-previous"]);
    expect(queue).toEqual([]);
  });
});
