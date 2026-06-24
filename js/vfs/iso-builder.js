// Minimal ISO 9660 image *writer* — test fixture + sample-disc
// generator support for the parser in iso9660.js. Pure and dependency-
// free (bun-tested via iso9660.test.js; scripts/build-sample-iso.mjs
// uses it to emit the committed documents/sample-disc.iso).
//
// buildIso({ volumeLabel, files, joliet = true, rockRidge = true })
//   files: { '/README.txt': 'text' | Uint8Array, '/dir/nested.txt': … }
// Produces a Uint8Array. Layout: 16 reserved sectors, PVD, optional
// Joliet SVD, terminator, then each directory's sectors (per tree) and
// the file extents. Directories span as many 2048-byte sectors as their
// records need (records never straddle a sector boundary).

const SECTOR = 2048;
const enc = new TextEncoder();

function bothEndian32(view, off, v) {
  view.setUint32(off, v, true);
  view.setUint32(off + 4, v, false);
}

function bothEndian16(view, off, v) {
  view.setUint16(off, v, true);
  view.setUint16(off + 2, v, false);
}

// Primary-tree identifier: uppercase, restricted charset, files get ";1".
function isoName(name, isDir) {
  const base = name
    .toUpperCase()
    .replace(/[^A-Z0-9_.]/g, "_")
    .slice(0, 30);
  return isDir ? base : base + ";1";
}

function ucs2beBytes(s) {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = c >> 8;
    out[i * 2 + 1] = c & 0xff;
  }
  return out;
}

// One directory record. `su` (optional Uint8Array) is the System Use
// area (Rock Ridge entries).
function dirRecord({ nameBytes, lba, size, isDir, su = undefined }) {
  let len = 33 + nameBytes.length;
  if (nameBytes.length % 2 === 0) len += 1; // pad name to odd field end
  const suOff = len;
  if (su) len += su.length;
  if (len % 2 === 1) len += 1;
  const rec = new Uint8Array(len);
  const view = new DataView(rec.buffer);
  rec[0] = len;
  bothEndian32(view, 2, lba);
  bothEndian32(view, 10, size);
  // 7-byte recording date left zeroed.
  rec[25] = isDir ? 2 : 0;
  bothEndian16(view, 28, 1); // volume sequence number
  rec[32] = nameBytes.length;
  rec.set(nameBytes, 33);
  if (su) rec.set(su, suOff);
  return rec;
}

// RRIP PX (POSIX attributes, 1.09 form — 36 bytes). Strict readers
// require Rock Ridge entries on every record once any record has them.
function pxEntry(isDir) {
  const su = new Uint8Array(36);
  const view = new DataView(su.buffer);
  su[0] = 0x50; // P
  su[1] = 0x58; // X
  su[2] = 36;
  su[3] = 1;
  bothEndian32(view, 4, isDir ? 0o40555 : 0o100444); // st_mode
  bothEndian32(view, 12, 1); // st_nlink
  // uid/gid zero.
  return su;
}

// SUSP SP entry — marks the volume as SUSP-bearing; root "." only.
function spEntry() {
  return new Uint8Array([0x53, 0x50, 7, 1, 0xbe, 0xef, 0]);
}

// RRIP 1.09 "RR" rocker entry — bitmap of which RR entries follow.
function rrEntry(flags) {
  return new Uint8Array([0x52, 0x52, 5, 1, flags]);
}

// SUSP ER entry on the root "." record — declares the RRIP extension.
function erEntry() {
  const id = enc.encode("RRIP_1991A");
  const des = enc.encode(
    "THE ROCK RIDGE INTERCHANGE PROTOCOL PROVIDES SUPPORT FOR POSIX FILE SYSTEM SEMANTICS",
  );
  const src = enc.encode("PLEASE CONTACT DISC PUBLISHER FOR SPECIFICATION SOURCE.");
  const su = new Uint8Array(8 + id.length + des.length + src.length);
  su[0] = 0x45; // E
  su[1] = 0x52; // R
  su[2] = su.length;
  su[3] = 1;
  su[4] = id.length;
  su[5] = des.length;
  su[6] = src.length;
  su[7] = 1; // extension version
  su.set(id, 8);
  su.set(des, 8 + id.length);
  su.set(src, 8 + id.length + des.length);
  return su;
}

