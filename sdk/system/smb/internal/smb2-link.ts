// One connection to an SMB2 server as a client has it: requests are numbered
// here, as many at once as the server lets us, and each answer goes to the
// request it names, in whatever order they come ([MS-SMB2] 3.2.4, 3.2.5).
//
// Once `secure` was called every request is signed, and once `seal` was called
// it is sealed. An answer that is not kept in the same way is no answer:
// somebody between the two computers would have written it.
import { YoreError } from "../../../std/errors.ts";
import { computeSmb2Signature } from "./crypto.ts";
import { encodeDirectTcpFrame, SmbStreamFramer } from "./netbios.ts";
import { SmbStatusError } from "./shares.ts";
import type { SmbByteStream } from "./smb-client.ts";
import { parseSmb2Header, SMB2_FLAG, SMB2_HEADER_SIZE } from "./smb2.ts";
import { type Smb3Keys, sealedFor, smb3Opener, smb3Sealer } from "./smb3-keys.ts";
import { constantTimeEqual, NTSTATUS } from "./types.ts";

const MAX_FRAME_BYTES = 1024 * 1024;
/** How many requests we would have under way at most. */
const MOST_AT_ONCE = 32;
/** The number of what a server says unasked. */
const UNASKED = 0xffffffffffffffffn;

interface Waiting {
  resolve(answer: Uint8Array): void;
  reject(error: Error): void;
  /** Counts its time anew. */
  again(): void;
  /** Its request was sealed, and so must the answer be. */
  readonly isSealed: boolean;
}

export interface SmbSecrets {
  readonly dialect: number;
  readonly sessionId: bigint;
  readonly keys: Smb3Keys;
}

export const somebodyElse = (): YoreError =>
  new YoreError("Somebody else answers in the server's name", "EACCES");

/** Whether `answer` was signed by who has the key. */
export async function isSignedWith(
  { dialect, keys }: SmbSecrets,
  answer: Uint8Array,
): Promise<boolean> {
  const { flags } = parseSmb2Header(answer) ?? { flags: 0 };
  return (
    (flags & SMB2_FLAG.SIGNED) !== 0 &&
    constantTimeEqual(
      await computeSmb2Signature(dialect, keys.signing, answer),
      answer.subarray(48, SMB2_HEADER_SIZE),
    )
  );
}

