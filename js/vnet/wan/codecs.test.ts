import { test, expect } from "bun:test";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ipToLong,
  GrowableRingbuffer,
  ETHERTYPE_IPV4,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  type PacketSpec,
} from "./codecs.ts";

const mac = (s: string) => new Uint8Array(s.split(":").map((x) => parseInt(x, 16)));
const ip = (s: string) => new Uint8Array(s.split(".").map((x) => parseInt(x, 10)));

const GW_MAC = mac("52:54:00:cb:00:03");
const VM_MAC = mac("52:54:00:cb:01:01");
const VM_IP = ip("10.0.2.100");
const DEST_IP = ip("93.184.216.34");

/** Serialize a spec into a standalone frame (copied out of the shared scratch buffer). */
function frameOf(spec: PacketSpec): Uint8Array {
  const out = createEthEncoderBuf();
  return new Uint8Array(makePacket(out, spec));
}

test("TCP SYN round-trips: parse recovers every field", () => {
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_TCP, src: VM_IP, dest: DEST_IP, id: 2345, ttl: 64 },
    tcp: {
      sport: 51000,
      dport: 80,
      seq: 1000,
      ackn: 0,
      winsize: 64240,
      syn: true,
      options: { mss: 1460 },
    },
  };

  const frame = frameOf(spec);
  const p = parseEthernet(frame);

  expect(p.eth?.ethertype).toBe(ETHERTYPE_IPV4);
  expect([...(p.eth?.dest ?? [])]).toEqual([...GW_MAC]);
  expect([...(p.eth?.src ?? [])]).toEqual([...VM_MAC]);

  expect(p.ipv4?.proto).toBe(IPV4_PROTO_TCP);
  expect([...(p.ipv4?.src ?? [])]).toEqual([...VM_IP]);
  expect([...(p.ipv4?.dest ?? [])]).toEqual([...DEST_IP]);
  expect(p.ipv4?.ttl).toBe(64);

  expect(p.tcp?.syn).toBe(true);
  expect(p.tcp?.ack).toBe(false);
  expect(p.tcp?.sport).toBe(51000);
  expect(p.tcp?.dport).toBe(80);
  expect(p.tcp?.seq).toBe(1000);
  expect(p.tcp?.ackn).toBe(0);
  expect(p.tcp?.winsize).toBe(64240);
  // The 4-byte MSS option pushes the data offset from 5 to 6 words.
  expect(p.tcp?.doff).toBe(6);
  expect(p.tcp_data?.length).toBe(0);
});

test("TCP data segment: parse→write→parse is byte-identical", () => {
  const payload = new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n");
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_TCP, src: VM_IP, dest: DEST_IP },
    tcp: { sport: 51000, dport: 80, seq: 1001, ackn: 5, winsize: 64240, ack: true, psh: true },
    tcp_data: payload,
  };

  const a = frameOf(spec);
  const p = parseEthernet(a);
  expect([...(p.tcp_data ?? [])]).toEqual([...payload]);
  expect(p.tcp?.psh).toBe(true);
  expect(p.tcp?.ack).toBe(true);

  // Rebuild an equivalent spec from the parsed frame and confirm the bytes match.
  const spec2: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: p.eth!.src, dest: p.eth!.dest },
    ipv4: { proto: p.ipv4!.proto, src: p.ipv4!.src, dest: p.ipv4!.dest },
    tcp: {
      sport: p.tcp!.sport,
      dport: p.tcp!.dport,
      seq: p.tcp!.seq,
      ackn: p.tcp!.ackn,
      winsize: p.tcp!.winsize,
      ack: p.tcp!.ack,
      psh: p.tcp!.psh,
    },
    tcp_data: p.tcp_data,
  };
  const b = frameOf(spec2);
  expect([...b]).toEqual([...a]);
});

test("UDP datagram round-trips: parse recovers ports + payload", () => {
  const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x11]);
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_UDP, src: VM_IP, dest: DEST_IP },
    udp: { sport: 40000, dport: 53, data: payload },
  };

  const a = frameOf(spec);
  const p = parseEthernet(a);

  expect(p.udp?.sport).toBe(40000);
  expect(p.udp?.dport).toBe(53);
  expect([...(p.udp?.data ?? [])]).toEqual([...payload]);
  expect(p.udp?.len).toBe(8 + payload.length);

  const spec2: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV4, src: p.eth!.src, dest: p.eth!.dest },
    ipv4: { proto: p.ipv4!.proto, src: p.ipv4!.src, dest: p.ipv4!.dest },
    udp: { sport: p.udp!.sport, dport: p.udp!.dport, data: p.udp!.data },
  };
  const b = frameOf(spec2);
  expect([...b]).toEqual([...a]);
});

test("ipToLong matches the classic shift-or of a dotted quad", () => {
  expect(ipToLong(ip("10.0.2.1")) & 0xffffff00).toBe(ipToLong(ip("10.0.2.255")) & 0xffffff00);
  expect(ipToLong([255, 255, 255, 255])).toBe(-1); // signed, like v86's iptolong
});

test("GrowableRingbuffer preserves bytes across a wrap-around grow", () => {
  const rb = new GrowableRingbuffer(4, 0);
  rb.write(new Uint8Array([1, 2, 3]));
  expect(rb.remove(2)).toBe(2);
  rb.write(new Uint8Array([4, 5, 6, 7, 8])); // forces growth past initial capacity
  const dst = new Uint8Array(rb.length);
  rb.peek(dst);
  expect([...dst]).toEqual([3, 4, 5, 6, 7, 8]);
});
