// Library source (Bus dispatch stubs) is interpreted apart from the user's
// script. Its errors arrive through onError before this promise settles, and
// a library-only stack has no user frame to release the printer. The caller
// flushes in `onSettled`.

export async function interpretLibrarySource(
  interpret: (source: string) => Promise<number>,
  source: string,
  onSettled: () => void,
): Promise<number> {
  try {
    return await interpret(source);
  } finally {
    onSettled();
  }
}