export class Smb2Link {
  readonly #stream: SmbByteStream;
  readonly #timeoutMs: number;
  readonly #framer = new SmbStreamFramer({ directTcp: true, maxBytes: MAX_FRAME_BYTES });
  readonly #waiting = new Map<bigint, Waiting>();
  /** Those that may not be sent yet. */
  readonly #turns: (() => void)[] = [];
  /** How many more requests the server takes. */
  #credits = 1;
  #next = 0n;
  #secrets: SmbSecrets | null = null;
  #sealing: {
    readonly seal: ReturnType<typeof smb3Sealer>;
    readonly open: ReturnType<typeof smb3Opener>;
  } | null = null;
  /** All that was said, to and fro, until somebody was let in: from 3.1.1 on
   *  the keys come from it, too, so that nobody between changed any of it. */
  #beginning: Uint8Array[] | null = [];
  #ended: Error | null = null;
  /** When the server last said anything. */
  #heardAt = 0;

  constructor(stream: SmbByteStream, timeoutMs: number) {
    this.#stream = stream;
    this.#timeoutMs = timeoutMs;
    stream.onData = (bytes) => {
      this.#heardAt = Date.now();
      try {
        for (const { payload } of this.#framer.push(bytes)) this.#receive(payload);
      } catch (error) {
        this.close(error instanceof Error ? error : new Error(String(error)));
      }
    };
    stream.onClose = () => {
      this.close();
    };
  }

  get isOver(): boolean {
    return this.#ended !== null;
  }
  /** Nothing goes over one that has ended. */
  #begin(): void {
    if (this.#ended) throw this.#ended;
  }

  get beginning(): readonly Uint8Array[] {
    return this.#beginning ?? [];
  }

  /** Somebody was let in; null: without secrets, as a guest is. */
  secure(secrets: SmbSecrets | null): void {
    this.#secrets = secrets;
    this.#beginning = null;
  }

  /** From now on nobody between can read it either. */
  seal(): void {
    if (this.#sealing || !this.#secrets) return;
    const { keys, sessionId } = this.#secrets;
    this.#sealing = {
      seal: smb3Sealer(keys.fromClient, sessionId),
      open: smb3Opener(keys.fromServer),
    };
  }

  /** Sends a request and gives its answer, whatever that says. */
  async call(request: Uint8Array): Promise<Uint8Array> {
    this.#begin();
    if (this.#credits > 0) this.#credits--;
    else await new Promise<void>((go) => this.#turns.push(go));
    // (Waiting for a turn, it may have ended.)
    this.#begin();
    const bytes = new Uint8Array(request);
    const view = new DataView(bytes.buffer);
    const id = this.#next++;
    view.setBigUint64(24, id, true);
    // Each answer gives back what its request took, and some more at first.
    const under = this.#waiting.size + 1;
    view.setUint16(14, Math.max(1, MOST_AT_ONCE + 1 - this.#credits - under), true);
    const secrets = this.#secrets;
    const sealing = this.#sealing;
    const answer = new Promise<Uint8Array>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const end = () => {
        clearTimeout(timer);
        this.#waiting.delete(id);
      };
      const waiting: Waiting = {
        isSealed: sealing !== null,
        resolve(answered) {
          end();
          resolve(answered);
        },
        reject(error) {
          end();
          reject(error);
        },
        again: () => {
          clearTimeout(timer);
          const since = Date.now();
          timer = setTimeout(() => {
            const late = new SmbStatusError(NTSTATUS.CANCELLED, "SMB request timed out");
            waiting.reject(late);
            // It said nothing at all meanwhile: whoever asks next has to
            // connect anew.
            if (this.#heardAt < since) this.close(late);
          }, this.#timeoutMs);
        },
      };
      waiting.again();
      this.#waiting.set(id, waiting);
    });
    // Heard below, after what is awaited first.
    answer.catch(() => {});
    if (secrets && !sealing) {
      view.setUint32(16, (view.getUint32(16, true) | SMB2_FLAG.SIGNED) >>> 0, true);
      bytes.set(await computeSmb2Signature(secrets.dialect, secrets.keys.signing, bytes), 48);
    }
    const message = sealing ? await sealing.seal(bytes) : bytes;
    this.#beginning?.push(bytes);
    if (!this.isOver) this.#stream.send(encodeDirectTcpFrame(message));
    const beginning = this.#beginning;
    if (!beginning) return answer;
    const answered = await answer;
    beginning.push(answered);
    return answered;
  }

  readonly #forged = (): void => {
    this.close(somebodyElse());
  };

  #receive(message: Uint8Array): void {
    const sealedAs = sealedFor(message);
    if (sealedAs === null) {
      this.#take(message, false);
      return;
    }
    if (!this.#sealing || sealedAs !== this.#secrets?.sessionId) {
      this.#forged();
      return;
    }
    this.#sealing.open(message).then((opened) => {
      if (opened) this.#take(opened, true);
      else this.#forged();
    }, this.#forged);
  }

  #take(answer: Uint8Array, wasSealed: boolean): void {
    const header = parseSmb2Header(answer);
    if (!header || !(header.flags & SMB2_FLAG.SERVER_TO_REDIR)) {
      this.close(new SmbStatusError(NTSTATUS.INVALID_SMB, "not an SMB2 answer"));
      return;
    }
    const { messageId, status, flags, creditRequest: granted } = header;
    this.#credits = Math.min(this.#credits + granted, 8192);
    while (this.#credits > 0 && this.#turns.length) {
      this.#credits--;
      this.#turns.shift()?.();
    }
    if (messageId === UNASKED) return;
    const waiting = this.#waiting.get(messageId);
    // One that was given up.
    if (!waiting) return;
    if (status === NTSTATUS.PENDING && flags & SMB2_FLAG.ASYNC_COMMAND) {
      waiting.again();
      return;
    }
    const secrets = this.#secrets;
    // (A server that knows the session no more has nothing to sign that with.)
    if (
      secrets &&
      (status === NTSTATUS.USER_SESSION_DELETED || status === NTSTATUS.NETWORK_SESSION_EXPIRED)
    ) {
      this.close(new SmbStatusError(status, "the session is over"));
      return;
    }
    if (!secrets || wasSealed) {
      waiting.resolve(answer);
      return;
    }
    if (waiting.isSealed) {
      this.#forged();
      return;
    }
    isSignedWith(secrets, answer).then((isTheirs) => {
      if (isTheirs) waiting.resolve(answer);
      else this.#forged();
    }, this.#forged);
  }

  /** Whatever waits still fails with `error`. */
  close(error?: Error): void {
    if (this.#ended) return;
    const why = error ?? new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "SMB connection closed");
    this.#ended = why;
    this.#stream.onData = null;
    this.#stream.onClose = null;
    this.#stream.close();
    for (const each of Array.from(this.#waiting.values())) each.reject(why);
    for (const go of this.#turns.splice(0)) go();
  }
}
