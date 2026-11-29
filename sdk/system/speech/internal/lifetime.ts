/** A desktop session awaits only its voices and their pending disposal. */
interface Session {
  voices: Set<() => Promise<void>>;
  pending: Set<Promise<void>>;
  failures: unknown[];
  closed: boolean;
}
let selected: Session | null = null;
export function ownVoice(dispose: () => Promise<void>): () => Promise<void> {
  const session = selected;
  let disposal: Promise<void> | null = null;
  const close = () => {
    if (disposal) return disposal;
    session?.voices.delete(close);
    disposal = dispose();
    if (session) {
      const observed = disposal.then(
        () => {},
        (error: unknown) => {
          session.failures.push(error);
        },
      );
      session.pending.add(observed);
      void observed.then(() => session.pending.delete(observed));
    }
    return disposal;
  };
  if (session?.closed) throw new Error("Speech session closing");
  session?.voices.add(close);
  return close;
}
export function beginSpeechSession() {
  if (selected) throw new Error("Speech session already bound");
  const session: Session = { voices: new Set(), pending: new Set(), failures: [], closed: false };
  selected = session;
  let disposal: Promise<void> | null = null;
  return () => {
    if (disposal) return disposal;
    session.closed = true;
    disposal = Promise.resolve().then(async () => {
      try {
        for (const close of session.voices) void close().catch(() => {});
        await Promise.all(session.pending);
        if (session.failures.length)
          throw new AggregateError(session.failures, "Speech session disposal failed");
      } finally {
        if (selected === session) selected = null;
      }
    });
    return disposal;
  };
}
