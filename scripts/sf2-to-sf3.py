#!/usr/bin/env python3
# Convert an SF2 SoundFont to SF3 (samples stored as Ogg/Vorbis).
#
# SF3 is the same SoundFont structure as SF2, but each sample's raw 16-bit PCM
# in the `smpl` sub-chunk is replaced by an independently Ogg/Vorbis-compressed
# stream. This is the "sftools"/MuseScore extension that FluidSynth reads
# transparently via libsndfile (sample type flag 0x10 = FLUID_SAMPLETYPE_OGG_VORBIS).
# Typical size reduction is 3-5x — the wire win the .sf2 PCM can't give.
#
# How FluidSynth (2.4.x, src/sfloader/) reads an SF3 sample, and therefore what
# this writer must emit:
#   - shdr.sampletype  |= 0x10  (OGG_VORBIS flag)
#   - shdr.start / shdr.end  become BYTE offsets into the smpl chunk; the ogg
#     stream for a sample occupies bytes [start, end). (fluid_sffile_read_vorbis
#     reads (end-1+1)-start = end-start bytes starting at `start`.)
#   - shdr.startloop / shdr.endloop  become FRAME offsets RELATIVE to the
#     individual decompressed sample — fluidsynth does NOT subtract start for
#     ogg samples (fluid_defsfont_load_sampledata), unlike WAV samples. So we
#     store (orig_loop - orig_start).
#   - ifil version major -> 3  (accepted only when fluidsynth has libsndfile).
# The terminal "EOS" record and any ROM samples (0x8000) are passed through
# unchanged (zero-length, not compressed).
#
# Encoding uses libsndfile (via the `soundfile` package) so the bytes are
# produced by the exact library FluidSynth decodes with — guaranteeing
# round-trip compatibility. Deterministic for a fixed libsndfile/libvorbis.
#
# Usage: python3 scripts/sf2-to-sf3.py IN.sf2 OUT.sf3
#   deps: pip install soundfile numpy   (needs system libsndfile w/ vorbis)

import io
import struct
import sys

import numpy as np
import soundfile as sf

OGG_VORBIS = 0x10
ROM = 0x8000
SHDR_SZ = 46

# libsndfile sf_command selector; value is a double in [0,1] (higher = better).
SFC_SET_VBR_ENCODING_QUALITY = 0x1300
DEFAULT_QUALITY = 0.5


def _set_quality(w, quality):
    d = sf._ffi.new("double*", quality)
    sf._snd.sf_command(w._file, SFC_SET_VBR_ENCODING_QUALITY, d, 8)


def iter_chunks(buf, off, end):
    """Yield (id, payload_off, size) for RIFF chunks in [off, end)."""
    while off + 8 <= end:
        cid = buf[off : off + 4]
        sz = struct.unpack_from("<I", buf, off + 4)[0]
        yield cid, off + 8, sz
        off += 8 + sz + (sz & 1)


def find_list(buf, off, end, want):
    """Return (payload_off, payload_end) for the LIST whose form-type == want."""
    for cid, o, sz in iter_chunks(buf, off, end):
        if cid == b"LIST" and buf[o : o + 4] == want:
            return o + 4, o + sz
    raise ValueError(f"LIST {want!r} not found")


def riff_chunk(cid, payload):
    out = cid + struct.pack("<I", len(payload)) + payload
    if len(payload) & 1:
        out += b"\0"  # word-align
    return out


