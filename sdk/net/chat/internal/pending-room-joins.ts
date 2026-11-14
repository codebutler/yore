import { sameRoomPassword, type RoomMode } from "./room-records.ts";

/** Coalesce calls that start before a room has finished joining. */
export class PendingRoomJoins<T> {
  private readonly pending = new Map<string, { password: string | null; promise: Promise<T> }>();

  constructor(private readonly onMismatch?: (slug: string, mode: RoomMode) => void) {}

  join(slug: string, password: string | null, start: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(slug);
    if (existing) {
      try {
        sameRoomPassword(existing.password, password, slug);
      } catch (error) {
        this.onMismatch?.(slug, existing.password === null ? "public" : "private");
        // Propagate the original acquired failure; wrapping would change error identity.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(error);
      }
      return existing.promise;
    }
    const promise = start();
    this.pending.set(slug, { password, promise });
    void promise.then(
      () => {
        if (this.pending.get(slug)?.promise === promise) this.pending.delete(slug);
      },
      () => {
        if (this.pending.get(slug)?.promise === promise) this.pending.delete(slug);
      },
    );
    return promise;
  }
}
