// PiVault PI19LE01 decoder.
// Format: 8-byte magic, three little-endian uint64 metadata fields,
// then most-significant-first little-endian uint64 base-10^19 chunks.
#include <array>
#include <charconv>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <limits>
#include <string>
#include <system_error>

namespace {
constexpr std::array<char, 8> MAGIC{'P','I','1','9','L','E','0','1'};
constexpr uint64_t BASE = 10'000'000'000'000'000'000ULL;
constexpr std::size_t OUTPUT_BUFFER_SIZE = 1U << 20;

bool read_exact(std::istream& in, char* dst, std::streamsize size) {
    return static_cast<bool>(in.read(dst, size));
}

bool read_le64(std::istream& in, uint64_t& value) {
    std::array<unsigned char, 8> b{};
    if (!read_exact(in, reinterpret_cast<char*>(b.data()), 8)) return false;
    value = 0;
    for (unsigned i = 0; i < 8; ++i)
        value |= uint64_t{b[i]} << (8U * i);
    return true;
}

bool append_chunk(std::string& out, uint64_t value, unsigned width) {
    std::array<char, 32> tmp{};
    const auto result = std::to_chars(tmp.data(), tmp.data() + tmp.size(), value);
    if (result.ec != std::errc{}) return false;

    const auto length = static_cast<unsigned>(result.ptr - tmp.data());
    if (length > width) return false;
    out.append(width - length, '0');
    out.append(tmp.data(), length);
    return true;
}
} // namespace

int main(int argc, char** argv) {
    if (argc != 2) {
        std::cerr << "Usage: pi19_decode <packed-file>\n";
        return 2;
    }

    std::ifstream in(argv[1], std::ios::binary);
    if (!in) {
        std::cerr << "Error: cannot open input file\n";
        return 1;
    }

    std::array<char, 8> magic{};
    uint64_t count = 0, first_digits = 0, integer_digits = 0;
    if (!read_exact(in, magic.data(), 8) || magic != MAGIC ||
        !read_le64(in, count) || !read_le64(in, first_digits) ||
        !read_le64(in, integer_digits)) {
        std::cerr << "Error: invalid or incomplete PI19LE01 header\n";
        return 1;
    }

    if (count == 0 || first_digits == 0 || first_digits > 19 ||
        integer_digits != 1 ||
        count > (std::numeric_limits<uint64_t>::max() - 32) / 8 ||
        count - 1 > (std::numeric_limits<uint64_t>::max() - first_digits) / 19) {
        std::cerr << "Error: invalid PI19LE01 metadata\n";
        return 1;
    }

    const uint64_t total_digits = first_digits + (count - 1) * 19;
    const uint64_t expected_bytes = 32 + count * 8;
    in.seekg(0, std::ios::end);
    if (!in || static_cast<uint64_t>(in.tellg()) != expected_bytes) {
        std::cerr << "Error: file length does not match header\n";
        return 1;
    }
    in.seekg(32, std::ios::beg);

    std::string output;
    output.reserve(OUTPUT_BUFFER_SIZE + 32);
    uint64_t emitted = 0;

    auto flush = [&]() -> bool {
        std::cout.write(output.data(), static_cast<std::streamsize>(output.size()));
        output.clear();
        return static_cast<bool>(std::cout);
    };

    for (uint64_t i = 0; i < count; ++i) {
        uint64_t value = 0;
        if (!read_le64(in, value) || value >= BASE) {
            std::cerr << "\nError: truncated or invalid decimal chunk\n";
            return 1;
        }

        const unsigned width = (i == 0)
            ? static_cast<unsigned>(first_digits) : 19U;
        uint64_t limit = 1;
        for (unsigned j = 0; j < width; ++j) limit *= 10;
        if (value >= limit) {
            std::cerr << "\nError: chunk exceeds declared width\n";
            return 1;
        }

        std::string digits;
        digits.reserve(width);
        if (!append_chunk(digits, value, width)) {
            std::cerr << "\nError: decimal chunk formatting failed\n";
            return 1;
        }

        // Insert the decimal point at the exact digit boundary,
        // even when that boundary falls inside the first 19-digit chunk.
        for (char digit : digits) {
            if (emitted == integer_digits) output.push_back('.');
            output.push_back(digit);
            ++emitted;
        }

        if (output.size() >= OUTPUT_BUFFER_SIZE && !flush()) {
            std::cerr << "\nError: stdout write failed\n";
            return 1;
        }
    }

    if (emitted != total_digits) {
        std::cerr << "\nError: decoded digit count mismatch\n";
        return 1;
    }
    if (emitted == integer_digits) output.push_back('.');
    output.push_back('\n');

    if (!flush()) {
        std::cerr << "Error: stdout write failed\n";
        return 1;
    }
    return 0;
}
