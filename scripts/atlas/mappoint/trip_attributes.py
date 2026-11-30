"""USARoute.VLF edge records and their Pascal strings in USARoute.DCT."""

import struct


# USARoute.VLF indexes North American regions alphabetically.
US_REGIONS = {
    2: "AL",
    3: "AK",
    5: "AZ",
    6: "AR",
    10: "CA",
    16: "CO",
    17: "CT",
    18: "DE",
    19: "DC",
    22: "FL",
    23: "GA",
    26: "HI",
    28: "ID",
    29: "IL",
    30: "IN",
    31: "IA",
    33: "KS",
    34: "KY",
    35: "LA",
    36: "ME",
    38: "MD",
    39: "MA",
    40: "MI",
    41: "MN",
    42: "MS",
    43: "MO",
    44: "MT",
    46: "NE",
    47: "NV",
    49: "NH",
    50: "NJ",
    51: "NM",
    52: "NY",
    54: "NC",
    55: "ND",
    60: "OH",
    61: "OK",
    63: "OR",
    64: "PA",
    70: "RI",
    75: "SC",
    76: "SD",
    79: "TN",
    80: "TX",
    82: "UT",
    84: "VT",
    85: "VA",
    86: "WA",
    87: "WV",
    88: "WI",
    89: "WY",
}


class Cursor:
    def __init__(self, data, offset):
        self.data = data
        self.pos = offset

    def byte(self):
        value = self.data[self.pos]
        self.pos += 1
        return value

    def coordinate(self):
        first = self.byte()
        extra = (0, 3, 1, 2)[first >> 6]
        value = first & 63
        for _ in range(extra):
            value = value * 256 + self.byte()
        return value


def dictionary_words(data):
    """Index actual entry boundaries, so an offset into a name is rejected."""
    words = {}
    at = 544
    while at < len(data):
        size = data[at]
        end = at + 1 + size
        if end > len(data):
            raise ValueError(f"truncated dictionary entry at {at}")
        words[at] = data[at + 1:end].decode("cp1252")
        at = end
    return words


def edge_attributes(directory, blocks):
    """Yield attributes in DAT order, retaining aliases and both side lists."""
    data = (directory / "USARoute.VLF").read_bytes()
    words = dictionary_words((directory / "USARoute.DCT").read_bytes())
    table, _, node_at, edge_at, count = struct.unpack_from("<5I", data, 512)
    sizes = list(struct.iter_unpack("<II", data[table:node_at]))
    if len(sizes) != len(blocks) or len(blocks) != count:
        raise ValueError("VLF block count")
    if node_at + sum(n for n, _ in sizes) != edge_at:
        raise ValueError("VLF node section size")
    records = Cursor(data, edge_at)

    def names(count):
        return [words[records.coordinate()] for _ in range(count)]

    for (_, size), (_, count, *_) in zip(sizes, blocks):
        end = records.pos + size
        rows = []
        for _ in range(count):
            n = records.byte()
            if n == 255:
                rows.append(None)
                continue
            road = names(n)
            region = records.byte()
            attribute = records.byte()
            n = records.byte()
            sides = [] if n == 255 else [names(n), names(records.byte())]
            rows.append((road, region, attribute, sides))
        if records.pos != end:
            raise ValueError("VLF edge block size")
        yield rows[::-1]
    if records.pos != len(data):
        raise ValueError("VLF trailing bytes")
