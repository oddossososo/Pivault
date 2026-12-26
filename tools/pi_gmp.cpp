// PiVault native GMP engine: exact Chudnovsky binary splitting.
// Build: g++ -O3 -march=native -flto -std=c++20 tools/pi_gmp.cpp -lgmpxx -lgmp -o pivault-pi
// Run:   ./pivault-pi --digits 1000000 --output pi.txt
#include <gmpxx.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>

namespace {
constexpr unsigned long GUARD_DIGITS = 32;
constexpr unsigned long A = 13591409UL;
constexpr unsigned long B = 545140134UL;
constexpr unsigned long C3_OVER_24 = 10939058860032000UL;

struct Triple { mpz_class p, q, t; };

uint64_t parse_digits(int argc, char** argv, std::string& output) {
    uint64_t digits = 0;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--digits" && i + 1 < argc) {
            const std::string value = argv[++i];
            size_t used = 0;
            digits = std::stoull(value, &used);
            if (used != value.size() || digits == 0) throw std::invalid_argument("digits must be a positive integer");
        } else if (arg == "--output" && i + 1 < argc) {
            output = argv[++i];
        } else if (arg == "--help") {
            std::cout << "Usage: pivault-pi --digits N [--output FILE]\n";
            std::exit(0);
        } else {
            throw std::invalid_argument("unknown or incomplete argument: " + arg);
        }
    }
    if (!digits) throw std::invalid_argument("--digits is required");
    if (digits > std::numeric_limits<unsigned long>::max() - GUARD_DIGITS - 1)
        throw std::invalid_argument("precision exceeds this build's integer-size range");
    return digits;
}

Triple binary_split(uint64_t a, uint64_t b, uint64_t total_terms, uint64_t& completed) {
    if (b - a == 1) {
        ++completed;
        if (completed % 1000000 == 0 || completed == total_terms)
            std::cerr << "terms " << completed << " / " << total_terms << "\n";
        Triple r;
        if (a == 0) { r.p = 1; r.q = 1; r.t = A; return r; }
        const unsigned long k = static_cast<unsigned long>(a);
        const unsigned long six_k = 6UL * k;
        r.p = (six_k - 5UL) * (2UL * k - 1UL) * (six_k - 1UL);
        r.q = mpz_class(k) * k * k * C3_OVER_24;
        r.t = r.p * (A + B * k);
        if (a & 1U) r.t = -r.t;
        return r;
    }
    const uint64_t mid = a + (b - a) / 2;
    Triple left = binary_split(a, mid, total_terms, completed);
    Triple right = binary_split(mid, b, total_terms, completed);
    Triple out;
    out.p = left.p * right.p;
    out.q = left.q * right.q;
    out.t = left.t * right.q + left.p * right.t;
    return out;
}
} // namespace

int main(int argc, char** argv) {
    try {
        std::string output_path = "pi.txt";
        const uint64_t digits = parse_digits(argc, argv, output_path);
        const uint64_t terms = static_cast<uint64_t>(
            std::ceil(static_cast<long double>(digits) / 14.1816474627L)) + 2;
        const auto started = std::chrono::steady_clock::now();
        uint64_t completed = 0;
        std::cerr << "PiVault GMP engine: " << digits << " decimal digits, " << terms << " terms\n";
        Triple sum = binary_split(0, terms, terms, completed);

        mpz_class scale;
        mpz_ui_pow_ui(scale.get_mpz_t(), 10UL, static_cast<unsigned long>(digits + GUARD_DIGITS));
        mpz_class radicand = 10005 * scale * scale;
        mpz_class root;
        mpz_sqrt(root.get_mpz_t(), radicand.get_mpz_t());
        mpz_class pi_scaled = 426880 * root * sum.q / sum.t;
        mpz_class divisor;
        mpz_ui_pow_ui(divisor.get_mpz_t(), 10UL, GUARD_DIGITS);
        mpz_class integer_value = pi_scaled / divisor;

        std::string decimal = integer_value.get_str();
        if (decimal.size() < digits + 1)
            decimal.insert(decimal.begin(), digits + 1 - decimal.size(), '0');
        if (decimal.size() != digits + 1 || decimal[0] != '3')
            throw std::runtime_error("precision formatting or integer-part check failed");

        std::ofstream out(output_path, std::ios::binary);
        if (!out) throw std::runtime_error("cannot open output file: " + output_path);
        out.put(decimal[0]);
        out.put('.');
        out.write(decimal.data() + 1, static_cast<std::streamsize>(digits));
        out.put('\n');
        out.close();
        if (!out) throw std::runtime_error("failed while writing output file");

        const double seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - started).count();
        std::cout << "Wrote " << digits << " decimal digits to " << output_path << "\n";
        std::cout << "Elapsed: " << seconds << " s; average: "
                  << (static_cast<double>(digits) / std::max(seconds, 1e-9)) << " digits/s\n";
        std::cout << "Prefix: " << decimal.substr(0, std::min<size_t>(51, decimal.size())) << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 2;
    }
}
