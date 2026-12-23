// What programs have told the user since they logged in. In memory only: what
// others wrote to them is not left on the disk.
import type { Notice } from "../../../sdk/platform/notices.ts";

const MOST = 50;

export interface NoticeLog {
  /** The newest first. */
  all(): readonly Notice[];
  /** A new one, or the one of that id as it is now (a progress). */
  put(notice: Notice): void;
  clear(): void;
  onChange(changed: () => void): () => void;
}

export function createNoticeLog(): NoticeLog {
  let notices: readonly Notice[] = [];
  const listeners = new Set<() => void>();
  const now = (next: readonly Notice[]) => {
    notices = next;
    for (const listener of listeners) listener();
  };
  return {
    all: () => notices,
    put(notice) {
      now([notice, ...notices.filter(({ id }) => id !== notice.id)].slice(0, MOST));
    },
    clear() {
      if (notices.length) now([]);
    },
    onChange(changed) {
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
  };
}
