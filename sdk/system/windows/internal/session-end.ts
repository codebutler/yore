// Whether windows are being closed because the session is ending, not by their
// user. Closing a draft or a note says it is done with, so it is thrown away;
// the end of a session says nothing of the sort: it is there again next time.

let ending = 0;

/** Runs `quit`, an app's quit for the end of its session. The user may still
 *  refuse it: closing means what it did once it is over. */
export async function quitForSessionEnd<T>(quit: () => Promise<T>): Promise<T> {
  ending++;
  try {
    return await quit();
  } finally {
    ending--;
  }
}

/** Whether a window that closes now is closed by the end of the session: what
 *  it shows is kept, even where closing it would throw it away. */
export function isSessionEnding(): boolean {
  return ending > 0;
}

const quitting = new Set<string>();

/** Says that app `id` is quitting: its windows are closed one after the other,
 *  by the app's end and not each by its user. Returns what ends it. */
export function noteAppQuitting(id: string): () => void {
  quitting.add(id);
  return () => {
    quitting.delete(id);
  };
}

/** Whether a window of app `id` that closes now is closed because the app
 *  quits. */
export function isAppQuitting(id: string): boolean {
  return quitting.has(id);
}