def convert(src_path, dst_path, quality=DEFAULT_QUALITY):
    b = open(src_path, "rb").read()
    if b[0:4] != b"RIFF" or b[8:12] != b"sfbk":
        raise ValueError("not an SF2/sfbk RIFF")
    top_end = 8 + struct.unpack_from("<I", b, 4)[0]

    info_o, info_e = find_list(b, 12, top_end, b"INFO")
    sdta_o, sdta_e = find_list(b, 12, top_end, b"sdta")
    pdta_o, pdta_e = find_list(b, 12, top_end, b"pdta")

    smpl = shdr = None
    for cid, o, sz in iter_chunks(b, sdta_o, sdta_e):
        if cid == b"smpl":
            smpl = (o, sz)
    for cid, o, sz in iter_chunks(b, pdta_o, pdta_e):
        if cid == b"shdr":
            shdr = (o, sz)
    if not smpl or not shdr:
        raise ValueError("missing smpl or shdr")

    pcm = np.frombuffer(b, dtype="<i2", count=smpl[1] // 2, offset=smpl[0])
    n = shdr[1] // SHDR_SZ

    new_smpl = bytearray()
    new_shdr = bytearray()
    n_compressed = 0
    for i in range(n):
        o = shdr[0] + i * SHDR_SZ
        name = b[o : o + 20]
        start, end, loopstart, loopend, rate = struct.unpack_from("<IIIII", b, o + 20)
        opitch, pcorr, link, stype = struct.unpack_from("<BbHH", b, o + 40)

        # EOS terminal record / ROM / empty samples: pass through untouched.
        if (stype & ROM) or end <= start or i == n - 1:
            new_shdr += b[o : o + SHDR_SZ]
            continue

        frames = pcm[start:end]
        buf = io.BytesIO()
        with sf.SoundFile(
            buf, mode="w", samplerate=int(rate), channels=1, format="OGG", subtype="VORBIS"
        ) as w:
            _set_quality(w, quality)  # must precede any write
            w.write(frames)
        ogg = buf.getvalue()

        byte_start = len(new_smpl)
        new_smpl += ogg
        byte_end = len(new_smpl)
        new_shdr += name
        new_shdr += struct.pack(
            "<IIIII", byte_start, byte_end, loopstart - start, loopend - start, rate
        )
        new_shdr += struct.pack("<BbHH", opitch, pcorr, link, stype | OGG_VORBIS)
        n_compressed += 1

    # Rebuild INFO with ifil major bumped to 3 (SF3), everything else verbatim.
    new_info = bytearray()
    for cid, o, sz in iter_chunks(b, info_o, info_e):
        payload = b[o : o + sz]
        if cid == b"ifil":
            major, minor = struct.unpack_from("<HH", payload)
            payload = struct.pack("<HH", 3, minor)
        new_info += riff_chunk(cid, payload)

    # Rebuild sdta: just the new (compressed) smpl. Drop sm24 (24-bit low bytes
    # are meaningless after lossy compression — MuseScore drops it too).
    new_sdta = riff_chunk(b"smpl", bytes(new_smpl))

    # Rebuild pdta: every sub-chunk verbatim except shdr.
    new_pdta = bytearray()
    for cid, o, sz in iter_chunks(b, pdta_o, pdta_e):
        payload = bytes(new_shdr) if cid == b"shdr" else b[o : o + sz]
        new_pdta += riff_chunk(cid, payload)

    body = b"sfbk"
    body += riff_chunk(b"LIST", b"INFO" + bytes(new_info))
    body += riff_chunk(b"LIST", b"sdta" + new_sdta)
    body += riff_chunk(b"LIST", b"pdta" + bytes(new_pdta))
    out = b"RIFF" + struct.pack("<I", len(body)) + body

    open(dst_path, "wb").write(out)
    return len(b), len(out), n_compressed


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("usage: sf2-to-sf3.py IN.sf2 OUT.sf3 [vbr_quality]")
    q = float(sys.argv[3]) if len(sys.argv) > 3 else DEFAULT_QUALITY
    src_n, dst_n, nc = convert(sys.argv[1], sys.argv[2], q)
    print(
        f"{sys.argv[1]} -> {sys.argv[2]}: {src_n/1e6:.1f} MB -> {dst_n/1e6:.1f} MB "
        f"({src_n/dst_n:.1f}x), {nc} samples compressed"
    )
