// Verify Roadnet Huffman + comp4 map blocks from the matching OFF and CMP.
#include <array>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <vector>

using Bytes = std::vector<uint8_t>;

static void check(bool ok, const char *message) {
    if (!ok)
        throw std::runtime_error(message);
}

struct Bits {
    const uint8_t *bytes;
    size_t size, position = 0;
    unsigned take(unsigned count) {
        check(position + count <= size * 8, "truncated Huffman stream");
        unsigned result = 0;
        while (count--) {
            result = result * 2 + ((bytes[position / 8] >> (7 - position % 8)) & 1);
            ++position;
        }
        return result;
    }
};

struct Node {
    int child[2] = {-1, -1};
    int symbol = -1;
};

static Bytes unpack(Bits bits) {
    std::array<bool, 257> present{};
    if (bits.take(1)) {
        for (int i = 0; i < 256; ++i)
            present[i] = bits.take(1);
    } else {
        unsigned count = bits.take(5) + 1;
        while (count--)
            present[bits.take(8)] = true;
    }
    present[256] = true;
    std::vector<Node> tree(1);
    for (int symbol = 0; symbol <= 256; ++symbol) {
        if (!present[symbol])
            continue;
        unsigned length = bits.take(bits.take(1) ? 8 : 5) + 1;
        int node = 0;
        while (length--) {
            check(tree[node].symbol < 0, "code prefix collision");
            unsigned bit = bits.take(1);
            if (tree[node].child[bit] < 0) {
                tree[node].child[bit] = static_cast<int>(tree.size());
                tree.emplace_back();
            }
            node = tree[node].child[bit];
        }
        check(tree[node].symbol < 0 && tree[node].child[0] < 0 && tree[node].child[1] < 0,
              "duplicate code");
        tree[node].symbol = symbol;
    }
    Bytes runs;
    for (;;) {
        int node = 0;
        while (tree[node].symbol < 0) {
            node = tree[node].child[bits.take(1)];
            check(node >= 0, "missing Huffman code");
        }
        if (tree[node].symbol == 256)
            break;
        check(runs.size() < 32768, "oversize run stream");
        runs.push_back(static_cast<uint8_t>(tree[node].symbol));
    }
    check(bits.size * 8 - bits.position < 8, "bytes after terminator");
    return runs;
}

static bool verify_tile(const uint8_t *data, size_t size) {
    Bytes runs = unpack({data, size});
    size_t position = 0, pixels = 0;
    int first = -1;
    bool uniform = true;
    while (position < runs.size()) {
        uint8_t op = runs[position++];
        unsigned width = 1, repeat = 1;
        auto next = [&]() {
            check(position < runs.size(), "missing run length");
            return runs[position++];
        };
        switch (op >> 6) {
        case 0:
            repeat = 2 + op;
            break;
        case 1:
            repeat = 66 + ((op & 63) << 8) + next();
            break;
        case 2:
            width = 2 + (op & 63);
            repeat = 2 + next();
            break;
        case 3:
            width = (op & 32) ? 33 + ((op & 31) << 8) + next() : 1 + (op & 31);
            break;
        }
        check(width <= runs.size() - position, "missing literal pixels");
        for (unsigned i = 0; i < width; ++i) {
            uint8_t value = runs[position++];
            if (first < 0)
                first = value;
            uniform = uniform && value == first;
        }
        pixels += width * repeat;
    }
    check(pixels == 4096, "unexpected unpacked tile length");
    return uniform;
}

static Bytes read(const char *path) {
    std::ifstream file(path, std::ios::binary);
    check(file.good(), "cannot open input");
    return Bytes(std::istreambuf_iterator<char>(file), {});
}

int main(int argc, char **argv) {
    size_t start = 0, blocks = 0, uniform = 0;
    try {
        check(argc == 3, "usage: tiles file.off file.cmp");
        Bytes offsets = read(argv[1]), map = read(argv[2]);
        check(!offsets.empty() && offsets.size() % 4 == 0, "invalid offset table");
        size_t base = 0, previous = 0;
        for (size_t i = 0; i < offsets.size(); i += 4) {
            uint32_t end = 0;
            for (int j = 3; j >= 0; --j)
                end = end * 256 + offsets[i + j];
            if (end == 0) {
                base += previous;
            } else {
                check(i && end > previous && base + end <= map.size(), "invalid block extent");
                start = base + previous;
                uniform += verify_tile(map.data() + start, end - previous);
                ++blocks;
            }
            previous = end;
        }
        check(blocks && base + previous == map.size(), "unaccounted map bytes");
        std::cout << argv[1] << " " << blocks << " tiles x 4096 bytes, " << uniform
                  << " single-value tiles\n";
        return 0;
    } catch (const std::exception &error) {
        std::cerr << "block " << blocks << " at " << start << ": " << error.what() << "\n";
        return 1;
    }
}
