// Editable SMF events. Keep the original events, including controllers, SysEx,
// tempo/meter maps and unknown meta events; a note edit changes only its pair.
// SMF reference: https://midi.org/standard-midi-files
export interface MidiEvent {
  id: number;
  tick: number;
  status: number;
  meta?: number;
  data: number[];
}
export interface Song {
  format: number;
  ppq: number;
  tracks: MidiEvent[][];
}
export interface Note {
  id: number;
  offId: number;
  tick: number;
  duration: number;
  pitch: number;
  velocity: number;
  channel: number;
}
export interface Lane {
  track: number;
  channel: number;
  name: string;
  program: number;
  notes: Note[];
}
const text = new TextDecoder();
const bytes = new TextEncoder();
const tag = (data: Uint8Array, at: number) => String.fromCharCode(...data.subarray(at, at + 4));

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

export function parseSong(input: Uint8Array): Song {
  let data = input;
  if (tag(data, 0) === "RIFF") {
    if (tag(data, 8) !== "RMID") throw new Error("This RIFF file is not MIDI.");
    let found = false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let at = 12; at + 8 <= data.length; ) {
      const size = view.getUint32(at + 4, true);
      if (at + 8 + size > data.length) throw new Error("Truncated RIFF MIDI chunk.");
      if (tag(data, at) === "data") {
        data = data.subarray(at + 8, at + 8 + size);
        found = true;
        break;
      }
      at += 8 + size + (size & 1);
    }
    if (!found) throw new Error("No MIDI data in the RIFF file.");
  }
  let pos = 0;
  let end = data.length;
  const read = () => {
    if (pos >= end) throw new Error("Truncated MIDI event.");
    const value = data[pos];
    if (value === undefined) throw new Error("Truncated MIDI event.");
    pos++;
    return value;
  };
  const uint = (count: number) => {
    let value = 0;
    while (count--) value = value * 256 + read();
    return value;
  };
  const vlq = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = read();
      value = value * 128 + (b & 127);
      if (!(b & 128)) return value;
    }
    throw new Error("Invalid MIDI variable-length value.");
  };
  const take = (count: number) => {
    if (pos + count > end) throw new Error("Truncated MIDI payload.");
    const result = Array.from(data.subarray(pos, pos + count));
    pos += count;
    return result;
  };
  if (tag(data, pos) !== "MThd")
    throw new Error("Choose a Standard MIDI (.mid) or RIFF MIDI (.rmi) file.");
  pos += 4;
  const headerSize = uint(4);
  if (headerSize < 6 || pos + headerSize > end) throw new Error("Invalid MIDI header.");
  const headerEnd = pos + headerSize;
  const format = uint(2);
  const trackCount = uint(2);
  const ppq = uint(2);
  if (format > 1) throw new Error("Independent-pattern MIDI format 2 is not supported.");
  if (!ppq || ppq & 0x8000) throw new Error("This editor requires beat-based MIDI timing (PPQ).");
  if (!trackCount || (format === 0 && trackCount !== 1))
    throw new Error("Invalid MIDI track count.");
  pos = headerEnd;
  const tracks: MidiEvent[][] = [];
  let id = 1;
  while (tracks.length < trackCount) {
    end = data.length;
    const kind = tag(data, pos);
    pos += 4;
    const size = uint(4);
    if (pos + size > data.length) throw new Error("Truncated MIDI track.");
    end = pos + size;
    if (kind !== "MTrk") {
      pos = end;
      continue;
    }
    let tick = 0;
    let running = 0;
    const events: MidiEvent[] = [];
    while (pos < end) {
      tick += vlq();
      let status = read();
      if (status < 128) {
        if (!running) throw new Error("MIDI running status has no preceding message.");
        pos--;
        status = running;
      }
      const event: MidiEvent = { id: id++, tick, status, data: [] };
      if (status === 0xff) {
        event.meta = read();
        event.data = take(vlq());
      } else if (status === 0xf0 || status === 0xf7) {
        event.data = take(vlq());
        running = 0;
      } else if (status >= 0x80 && status < 0xf0) {
        running = status;
        event.data = take((status & 0xe0) === 0xc0 ? 1 : 2);
        if (event.data.some((v) => v > 127)) throw new Error("Invalid MIDI channel message.");
      } else throw new Error("Unsupported MIDI status byte.");
      events.push(event);
    }
    tracks.push(events);
  }
  return { format, ppq, tracks };
}

