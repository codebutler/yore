import { expect, test } from "bun:test";
import { HOSTED_WINDOW_FILTER, syncHostedWindowFilter } from "./window-host-filter.ts";

test("only a visible ordinary hosted window gets the live presence filter", () => {
  let filter = "";
  let writes = 0;
  const element = {
    style: {
      get filter() {
        return filter;
      },
      set filter(value: string) {
        filter = value;
        writes++;
      },
    },
  } as HTMLElement;

  syncHostedWindowFilter(element, true, false);
  expect(filter).toBe(HOSTED_WINDOW_FILTER);
  syncHostedWindowFilter(element, true, false);
  expect(writes).toBe(1); // The compositor watches style mutations.

  syncHostedWindowFilter(element, true, true);
  expect(filter).toBe("");
  syncHostedWindowFilter(element, false, false);
  expect(writes).toBe(2);

  filter = "blur(2px)";
  syncHostedWindowFilter(element, false, false);
  expect(filter).toBe("blur(2px)");
  expect(writes).toBe(2);
});
