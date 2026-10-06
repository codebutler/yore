import type { CheckpointOptions, SessionParticipant, VersionListRow } from "../../files.ts";

interface FileSessionActions {
  checkpoint(options?: CheckpointOptions): Promise<VersionListRow | null>;
  addParticipants(people: SessionParticipant[]): Promise<void>;
  end(): Promise<void>;
}

export let createFileSession: (
  id: string,
  fileId: string,
  actions: FileSessionActions,
) => FileSession;

/** A session a program opened on a file with `Files.beginSession`: its writes are grouped in the file's history until `end`. */
export class FileSession {
  static {
    createFileSession = (id, fileId, actions) => new FileSession(id, fileId, actions);
  }
  /** The session's id: pass it as a write's `session` option. */
  readonly id: string;
  /** The id of the file it is on. */
  readonly fileId: string;
  #ended = false;
  #ending: Promise<void> | null = null;
  private constructor(
    id: string,
    fileId: string,
    private readonly actions: FileSessionActions,
  ) {
    this.id = id;
    this.fileId = fileId;
  }
  /** True until the session ends. */
  get open(): boolean {
    return !this.#ended;
  }
  /** Keeps the file as it is now as a version of this session, optionally named. */
  async checkpoint(opts?: CheckpointOptions): Promise<VersionListRow | null> {
    return this.actions.checkpoint(opts);
  }
  /** Records more people taking part (someone joined a shared session). */
  async addParticipants(people: SessionParticipant[]): Promise<void> {
    if (!this.#ended) await this.actions.addParticipants(people);
  }
  /** Ends the session: the file's state now is kept as its close. Ending twice does nothing. */
  end(): Promise<void> {
    if (this.#ending) return this.#ending;
    this.#ended = true;
    this.#ending = Promise.resolve().then(() => this.actions.end());
    return this.#ending;
  }
}
