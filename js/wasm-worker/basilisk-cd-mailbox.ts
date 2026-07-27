// basilisk-cd-mailbox.ts — SAB command channel for insertCd/ejectCd.
// The emul thread never drains worker onmessage, so media ops are posted as
// Atomics flags + a pre-shared CD image SAB that idleWait drains. Leaf module.

/** Max CD image size we accept for hot-insert (bytes).
 *  Pre-allocated as a SAB at boot (worker can't accept a new SAB mid-emul),
 *  so keep this modest — 128 MiB was enough to pressure smaller tabs during
 *  Welcome-to-Macintosh. 32 MiB covers typical Mac OS tools ISOs. */
export const CD_MAX_BYTES = 32 * 1024 * 1024;

/** Int32 indices into the CD control SAB. */
export const CD_CTRL = Object.freeze({
  /** 0=idle, 1=insert pending, 2=eject pending, 3=done/ack, 4=error. */
  op: 0,
  /** Image byte length for insert (≤ CD_MAX_BYTES). */
  size: 1,
  /** Nonzero while media is present (worker maintains; host may read). */
  present: 2,
});

export const CD_CTRL_I32_LEN = 4;
export const CD_CTRL_BYTES = CD_CTRL_I32_LEN * 4;

export const CD_OP = Object.freeze({
  IDLE: 0,
  INSERT: 1,
  EJECT: 2,
  ACK: 3,
  ERROR: 4,
});
