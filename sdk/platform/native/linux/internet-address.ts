// Whether an address is out on the Internet, or somewhere a stranger's
// program has no business: this computer, its network, or an address that
// only means one of those.
import { BlockList, isIPv4, isIPv6 } from "node:net";

const LOCAL_4 = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  LOCAL_4.addSubnet(network, bits, "ipv4");

/** An IPv6 address's eight groups. */
function groups(address: string): number[] {
  const plain = address.replace(/%.*$/, "");
  // A dotted tail (`::ffff:10.0.0.1`) is two groups.
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(plain);
  const pair = (a = "", b = "") => (Number(a) * 256 + Number(b)).toString(16);
  const text = dotted
    ? `${dotted[1] ?? ""}${pair(dotted[2], dotted[3])}:${pair(dotted[4], dotted[5])}`
    : plain;
  const [head = "", tail] = text.split("::");
  const read = (part: string) => (part ? part.split(":").map((each) => parseInt(each, 16)) : []);
  const [before, after] = [read(head), read(tail ?? "")];
  return tail === undefined
    ? before
    : [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

const quad = (high = 0, low = 0) =>
  [high >> 8, high & 255, low >> 8, low & 255].map(String).join(".");

export function isInternetAddress(address: string): boolean {
  if (isIPv4(address)) return !LOCAL_4.check(address, "ipv4");
  if (!isIPv6(address)) return false;
  const all = groups(address);
  const [first = 0, second = 0] = all;
  const start = all.slice(0, 6).join(",");
  // An IPv4 address inside: mapped, translated (NAT64), or 6to4.
  if (start === "0,0,0,0,0,65535" || start === `100,65435,0,0,0,0`)
    return isInternetAddress(quad(all[6], all[7]));
  if (first === 0x2002) return isInternetAddress(quad(second, all[2]));
  // Only 2000::/3 is handed out on the Internet.
  return (first & 0xe000) === 0x2000;
}
