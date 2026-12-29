/** @import { Page } from "playwright" */

/** Starts a Windows or Mac program that did not come with Yore: `start` waits
 *  for the question before it runs, and this answers it.
 *  @template T
 *  @param {Page} page
 *  @param {() => Promise<T>} start
 *  @param {"Run" | "Run with My Files"} [answer]
 *  @returns {Promise<T>} */
export async function startAndAnswer(page, start, answer = "Run with My Files") {
  const started = start();
  await Promise.race([
    page.getByRole("button", { name: answer, exact: true }).click({ timeout: 60_000 }),
    started.then(() => {
      throw new Error("the program was started without a question");
    }),
  ]);
  return started;
}
