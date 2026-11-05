/** Serializes Text's one-session policy and gives close/quit an awaited receipt
 * for starts that have not published a session yet. */
export class ShareStarts<Entry> {
  #tail: Promise<void> = Promise.resolve();
  #jobs = new Set<{ entry: Entry; controller: AbortController; promise: Promise<unknown> }>();

  run<T>(entry: Entry, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    for (const job of this.#jobs) job.controller.abort(new Error("Text sharing start superseded"));
    const controller = new AbortController();
    const promise = this.#tail.then(() => {
      controller.signal.throwIfAborted();
      return start(controller.signal);
    });
    const job = { entry, controller, promise };
    this.#jobs.add(job);
    this.#tail = promise.then(
      () => {
        this.#jobs.delete(job);
      },
      () => {
        this.#jobs.delete(job);
      },
    );
    return promise;
  }

  async cancel(entry?: Entry): Promise<void> {
    const jobs = [...this.#jobs].filter((job) => entry === undefined || job.entry === entry);
    for (const job of jobs) job.controller.abort(new Error("Text sharing start cancelled"));
    const results = await Promise.allSettled(jobs.map((job) => job.promise));
    const errors: unknown[] = [];
    results.forEach((result, index) => {
      if (result.status === "rejected" && result.reason !== jobs[index]?.controller.signal.reason)
        errors.push(result.reason);
    });
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Text sharing starts failed during cancellation");
  }
}
