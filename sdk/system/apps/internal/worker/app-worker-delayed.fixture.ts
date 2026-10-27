// A replacement that keeps its staged window open while the user changes
// the live frame; the swap must publish the latest frame state.
import type { AppFactoryContext } from "../app-registry-types.ts";
import { create as createFixture } from "./app-worker.fixture.ts";

export function create(context: AppFactoryContext) {
  const instance = createFixture(context);
  return {
    ...instance,
    show: async () => {
      await instance.show();
      await new Promise((resolve) => setTimeout(resolve, 500));
    },
  };
}
