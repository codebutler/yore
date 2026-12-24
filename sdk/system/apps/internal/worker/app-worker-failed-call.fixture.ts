// A worker app that tells what it got from a service call the page refused.
import type { AppFactoryContext } from "../app-registry-types.ts";

export function create(context: AppFactoryContext) {
  return {
    show: () => Promise.resolve(),
    failedRead: () =>
      context.content.readText("missing").then(
        () => null,
        (error: unknown) => ({
          text: String(error),
          name: (error as Error).name,
          message: (error as Error).message,
          code: (error as { code?: unknown }).code,
        }),
      ),
  };
}
