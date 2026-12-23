// How a password crosses the session bus unread: both sides agree on a key
// (Diffie-Hellman, then HKDF) and the password goes as AES. The Secret
// Service's sessions and the keyring's prompter both speak it, each with a
// group of its own.
// https://specifications.freedesktop.org/secret-service/latest/transfer-secrets.html
//
// It keeps a password from whoever only listens. A key that is not the other
// side's is not noticed: who the other side is, the bus says.
import {
  createCipheriv,
  createDecipheriv,
  createDiffieHellman,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/** The Oakley groups 2 and 5 (RFC 2409, RFC 3526). */
const FIRST =
  "ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e34" +
  "04ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6" +
  "f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece";
const PRIMES = {
  modp1024: `${FIRST}65381ffffffffffffffff`,
  modp1536:
    `${FIRST}45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552` +
    "bb9ed529077096966d670c354e4abc9804f1746c08ca237327ffffffffffffffff",
} as const;

export interface KeyAgreement {
  /** What the other side is told. */
  readonly publicKey: Uint8Array;
  /** The key both sides have, from what the other side told. */
  agree(theirs: Uint8Array): Uint8Array;
}

export function beginAgreement(group: keyof typeof PRIMES): KeyAgreement {
  const prime = Buffer.from(PRIMES[group], "hex");
  const mine = createDiffieHellman(prime, 2);
  const publicKey = new Uint8Array(mine.generateKeys());
  return {
    publicKey,
    agree(theirs) {
      const secret = mine.computeSecret(theirs);
      // As long as the group, whatever zeros it starts with.
      const whole = Buffer.alloc(prime.length);
      secret.copy(whole, prime.length - secret.length);
      const nothing = new Uint8Array();
      const key = new Uint8Array(hkdfSync("sha256", whole, nothing, nothing, 16));
      secret.fill(0);
      whole.fill(0);
      return key;
    },
  };
}

export interface Sealed {
  readonly iv: Uint8Array;
  readonly data: Uint8Array;
}

export function seal(key: Uint8Array, plain: Uint8Array): Sealed {
  const iv = new Uint8Array(randomBytes(16));
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const first = cipher.update(plain);
  return { iv, data: new Uint8Array(Buffer.concat([first, cipher.final()])) };
}

/** What was sealed. Throws for another key's, nearly always. */
export function unseal(key: Uint8Array, { iv, data }: Sealed): Uint8Array {
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  const parts = [decipher.update(data), decipher.final()];
  const whole = new Uint8Array(parts[0].length + parts[1].length);
  whole.set(parts[0]);
  whole.set(parts[1], parts[0].length);
  for (const part of parts) part.fill(0);
  return whole;
}

const EXCHANGE = "[sx-aes-1]";

/** One side's part of the prompter's exchange, as a text. */
export function writeExchange(publicKey: Uint8Array, sealed?: Sealed): string {
  const lines = { public: publicKey, ...(sealed ? { secret: sealed.data, iv: sealed.iv } : {}) };
  const written = Object.entries(lines).map(
    ([name, value]) => `${name}=${Buffer.from(value).toString("base64")}\n`,
  );
  return `${EXCHANGE}\n${written.join("")}`;
}

/** The other side's part; null for what is none. */
export function readExchange(text: string): { publicKey: Uint8Array; sealed?: Sealed } | null {
  const lines = text.split("\n").map((line) => line.trim());
  const start = lines.indexOf(EXCHANGE);
  if (start < 0) return null;
  const fields = new Map<string, Uint8Array>();
  for (const line of lines.slice(start + 1)) {
    const at = line.indexOf("=");
    if (at < 0) break;
    fields.set(line.slice(0, at), new Uint8Array(Buffer.from(line.slice(at + 1), "base64")));
  }
  const publicKey = fields.get("public");
  if (!publicKey?.length) return null;
  const data = fields.get("secret");
  const iv = fields.get("iv");
  return data?.length && iv?.length ? { publicKey, sealed: { data, iv } } : { publicKey };
}
