/** Waits for `work` while the app quits, but not longer than `ms`: it saves
 *  nothing, and may hang. The log names it when it is left behind. */
export async function lastWait(work: Promise<unknown>, what: string, ms = 2000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[quit] did not wait longer for ${what}`);
      resolve();
    }, ms);
  });
  try {
    await Promise.race([work, limit]);
  } catch (error) {
    console.warn(`[quit] ${what} failed: ${String(error)}`);
  } finally {
    clearTimeout(timer);
  }
}
