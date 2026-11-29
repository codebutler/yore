export class Sink {
  buf: Uint8Array = new Uint8Array(1 << 16);
  len = 0;
  // oxlint-disable-next-line typescript/prefer-return-this-type -- Keep the concrete Sink return type exercised by this historical dispatch regression probe.
  byte(x: number): Sink {
    if (this.len >= this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = x;
    return this;
  }
}
export function run(n: number): number {
  const s = new Sink();
  for (let i = 0; i < n; i++)
    s.byte(i & 0x7f)
      .byte(1)
      .byte(2);
  return s.len;
}