function variable(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x0fffffff)
    throw new Error("MIDI time is out of range.");
  const out = [value & 127];
  while ((value = Math.floor(value / 128))) out.unshift((value & 127) | 128);
  return out;
}
const word = (value: number) => [(value >> 8) & 255, value & 255];
const dword = (value: number) => [
  value >>> 24,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
export function encodeSong(song: Song): Uint8Array {
  const chunks: number[] = [
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    ...word(song.format),
    ...word(song.tracks.length),
    ...word(song.ppq),
  ];
  for (const track of song.tracks) {
    const events = [...track].sort((a, b) => a.tick - b.tick || a.id - b.id);
    const out: number[] = [];
    let previous = 0;
    let endTick = 0;
    for (const event of events) {
      endTick = Math.max(endTick, event.tick);
      if (event.status === 0xff && event.meta === 0x2f) continue;
      out.push(...variable(event.tick - previous), event.status);
      if (event.status === 0xff) {
        if (event.meta === undefined) throw new Error("MIDI meta event has no type");
        out.push(event.meta, ...variable(event.data.length));
      } else if (event.status === 0xf0 || event.status === 0xf7)
        out.push(...variable(event.data.length));
      for (const byte of event.data) out.push(byte);
      previous = event.tick;
    }
    out.push(...variable(endTick - previous), 0xff, 0x2f, 0);
    chunks.push(77, 84, 114, 107, ...dword(out.length));
    for (const byte of out) chunks.push(byte);
  }
  return new Uint8Array(chunks);
}

export function nextId(song: Song): number {
  let id = 0;
  for (const track of song.tracks) for (const event of track) id = Math.max(id, event.id);
  return id + 1;
}
export function songEnd(song: Song): number {
  let tick = song.ppq * 4;
  for (const track of song.tracks) for (const event of track) tick = Math.max(tick, event.tick);
  return tick;
}
export function lanes(song: Song): Lane[] {
  const result: Lane[] = [];
  song.tracks.forEach((track, index) => {
    const name = track.find((e) => e.status === 0xff && e.meta === 3);
    const channels = new Set(track.filter((e) => e.status < 0xf0).map((e) => e.status & 15));
    for (const channel of channels) {
      const events = track
        .filter((e) => e.status < 0xf0 && (e.status & 15) === channel)
        .sort((a, b) => a.tick - b.tick || a.id - b.id);
      const waiting = new Map<number, MidiEvent[]>();
      const notes: Note[] = [];
      for (const event of events) {
        const kind = event.status & 0xf0;
        const pitch = event.data[0];
        const velocity = event.data[1];
        if (kind === 0x90 && pitch !== undefined && velocity !== undefined && velocity > 0) {
          const queue = waiting.get(pitch) ?? [];
          queue.push(event);
          waiting.set(pitch, queue);
        } else if (
          pitch !== undefined &&
          velocity !== undefined &&
          (kind === 0x80 || (kind === 0x90 && velocity === 0))
        ) {
          const on = waiting.get(pitch)?.shift();
          if (on)
            notes.push({
              id: on.id,
              offId: event.id,
              tick: on.tick,
              duration: event.tick - on.tick,
              pitch,
              velocity: requiredAt(on.data, 1, "MIDI note-on velocity"),
              channel,
            });
        }
      }
      // Leave unmatched events intact on disk; completed pairs are editable.
      result.push({
        track: index,
        channel,
        name: name ? text.decode(new Uint8Array(name.data)) : `Track ${String(index + 1)}`,
        program: events.find((e) => (e.status & 0xf0) === 0xc0)?.data[0] ?? 0,
        notes: notes.sort((a, b) => a.tick - b.tick || a.id - b.id),
      });
    }
  });
  return result;
}
export function tempoMap(song: Song): { tick: number; seconds: number; micros: number }[] {
  const tempos = song.tracks
    .flat()
    .filter((e) => e.status === 0xff && e.meta === 0x51 && e.data.length === 3)
    .sort((a, b) => a.tick - b.tick || a.id - b.id);
  const map = [{ tick: 0, seconds: 0, micros: 500000 }];
  for (const event of tempos) {
    const prev = requiredAt(map, map.length - 1, "MIDI tempo map point");
    const micros =
      requiredAt(event.data, 0, "MIDI tempo value") * 65536 +
      requiredAt(event.data, 1, "MIDI tempo value") * 256 +
      requiredAt(event.data, 2, "MIDI tempo value");
    if (micros > 0)
      map.push({
        tick: event.tick,
        seconds: prev.seconds + ((event.tick - prev.tick) * prev.micros) / song.ppq / 1e6,
        micros,
      });
  }
  return map;
}
export function tickSeconds(song: Song, tick: number, map = tempoMap(song)): number {
  const point =
    map
      .slice()
      .reverse()
      .find((t) => t.tick <= tick) ?? map[0];
  if (!point) throw new Error("MIDI tempo map is empty.");
  return point.seconds + ((tick - point.tick) * point.micros) / song.ppq / 1e6;
}
export function secondsTick(song: Song, seconds: number, map = tempoMap(song)): number {
  const point =
    map
      .slice()
      .reverse()
      .find((t) => t.seconds <= seconds) ?? map[0];
  if (!point) throw new Error("MIDI tempo map is empty.");
  return point.tick + ((seconds - point.seconds) * 1e6 * song.ppq) / point.micros;
}
export function blankSong(): Song {
  return {
    format: 1,
    ppq: 480,
    tracks: [
      [
        { id: 1, tick: 0, status: 0xff, meta: 0x51, data: [7, 161, 32] },
        { id: 2, tick: 0, status: 0xff, meta: 0x58, data: [4, 2, 24, 8] },
      ],
      [
        { id: 3, tick: 0, status: 0xff, meta: 3, data: Array.from(bytes.encode("Piano")) },
        { id: 4, tick: 0, status: 0xc0, data: [0] },
      ],
    ],
  };
}