function concatSu(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function nmEntry(name) {
  const nb = enc.encode(name);
  const su = new Uint8Array(5 + nb.length);
  su[0] = 0x4e; // N
  su[1] = 0x4d; // M
  su[2] = su.length;
  su[3] = 1; // version
  su[4] = 0; // flags
  su.set(nb, 5);
  return su;
}

// files map → tree of { name, isDir, children:Map, bytes? }
function buildTree(files) {
  const root = { name: "", isDir: true, children: new Map() };
  for (const [path, content] of Object.entries(files)) {
    const segs = path.replace(/^\/+/, "").split("/");
    let cur = root;
    for (let i = 0; i < segs.length; i++) {
      const last = i === segs.length - 1;
      let node = cur.children.get(segs[i]);
      if (!node) {
        node = last
          ? {
              name: segs[i],
              isDir: false,
              bytes: typeof content === "string" ? enc.encode(content) : content,
            }
          : { name: segs[i], isDir: true, children: new Map() };
        cur.children.set(segs[i], node);
      }
      cur = node;
    }
  }
  return root;
}

function eachDir(node, fn) {
  fn(node);
  for (const child of node.children.values()) if (child.isDir) eachDir(child, fn);
}

function setParents(d) {
  for (const c of d.children.values()) {
    c.parent = d;
    if (c.isDir) setParents(c);
  }
}

// Byte length of a directory record — mirrors dirRecord()'s sizing exactly.
function recLen(nameLen, suLen) {
  let len = 33 + nameLen;
  if (nameLen % 2 === 0) len += 1;
  if (suLen) len += suLen;
  if (len % 2 === 1) len += 1;
  return len;
}

// The ordered record specs (".", "..", then children) for one directory in
// one tree (primary or Joliet). LBAs/sizes are resolved at write time; the
// record lengths here are stable and drive sector allocation.
function dirSpecs(d, root, jolietTree, rockRidge) {
  const rr = !jolietTree && rockRidge;
  const dotSu = rr
    ? d === root
      ? concatSu(spEntry(), rrEntry(0x01), pxEntry(true), erEntry())
      : concatSu(rrEntry(0x01), pxEntry(true))
    : undefined;
  const dotDotSu = rr ? concatSu(rrEntry(0x01), pxEntry(true)) : undefined;
  const specs = [
    { ref: "self", nameBytes: new Uint8Array([0]), su: dotSu, isDir: true },
    { ref: "parent", nameBytes: new Uint8Array([1]), su: dotDotSu, isDir: true },
  ];
  for (const c of d.children.values()) {
    const nameBytes = jolietTree ? ucs2beBytes(c.name) : enc.encode(isoName(c.name, c.isDir));
    const su = rr ? concatSu(rrEntry(0x09), pxEntry(c.isDir), nmEntry(c.name)) : undefined;
    specs.push({ ref: "child", node: c, nameBytes, su, isDir: c.isDir });
  }
  return specs;
}

// Sectors a directory occupies: ISO 9660 forbids a record from spanning a
// 2048-byte boundary, so a record that won't fit in the current sector
// starts the next one (the gap is left zeroed).
function specsSectors(specs) {
  let off = 0;
  for (const s of specs) {
    const len = recLen(s.nameBytes.length, s.su ? s.su.length : 0);
    if (off % SECTOR && (off % SECTOR) + len > SECTOR) off = Math.ceil(off / SECTOR) * SECTOR;
    off += len;
  }
  return Math.max(1, Math.ceil(off / SECTOR));
}

export function buildIso({
  volumeLabel = "TESTDISC",
  files = {},
  joliet = true,
  rockRidge = true,
}) {
  const root = buildTree(files);

  // ── Allocate sectors ──────────────────────────────────────────────
  // 16 system + PVD + (SVD) + terminator, then directories, then files.
  let next = 16 + 1 + (joliet ? 1 : 0) + 1;
  const pvdSector = 16;
  const svdSector = joliet ? 17 : -1;

  // Path tables (L + M variants, one pair per tree). Our parser doesn't
  // read them, but strict readers (pycdlib, OS kernels) require them.
  const ptPrimary = { l: next++, m: next++ };
  const ptJoliet = joliet ? { l: next++, m: next++ } : null;

  // Directories can span multiple sectors when they hold many entries.
  // Compute each dir's record specs + sector count per tree, then allocate
  // contiguous sector ranges. `sizeP`/`sizeJ` are the extent byte lengths
  // recorded in the dir's own "." record and its parent's reference.
  setParents(root);
  eachDir(root, (d) => {
    d.specsP = dirSpecs(d, root, false, rockRidge);
    d.sectorsP = specsSectors(d.specsP);
    d.sizeP = d.sectorsP * SECTOR;
  });
  eachDir(root, (d) => {
    d.lbaPrimary = next;
    next += d.sectorsP;
  });
  if (joliet) {
    eachDir(root, (d) => {
      d.specsJ = dirSpecs(d, root, true, rockRidge);
      d.sectorsJ = specsSectors(d.specsJ);
      d.sizeJ = d.sectorsJ * SECTOR;
    });
    eachDir(root, (d) => {
      d.lbaJoliet = next;
      next += d.sectorsJ;
    });
  }
  const fileNodes = [];
  eachDir(root, (d) => {
    for (const c of d.children.values()) if (!c.isDir) fileNodes.push(c);
  });
  for (const f of fileNodes) {
    f.lba = next;
    next += Math.max(1, Math.ceil(f.bytes.length / SECTOR));
  }
  const totalSectors = next;
  const image = new Uint8Array(totalSectors * SECTOR);

  // ── Directory sectors ────────────────────────────────────────────
  const writeDir = (d, jolietTree) => {
    const base = (jolietTree ? d.lbaJoliet : d.lbaPrimary) * SECTOR;
    const dirSize = jolietTree ? d.sizeJ : d.sizeP;
    const self = jolietTree ? d.lbaJoliet : d.lbaPrimary;
    const parent = d.parent ? (jolietTree ? d.parent.lbaJoliet : d.parent.lbaPrimary) : self;
    const parentSize = d.parent ? (jolietTree ? d.parent.sizeJ : d.parent.sizeP) : dirSize;
    const specs = jolietTree ? d.specsJ : d.specsP;
    let off = 0; // byte offset within this directory's extent
    for (const s of specs) {
      let lba, size;
      if (s.ref === "self") {
        lba = self;
        size = dirSize;
      } else if (s.ref === "parent") {
        lba = parent;
        size = parentSize;
      } else {
        const c = s.node;
        lba = c.isDir ? (jolietTree ? c.lbaJoliet : c.lbaPrimary) : c.lba;
        size = c.isDir ? (jolietTree ? c.sizeJ : c.sizeP) : c.bytes.length;
      }
      const len = recLen(s.nameBytes.length, s.su ? s.su.length : 0);
      // Don't let a record straddle a 2048-byte boundary.
      if (off % SECTOR && (off % SECTOR) + len > SECTOR) off = Math.ceil(off / SECTOR) * SECTOR;
      image.set(
        dirRecord({ nameBytes: s.nameBytes, lba, size, isDir: s.isDir, su: s.su }),
        base + off,
      );
      off += len;
    }
  };
  eachDir(root, (d) => writeDir(d, false));
  if (joliet) eachDir(root, (d) => writeDir(d, true));

  // ── File extents ─────────────────────────────────────────────────
  for (const f of fileNodes) image.set(f.bytes, f.lba * SECTOR);

  // ── Path tables ──────────────────────────────────────────────────
  // Directories in BFS order, numbered from 1 (root). Identifier: 0x00
  // for root, else the same identifier used in the directory record.
  const bfs = [];
  {
    const queue = [root];
    root.ptParent = 1;
    while (queue.length) {
      const d = queue.shift();
      d.ptNumber = bfs.length + 1;
      bfs.push(d);
      for (const c of d.children.values()) {
        if (c.isDir) {
          c.ptParentDir = d;
          queue.push(c);
        }
      }
    }
  }
  const writePathTable = (sector, jolietTree, bigEndian) => {
    let off = sector * SECTOR;
    const view = new DataView(image.buffer);
    let size = 0;
    for (const d of bfs) {
      const ident =
        d === root
          ? new Uint8Array([0])
          : jolietTree
            ? ucs2beBytes(d.name)
            : enc.encode(isoName(d.name, true));
      const lba = jolietTree ? d.lbaJoliet : d.lbaPrimary;
      const parentNum = d === root ? 1 : d.ptParentDir.ptNumber;
      image[off] = ident.length;
      view.setUint32(off + 2, lba, !bigEndian);
      view.setUint16(off + 6, parentNum, !bigEndian);
      image.set(ident, off + 8);
      const recLen = 8 + ident.length + (ident.length % 2);
      off += recLen;
      size += recLen;
    }
    return size;
  };
  const ptSizePrimary = writePathTable(ptPrimary.l, false, false);
  writePathTable(ptPrimary.m, false, true);
  let ptSizeJoliet = 0;
  if (joliet) {
    ptSizeJoliet = writePathTable(ptJoliet.l, true, false);
    writePathTable(ptJoliet.m, true, true);
  }

  // ── Volume descriptors ───────────────────────────────────────────
  const writeVd = (sector, type, jolietTree) => {
    const off = sector * SECTOR;
    const vd = image.subarray(off, off + SECTOR);
    const view = new DataView(image.buffer, off, SECTOR);
    vd[0] = type;
    vd.set(enc.encode("CD001"), 1);
    vd[6] = 1; // version
    // Volume identifier at 40..71.
    const label = jolietTree
      ? ucs2beBytes(volumeLabel.slice(0, 16))
      : enc.encode(
          volumeLabel
            .toUpperCase()
            .replace(/[^A-Z0-9_ ]/g, "_")
            .slice(0, 32),
        );
    vd.fill(jolietTree ? 0 : 0x20, 40, 72);
    vd.set(label, 40);
    bothEndian32(view, 80, totalSectors);
    if (jolietTree) vd.set(new Uint8Array([0x25, 0x2f, 0x45]), 88); // %/E escape
    bothEndian16(view, 120, 1); // volume set size
    bothEndian16(view, 124, 1); // volume sequence number
    bothEndian16(view, 128, SECTOR); // logical block size
    const pt = jolietTree ? ptJoliet : ptPrimary;
    bothEndian32(view, 132, jolietTree ? ptSizeJoliet : ptSizePrimary);
    view.setUint32(140, pt.l, true); // L path table
    view.setUint32(148, pt.m, false); // M path table
    const rootLba = jolietTree ? root.lbaJoliet : root.lbaPrimary;
    const rootRec = dirRecord({
      nameBytes: new Uint8Array([0]),
      lba: rootLba,
      size: jolietTree ? root.sizeJ : root.sizeP,
      isDir: true,
    });
    vd.set(rootRec.subarray(0, 34), 156);
    vd[156] = 34;
    vd[881] = 1; // file structure version
  };
  writeVd(pvdSector, 1, false);
  if (joliet) writeVd(svdSector, 2, true);
  const termOff = (joliet ? 18 : 17) * SECTOR;
  image[termOff] = 255;
  image.set(enc.encode("CD001"), termOff + 1);
  image[termOff + 6] = 1;

  return image;
}
