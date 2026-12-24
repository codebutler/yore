// Which system calls a program in a sandbox (bubblewrap.ts) may not make: a
// filter for the kernel (seccomp, a classic BPF program). What it takes away
// are parts of the kernel no such program has a use for, and through which one
// would get further than its sandbox if the kernel has a fault there: other
// users' keys, mounts, namespaces, BPF, io_uring.

/** By processor: the kernel's name for it, and the numbers of the calls. */
const MACHINES = {
  x64: {
    audit: 0xc000003e,
    clone: 56,
    ioctl: 16,
    socket: 41,
    refused: [
      103,
      163,
      179,
      248,
      249,
      250,
      279,
      237,
      239,
      238,
      256, // syslog … migrate_pages
      272,
      308,
      165,
      166,
      155,
      161, // unshare … chroot
      298,
      321,
      323,
      246,
      320,
      175,
      313,
      176,
      304, // perf … open_by_handle_at
    ],
    traces: [101, 310, 311],
  },
  arm64: {
    audit: 0xc00000b7,
    clone: 220,
    ioctl: 29,
    socket: 198,
    refused: [
      116, 89, 60, 217, 218, 219, 239, 235, 236, 237, 238, 97, 268, 40, 39, 41, 51, 241, 280, 282,
      104, 294, 105, 273, 106, 265,
    ],
    traces: [117, 270, 271],
  },
} as const;

export type Machine = keyof typeof MACHINES;

/** The same everywhere, and said not to exist, so that a program does it the
 *  older way: clone3 (whose flags a filter cannot see), io_uring, the mount
 *  calls. */
const NEWER = [435, 425, 426, 427, 428, 429, 430, 431, 432, 433, 442];

const [EPERM, ENOSYS, EAFNOSUPPORT] = [1, 38, 97];
const ALLOW = 0x7fff0000;
const refuse = (error: number) => 0x00050000 | error;

const CLONE_NEWUSER = 0x10000000;
/** Both type into the terminal the desktop was started from. */
const [TIOCSTI, TIOCLINUX] = [0x5412, 0x541c];
const [AF_UNIX, AF_INET, AF_INET6, AF_NETLINK] = [1, 2, 10, 16];
/** What asks the kernel about the network, and hears of devices. */
const [NETLINK_ROUTE, NETLINK_KOBJECT_UEVENT] = [0, 15];

// struct seccomp_data: the call, the machine, and the low half of an argument.
const [CALL, MACHINE] = [0, 4];
const argument = (index: number) => 16 + 8 * index;

/** The filter, as the kernel takes it. `traces`: programs in the sandbox may
 *  look into each other, as Wine's do. */
export function systemCallFilter(
  machine: Machine,
  { traces = false }: { readonly traces?: boolean } = {},
): Uint8Array<ArrayBuffer> {
  const { audit, clone, ioctl, socket, refused, traces: looking } = MACHINES[machine];
  const code: [operation: number, ifSo: number, ifNot: number, value: number][] = [];
  const load = (at: number) => code.push([0x20, 0, 0, at]);
  const give = (answer: number) => code.push([0x06, 0, 0, answer]);
  /** What follows for one that is `value`; the others go past it. */
  const when = (value: number, does: () => void, operation = 0x15) => {
    const at = code.push([operation, 0, 0, value]);
    does();
    code[at - 1] = [operation, 0, code.length - at, value];
  };
  const answer = (value: number, given: number) => {
    when(value, () => give(given));
  };

  load(MACHINE);
  // Calls for another kind of processor have other numbers.
  code.push([0x15, 1, 0, audit]);
  give(refuse(ENOSYS));
  load(CALL);
  // From this number on they are x32's.
  if (machine === "x64") when(0x40000000, () => give(refuse(ENOSYS)), 0x35);
  for (const call of [...refused, ...(traces ? [] : looking)]) answer(call, refuse(EPERM));
  for (const call of NEWER) answer(call, refuse(ENOSYS));
  when(clone, () => {
    load(argument(0));
    when(CLONE_NEWUSER, () => give(refuse(EPERM)), 0x45);
    give(ALLOW);
  });
  when(ioctl, () => {
    load(argument(1));
    answer(TIOCSTI, refuse(EPERM));
    answer(TIOCLINUX, refuse(EPERM));
    give(ALLOW);
  });
  when(socket, () => {
    load(argument(0));
    for (const family of [AF_UNIX, AF_INET, AF_INET6]) answer(family, ALLOW);
    when(AF_NETLINK, () => {
      load(argument(2));
      answer(NETLINK_ROUTE, ALLOW);
      answer(NETLINK_KOBJECT_UEVENT, ALLOW);
    });
    give(refuse(EAFNOSUPPORT));
  });
  give(ALLOW);

  const bytes = new Uint8Array(code.length * 8);
  const view = new DataView(bytes.buffer);
  for (const [index, [operation, ifSo, ifNot, value]] of code.entries()) {
    view.setUint16(index * 8, operation, true);
    view.setUint8(index * 8 + 2, ifSo);
    view.setUint8(index * 8 + 3, ifNot);
    view.setUint32(index * 8 + 4, value, true);
  }
  return bytes;
}
